import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { WRITER_DATABASE } from '../../database/database.tokens';
import { INVITES_PER_DAY, InviteAttemptWindow } from './subscriber-invite-limit';
import { lockEmail, replaceToken, spendMemberTokens } from './subscriber-tokens';
import { effectiveStatus, isEntitled } from './subscription-account-row';
import { MEMBER_COLUMNS, type MemberRow } from './subscription-member-row';
import { maxMembersFor } from './subscription-plan-limits';
import type { StoredToken } from './subscription-secrets';
import type { AccountStatus, MemberCreation, PlanCode } from './subscription.schemas';

export type MemberAddition =
  | { readonly outcome: 'CREATED'; readonly member: MemberRow }
  | { readonly outcome: 'NO_ACCOUNT' }
  /** The account has no right to the service right now: it may not invite anyone. */
  | { readonly outcome: 'NOT_ENTITLED' }
  | { readonly outcome: 'EMAIL_IN_USE' }
  | { readonly outcome: 'LIMIT_REACHED'; readonly active: number; readonly maxMembers: number }
  /** Too many invitations in the last 24 hours; decided before the e-mail is looked at. */
  | { readonly outcome: 'RATE_LIMITED'; readonly limit: number };

const BY_ACCOUNT_AND_MEMBER = `subscriber_account_id = CAST(:subscriberAccountId AS uuid)
          AND subscriber_member_id = CAST(:memberId AS uuid)`;

/**
 * The people an owner lets into its plan.
 *
 * A member signs in with its own e-mail and password, under its own lock and
 * session version, and sees the owner's account. The owner counts as one user
 * of the plan; how many members the plan allows is the core's own figure, read
 * from the plan stored on the account (never from the caller), and checked under
 * the account's row lock so two invitations cannot both take the last seat.
 * Nothing here logs.
 */
@Injectable()
export class SubscriberMemberRepository {
  /** Every invitation attempt of this process, the decoy ones included; see the class. */
  private readonly attempts = new InviteAttemptWindow();

  constructor(@Inject(WRITER_DATABASE) private readonly writer: Sequelize) {}

  /** Every member of an account, oldest first; null when the account is unknown. */
  async list(subscriberAccountId: string): Promise<MemberRow[] | null> {
    const accounts = await this.writer.query<{ found: number }>(
      `SELECT 1 AS found FROM operations.subscriber_account
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)`,
      { type: QueryTypes.SELECT, replacements: { subscriberAccountId } },
    );
    if (accounts.length === 0) return null;
    return this.writer.query<MemberRow>(
      `SELECT ${MEMBER_COLUMNS} FROM operations.subscriber_member
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
        ORDER BY created_at, subscriber_member_id`,
      { type: QueryTypes.SELECT, replacements: { subscriberAccountId } },
    );
  }

  async find(subscriberAccountId: string, memberId: string): Promise<MemberRow | null> {
    const rows = await this.writer.query<MemberRow>(
      `SELECT ${MEMBER_COLUMNS} FROM operations.subscriber_member WHERE ${BY_ACCOUNT_AND_MEMBER}`,
      { type: QueryTypes.SELECT, replacements: { subscriberAccountId, memberId } },
    );
    return rows[0] ?? null;
  }

