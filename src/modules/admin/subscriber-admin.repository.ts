import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize } from 'sequelize';
import { NotFoundError, RequestValidationError } from '../../common/errors/application.error';
import { WRITER_DATABASE } from '../../database/database.tokens';
import { decodeCursor } from './admin-cursor';
import { changeAccount } from './subscriber-account-change';
import { ACCOUNT_COLUMNS, CURRENT_MONTH, type AccountRow } from './subscription-account-row';
import { lockEmail, replaceToken } from './subscriber-tokens';
import type { StoredToken } from './subscription-secrets';
import type {
  AccountCreation,
  AccountListQuery,
  AccountStatus,
  AccountUpdate,
  TokenPurpose,
  UsageKind,
} from './subscription.schemas';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * The operator's side of the subscriber register: open accounts, change them
 * and issue tokens. Payments have their own ledger repository.
 *
 * Every method that can name a missing account says so (null or NotFoundError)
 * instead of reporting a change that touched nothing. Nothing here logs.
 */
@Injectable()
export class SubscriberAdminRepository {
  constructor(@Inject(WRITER_DATABASE) private readonly writer: Sequelize) {}

  async list(query: AccountListQuery): Promise<AccountRow[]> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (cursor && !UUID.test(cursor.identifier)) {
      throw new RequestValidationError({
        cursor: 'The pagination cursor is not one this API issued',
      });
    }
    return this.writer.query<AccountRow>(
      `SELECT ${ACCOUNT_COLUMNS}
         FROM operations.subscriber_account
        WHERE (CAST(:status AS text) IS NULL OR status = :status)
          AND (
            CAST(:cursorAt AS timestamptz) IS NULL
            OR (created_at, subscriber_account_id)
               < (CAST(:cursorAt AS timestamptz), CAST(:cursorId AS uuid))
          )
        ORDER BY created_at DESC, subscriber_account_id DESC
        LIMIT :limit`,
      {
        type: QueryTypes.SELECT,
        replacements: {
          status: query.status ?? null,
          cursorAt: cursor?.occurredAt ?? null,
          cursorId: cursor?.identifier ?? null,
          limit: query.pageSize + 1,
        },
      },
    );
  }

  /** This month's counters for a set of accounts, keyed by account. */
  async currentUsage(accountIds: readonly string[]): Promise<Map<string, Map<UsageKind, number>>> {
    const usage = new Map<string, Map<UsageKind, number>>();
    if (accountIds.length === 0) return usage;
    const rows = await this.writer.query<{
      subscriber_account_id: string;
      usage_kind: UsageKind;
      used: number;
    }>(
      `SELECT subscriber_account_id::text AS subscriber_account_id, usage_kind, used
         FROM operations.subscriber_usage
        WHERE subscriber_account_id IN (:accountIds) AND period_month = ${CURRENT_MONTH}`,
      { type: QueryTypes.SELECT, replacements: { accountIds: [...accountIds] } },
    );
    for (const row of rows) {
      const counts = usage.get(row.subscriber_account_id) ?? new Map<UsageKind, number>();
      counts.set(row.usage_kind, Number(row.used));
      usage.set(row.subscriber_account_id, counts);
    }
    return usage;
  }

  /**
   * Opens an account and its activation token together, or neither.
   *
   * Returns null when the e-mail already names an owner or an ACTIVE member.
   * Among owners the unique key and `DO NOTHING` decide it; against members,
   * the check runs under the e-mail's advisory lock, which the path that adds
   * members takes too, so neither can race the other through.
   */
  async create(
    input: AccountCreation,
    status: AccountStatus,
    paidUntil: Date | null,
    token: StoredToken,
  ): Promise<AccountRow | null> {
    return this.writer.transaction(async (transaction) => {
      if (input.serviceInquiryId) {
        const inquiry = await this.writer.query<{ found: number }>(
          `SELECT 1 AS found FROM operations.service_inquiry
            WHERE service_inquiry_id = CAST(:serviceInquiryId AS uuid)`,
          {
            type: QueryTypes.SELECT,
            transaction,
            replacements: { serviceInquiryId: input.serviceInquiryId },
          },
        );
        if (inquiry.length === 0)
          throw new NotFoundError('Service inquiry', input.serviceInquiryId);
      }
      await lockEmail(this.writer, transaction, input.email);
      const members = await this.writer.query<{ found: number }>(
        `SELECT 1 AS found FROM operations.subscriber_member
          WHERE email = :email AND status = 'ACTIVE'`,
        { type: QueryTypes.SELECT, transaction, replacements: { email: input.email } },
      );
      if (members.length > 0) return null;
      const rows = await this.writer.query<AccountRow>(
        `INSERT INTO operations.subscriber_account (
           email, full_name, organization, plan_code, billing_period, status, paid_until,
           service_inquiry_id
         ) VALUES (
           :email, :fullName, CAST(:organization AS text), :planCode, :billingPeriod, :status,
           CAST(:paidUntil AS timestamptz), CAST(:serviceInquiryId AS uuid)
         )
         ON CONFLICT (email) DO NOTHING
         RETURNING ${ACCOUNT_COLUMNS}`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            email: input.email,
            fullName: input.fullName,
            organization: input.organization,
            planCode: input.planCode,
            billingPeriod: input.billingPeriod,
            status,
            paidUntil: paidUntil ? paidUntil.toISOString() : null,
            serviceInquiryId: input.serviceInquiryId,
          },
        },
      );
      const account = rows[0];
      if (!account) return null;
      await replaceToken(
        this.writer,
        transaction,
        { subscriberAccountId: account.subscriber_account_id, subscriberMemberId: null },
        'ACTIVATE',
        token,
      );
      return account;
    });
  }

  /**
   * Applies an operator's change (see `changeAccount`): the account is locked,
   * the change checked against the status moves an operator may make, and the
   * history written, in one transaction. `actor` names who asks for the
   * history; the site's own invoicing edit, which cannot touch plan or status,
   * leaves it at the default. Returns null when the account does not exist.
   */
  async update(
    subscriberAccountId: string,
    change: AccountUpdate,
    actor = 'system',
  ): Promise<AccountRow | null> {
    return changeAccount(this.writer, subscriberAccountId, change, actor);
  }

  /**
   * Stores a new one-time token for the owner and spends its earlier unused
   * ones of the same purpose. The account row is locked first, so two
   * concurrent issues cannot both leave a live token. Returns false when the
   * account does not exist.
   */
  async issueToken(
    subscriberAccountId: string,
    purpose: TokenPurpose,
    token: StoredToken,
  ): Promise<boolean> {
    return this.writer.transaction(async (transaction) => {
      const locked = await this.writer.query<{ found: number }>(
        `SELECT 1 AS found FROM operations.subscriber_account
          WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
          FOR UPDATE`,
        { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId } },
      );
      if (locked.length === 0) return false;
      await replaceToken(
        this.writer,
        transaction,
        { subscriberAccountId, subscriberMemberId: null },
        purpose,
        token,
      );
      return true;
    });
  }
}
