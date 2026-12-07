import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize } from 'sequelize';
import { RequestValidationError } from '../../common/errors/application.error';
import { WRITER_DATABASE } from '../../database/database.tokens';
import { decodeCursor } from './admin-cursor';
import { CLAIM_SELECT, type ClaimRow } from './payment-claim-row';
import type { ClaimStatus } from './payment-claim-rules';
import type { ClaimListQuery } from './payment-claim.schemas';

/** Who is asking: the account they prove, or else the inquiry their claim is anchored to. */
export interface ClaimOwner {
  readonly subscriberAccountId?: string | undefined;
  readonly serviceInquiryId?: string | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Reads of the payment claims: what the site sees of its own, and the operator's queue. */
@Injectable()
export class PaymentClaimReadRepository {
  constructor(@Inject(WRITER_DATABASE) private readonly writer: Sequelize) {}

  /**
   * The latest claim of an order (any state) that is the caller's own, or null.
   *
   * Ownership is proved by the caller and decided here, never assumed: a claim
   * of an account is returned only to a query that names that account; a claim
   * without an account only to a query that names the inquiry it is anchored to
   * (`serviceInquiryId`, which the site verifies server-side against the order
   * code before asking). A query that names neither gets null without touching
   * the database, and every other case (no such order, somebody else's claim, a
   * different inquiry) answers the same null, so the answer never tells «it is
   * not yours» from «there is none». The order code alone proves nothing.
   *
   * The account the site names is also the owner of a claim filed before it had
   * one: a customer pays, files the claim from the order (no account yet), and the
   * operator opens the account from that same inquiry (`subscriber_account.
   * service_inquiry_id`). WHILE THE CLAIM WAITS (status OPEN: that branch never returns a resolved
   * claim without an account; the operator names the account when he verifies, and from then on the
   * first branch serves it), a query that now names the account
   * sees the claim anchored to the inquiry the account was opened from. Nothing is
   * written to the claim (it keeps no account until the operator verifies it, which
   * is what the operator's queue and the limits count), and the link is the
   * account's own row, never anything the caller sends.
   */
  async latestForOrder(orderCode: string, owner: ClaimOwner = {}): Promise<ClaimRow | null> {
    const account = owner.subscriberAccountId ?? null;
    const inquiry = account === null ? (owner.serviceInquiryId ?? null) : null;
    if (account === null && inquiry === null) return null;
    const rows = await this.writer.query<ClaimRow>(
      `${CLAIM_SELECT}
        WHERE c.order_code = :orderCode
          AND ((CAST(:account AS uuid) IS NOT NULL
                AND c.subscriber_account_id = CAST(:account AS uuid))
            OR (CAST(:account AS uuid) IS NOT NULL
                AND c.subscriber_account_id IS NULL
                AND c.status = 'OPEN'
                AND c.service_inquiry_id = (
                  SELECT a.service_inquiry_id FROM operations.subscriber_account a
                   WHERE a.subscriber_account_id = CAST(:account AS uuid)))
            OR (CAST(:inquiry AS uuid) IS NOT NULL
                AND c.subscriber_account_id IS NULL
                AND c.service_inquiry_id = CAST(:inquiry AS uuid)))
        ORDER BY c.claimed_at DESC, c.subscriber_payment_claim_id DESC
        LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { orderCode, account, inquiry } },
    );
    return rows[0] ?? null;
  }

  async findById(claimId: string): Promise<ClaimRow | null> {
    const rows = await this.writer.query<ClaimRow>(
      `${CLAIM_SELECT} WHERE c.subscriber_payment_claim_id = CAST(:claimId AS uuid)`,
      { type: QueryTypes.SELECT, replacements: { claimId } },
    );
    return rows[0] ?? null;
  }

  /**
   * One page of the queue plus the counts. A queue of OPEN claims is read oldest
   * first (the operator works the longest wait first); the resolved ones newest
   * first. `total` counts what matches the filter, `counts` is by state over the
   * whole table. With an `orderCode` and no status every state is listed.
   * `newSince` is how many claims of any state were filed after `since` (null
   * without it): what the site needs to send one summary e-mail to the operator
   * instead of one per claim.
   */
  async list(query: ClaimListQuery): Promise<{
    rows: ClaimRow[];
    total: number;
    counts: Record<ClaimStatus, number>;
    newSince: number | null;
  }> {
    const status = query.status ?? (query.orderCode ? null : 'OPEN');
    const ascending = status === 'OPEN';
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (cursor && !UUID.test(cursor.identifier)) {
      throw new RequestValidationError({
        cursor: 'The pagination cursor is not one this API issued',
      });
    }
    const direction = ascending ? 'ASC' : 'DESC';
    const comparison = ascending ? '>' : '<';
    const replacements = {
      status,
      orderCode: query.orderCode ?? null,
      cursorAt: cursor?.occurredAt ?? null,
      cursorId: cursor?.identifier ?? null,
      limit: query.pageSize + 1,
    };
    const filter = `(CAST(:status AS text) IS NULL OR c.status = :status)
          AND (CAST(:orderCode AS text) IS NULL OR c.order_code = :orderCode)`;
    const rows = await this.writer.query<ClaimRow>(
      `${CLAIM_SELECT}
        WHERE ${filter}
          AND (CAST(:cursorAt AS timestamptz) IS NULL
               OR (c.claimed_at, c.subscriber_payment_claim_id)
                  ${comparison} (CAST(:cursorAt AS timestamptz), CAST(:cursorId AS uuid)))
        ORDER BY c.claimed_at ${direction}, c.subscriber_payment_claim_id ${direction}
        LIMIT :limit`,
      { type: QueryTypes.SELECT, replacements },
    );
    const [totals] = await this.writer.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM operations.subscriber_payment_claim c WHERE ${filter}`,
      { type: QueryTypes.SELECT, replacements },
    );
    const byStatus = await this.writer.query<{ status: ClaimStatus; total: number }>(
      `SELECT status, count(*)::int AS total FROM operations.subscriber_payment_claim GROUP BY status`,
      { type: QueryTypes.SELECT },
    );
    const counts: Record<ClaimStatus, number> = { OPEN: 0, VERIFIED: 0, REJECTED: 0 };
    for (const row of byStatus) counts[row.status] = row.total;
    let newSince: number | null = null;
    if (query.since !== undefined) {
      const [fresh] = await this.writer.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM operations.subscriber_payment_claim
          WHERE claimed_at > CAST(:since AS timestamptz)`,
        { type: QueryTypes.SELECT, replacements: { since: query.since } },
      );
      newSince = fresh?.total ?? 0;
    }
    return { rows, total: totals?.total ?? 0, counts, newSince };
  }
}