  /**
   * Adds a member and its activation token, or explains why not.
   *
   * In one transaction: lock the account row (the seat count), refuse an account
   * with no right now, refuse when the plan's members besides the owner already
   * exist, refuse past ten invitations in 24 hours, and only then lock the
   * e-mail (the owner check), refuse an e-mail that names an owner or any member
   * still ACTIVE, and insert. Everything before the e-mail check is decided
   * without reading the e-mail, so none of those answers can tell a caller
   * whether an address is a customer's. `input.maxMembers`, if the caller sent
   * one, is ignored.
   *
   * `EMAIL_IN_USE` is for the controller to answer exactly like `CREATED` (a
   * decoy token that was never stored): the transaction does the same number of
   * statements either way, so the two cost about the same time.
   * An e-mail that names a REMOVED member reuses that row — the column is
   * unique and the writer cannot delete — as a fresh membership: moved to this
   * account, password cleared, session version raised, lock cleared.
   */
  async add(
    subscriberAccountId: string,
    input: MemberCreation,
    token: StoredToken,
    now: Date = new Date(),
  ): Promise<MemberAddition> {
    return this.writer.transaction(async (transaction) => {
      const seats = await this.writer.query<{
        account_key: string;
        active: string;
        invited_recently: string;
        plan_code: PlanCode;
        status: AccountStatus;
        paid_until: Date | null;
      }>(
        `SELECT a.subscriber_account_id::text AS account_key,
                (SELECT COUNT(*) FROM operations.subscriber_member m
                  WHERE m.subscriber_account_id = a.subscriber_account_id
                    AND m.status = 'ACTIVE')::text AS active,
                (SELECT COUNT(*) FROM operations.subscriber_member m
                  WHERE m.subscriber_account_id = a.subscriber_account_id
                    AND m.created_at > now() - interval '24 hours')::text AS invited_recently,
                a.plan_code, a.status, a.paid_until
           FROM operations.subscriber_account a
          WHERE a.subscriber_account_id = CAST(:subscriberAccountId AS uuid)
          FOR UPDATE OF a`,
        { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId } },
      );
      const account = seats[0];
      if (!account) return { outcome: 'NO_ACCOUNT' } as const;
      // Same rule as minting a key: an account with no right now invites no one.
      if (!isEntitled(effectiveStatus(account.status, account.paid_until, now))) {
        return { outcome: 'NOT_ENTITLED' } as const;
      }
      // The seat limit and the invitation limit are answered before the e-mail
      // is looked at, so a full or throttled account says the same thing whether
      // or not the address is a customer's.
      const active = Number(account.active);
      const maxMembers = maxMembersFor(account.plan_code);
      if (active >= maxMembers) return { outcome: 'LIMIT_REACHED', active, maxMembers } as const;
      if (
        Number(account.invited_recently) >= INVITES_PER_DAY ||
        // Keyed by the id as the database stores it, never as the caller wrote
        // it: the same UUID in capitals or with braces is one account.
        !this.attempts.tryRecord(account.account_key, now.getTime())
      ) {
        return { outcome: 'RATE_LIMITED', limit: INVITES_PER_DAY } as const;
      }
      await lockEmail(this.writer, transaction, input.email);
      const taken = await this.writer.query<{ holder: string }>(
        `SELECT 'OWNER' AS holder FROM operations.subscriber_account WHERE email = :email
         UNION ALL
         SELECT status AS holder FROM operations.subscriber_member WHERE email = :email`,
        { type: QueryTypes.SELECT, transaction, replacements: { email: input.email } },
      );
      if (taken.some((row) => row.holder !== 'REMOVED')) {
        // The same three statements a real invitation runs after the check (the
        // member insert, the spending of earlier tokens, the token insert), as
        // no-ops: the same verbs, the same count, nothing stored. They do not
        // cost the same as real writes; the controller holds every answer to a
        // fixed floor so that the remainder is hard to tell apart (see
        // `subscriber-invite-timing.ts`).
        await this.rehearseInvitation(subscriberAccountId, input, token, transaction);
        return { outcome: 'EMAIL_IN_USE' } as const;
      }
      const member = await this.upsert(subscriberAccountId, input, transaction);
      await replaceToken(
        this.writer,
        transaction,
        { subscriberAccountId, subscriberMemberId: member.subscriber_member_id },
        'ACTIVATE',
        token,
      );
      return { outcome: 'CREATED', member } as const;
    });
  }

  /** Runs the statements of an invitation without changing anything. */
  private async rehearseInvitation(
    subscriberAccountId: string,
    input: MemberCreation,
    token: StoredToken,
    transaction: Transaction,
  ): Promise<void> {
    const replacements = {
      subscriberAccountId,
      email: input.email,
      fullName: input.fullName,
      hash: token.hash,
      expiresAt: token.expiresAt.toISOString(),
    };
    await this.writer.query(
      `INSERT INTO operations.subscriber_member (subscriber_account_id, email, full_name)
       SELECT CAST(:subscriberAccountId AS uuid), :email, :fullName WHERE false`,
      { type: QueryTypes.INSERT, transaction, replacements },
    );
    await this.writer.query(`UPDATE operations.subscriber_token SET used_at = now() WHERE false`, {
      type: QueryTypes.UPDATE,
      transaction,
    });
    await this.writer.query(
      `INSERT INTO operations.subscriber_token (
         token_hash, subscriber_account_id, purpose, expires_at
       ) SELECT :hash, CAST(:subscriberAccountId AS uuid), 'ACTIVATE', CAST(:expiresAt AS timestamptz)
         WHERE false`,
      { type: QueryTypes.INSERT, transaction, replacements },
    );
  }

  /** Inserts the member, or reinstates the REMOVED row that holds its e-mail. */
  private async upsert(
    subscriberAccountId: string,
    input: MemberCreation,
    transaction: Transaction,
  ): Promise<MemberRow> {
    const rows = await this.writer.query<MemberRow>(
      `INSERT INTO operations.subscriber_member (subscriber_account_id, email, full_name)
       VALUES (CAST(:subscriberAccountId AS uuid), :email, :fullName)
       ON CONFLICT (email) DO UPDATE
          SET subscriber_account_id = EXCLUDED.subscriber_account_id,
              full_name = EXCLUDED.full_name, status = 'ACTIVE', password_hash = NULL,
              session_version = operations.subscriber_member.session_version + 1,
              failed_login_count = 0, locked_until = NULL, created_at = now()
        WHERE operations.subscriber_member.status = 'REMOVED'
       RETURNING ${MEMBER_COLUMNS}`,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: { subscriberAccountId, email: input.email, fullName: input.fullName },
      },
    );
    // The e-mail lock and the check above leave only an insert or a REMOVED row.
    return rows[0]!;
  }

  /**
   * Removes a member: status REMOVED, its session version raised so its open
   * sessions end, and its unused tokens spent. Removing twice changes nothing
   * more. Returns false when the account has no such member.
   */
  async remove(subscriberAccountId: string, memberId: string): Promise<boolean> {
    return this.writer.transaction(async (transaction) => {
      const rows = await this.writer.query<{ subscriber_member_id: string }>(
        `UPDATE operations.subscriber_member
            SET session_version = session_version
                                  + CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END,
                status = 'REMOVED'
          WHERE ${BY_ACCOUNT_AND_MEMBER}
          RETURNING subscriber_member_id::text AS subscriber_member_id`,
        { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId, memberId } },
      );
      if (rows.length === 0) return false;
      await spendMemberTokens(this.writer, transaction, memberId);
      return true;
    });
  }

  /** Replaces an ACTIVE member's password and ends its other sessions. */
  async setPassword(
    subscriberAccountId: string,
    memberId: string,
    passwordHash: string,
  ): Promise<boolean> {
    const rows = await this.writer.query<{ subscriber_member_id: string }>(
      `UPDATE operations.subscriber_member
          SET password_hash = :passwordHash, session_version = session_version + 1
        WHERE ${BY_ACCOUNT_AND_MEMBER} AND status = 'ACTIVE'
        RETURNING subscriber_member_id::text AS subscriber_member_id`,
      {
        type: QueryTypes.SELECT,
        replacements: { subscriberAccountId, memberId, passwordHash },
      },
    );
    return rows.length > 0;
  }
}
