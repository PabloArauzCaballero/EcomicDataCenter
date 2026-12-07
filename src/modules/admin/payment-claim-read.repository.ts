import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize } from 'sequelize';
import { RequestValidationError } from '../../common/errors/application.error';
import { WRITER_DATABASE } from '../../database/database.tokens';
import { decodeCursor } from './admin-cursor';
import { CLAIM_SELECT, type ClaimRow } from './payment-claim-row';
import type { ClaimStatus } from './payment-claim-rules';
import type { ClaimListQuery } from './payment-claim.schemas';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Reads of the payment claims: what the site sees of its own, and the operator's queue. */
@Injectable()
export class PaymentClaimReadRepository {
  constructor(@Inject(WRITER_DATABASE) private readonly writer: Sequelize) {}

  /**
   * The latest claim of an order (any state) that belongs to the caller, or null.
   *
   * Ownership is decided here and not trusted to the caller: a claim of an
   * account is returned only to a query that names that same account, and a
   * query that names none sees only claims that have none (`IS NOT DISTINCT
   * FROM`, which also makes a NULL compare equal to a NULL). Every other case,
   * the order not existing included, answers the same null, so the answer never
   * tells «it is not yours» from «there is none».
   */
  async latestForOrder(orderCode: string, subscriberAccountId?: string): Promise<ClaimRow | null> {
    const rows = await this.writer.query<ClaimRow>(
      `${CLAIM_SELECT}
        WHERE c.order_code = :orderCode
          AND c.subscriber_account_id IS NOT DISTINCT FROM CAST(:subscriberAccountId AS uuid)
        ORDER BY c.claimed_at DESC, c.subscriber_payment_claim_id DESC
        LIMIT 1`,
      {
        type: QueryTypes.SELECT,
        replacements: { orderCode, subscriberAccountId: subscriberAccountId ?? null },
      },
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
