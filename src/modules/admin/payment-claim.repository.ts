import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import {
  BusinessRuleError,
  NotFoundError,
  TooManyRequestsError,
} from '../../common/errors/application.error';
import { ENVIRONMENT } from '../../config/configuration.module';
import type { Environment } from '../../config/environment';
import { WRITER_DATABASE } from '../../database/database.tokens';
import type { ClaimRow } from './payment-claim-row';
import { warnAboutBucket } from './payment-claim-bucket';
import { alreadyOpenError, type OpenClaim } from './payment-claim-conflict';
import { filingAccountInherits } from './payment-claim-ownership';
import { PaymentClaimReadRepository } from './payment-claim-read.repository';
import {
  CLAIM_LIMITS,
  claimAmountMatches,
  claimLimitReason,
  claimListPrice,
  operationKey,
} from './payment-claim-rules';
import type { ClaimCreation } from './payment-claim.schemas';

interface Evidence {
  readonly payment_id: string | null;
  readonly claim_id: string | null;
}

/**
 * The customers' claims of having paid. Filing one never touches an account or
 * its `paid_until`: it only leaves a row for the operator, who verifies or
 * rejects it (`PaymentClaimResolutionService`).
 *
 * The writer may insert and read the table and update only the columns that
 * carry a resolution (0111); the one-open-claim-per-order rule is a partial
 * unique index, so two filings that race are decided by the database and the
 * loser is answered as the winner's duplicate. The only thing logged is the
 * level of the bucket without an account (counts, never what a customer typed).
 */
@Injectable()
export class PaymentClaimRepository {
  constructor(
    @Inject(WRITER_DATABASE) private readonly writer: Sequelize,
    @Inject(PaymentClaimReadRepository) private readonly reads: PaymentClaimReadRepository,
    /** Where the cap of the bucket without an account comes from; the shipped default without it. */
    @Optional() @Inject(ENVIRONMENT) private readonly environment?: Environment,
    @Optional() @Inject(PinoLogger) private readonly logger?: PinoLogger,
  ) {}

  /**
   * Files a claim OPEN.
   *
   * The claim must name an account or an inquiry the core holds (the schema
   * refuses it otherwise). 409 CLAIM_ALREADY_OPEN when the order already has one open (whatever its
   * operation number); 429 CLAIM_LIMIT_REACHED past the core's limits; 422
   * CLAIM_AMOUNT_MISMATCH when the site states an amount that is not the list
   * price; 404 for an account or an inquiry that does not exist. An operation
   * number that a payment that stands, or another OPEN or VERIFIED claim, already
   * holds does not stop the claim: it is filed carrying `duplicate_of_*` so the
   * operator sees it before verifying.
   */
  async create(claim: ClaimCreation): Promise<ClaimRow> {
    if (
      claim.amountBob !== null &&
      !claimAmountMatches(claim.amountBob, claim.planCode, claim.billingPeriod)
    ) {
      throw new BusinessRuleError('The amount differs from the plan list price', {
        reason: 'CLAIM_AMOUNT_MISMATCH',
        amountBob: claim.amountBob,
        listPriceBob: claimListPrice(claim.planCode, claim.billingPeriod),
        planCode: claim.planCode,
        billingPeriod: claim.billingPeriod,
      });
    }
    const key = operationKey(claim.operationNumber);
    const claimId = await this.writer.transaction(async (transaction) => {
      await this.assertReferencedRowsExist(transaction, claim);
      await this.lockBuckets(transaction, claim);
      const open = await this.openClaimOf(transaction, claim.orderCode);
      if (open)
        throw alreadyOpenError(
          open,
          key,
          claim,
          await filingAccountInherits(this.writer, transaction, claim, open),
        );
      await this.assertWithinLimits(transaction, claim);
      const evidence = await this.duplicateEvidence(transaction, key);
      const inserted = await this.writer.query<{ id: string }>(
        `INSERT INTO operations.subscriber_payment_claim (
           order_code, subscriber_account_id, service_inquiry_id, plan_code, billing_period,
           list_price_bob, operation_number, operation_key, paid_at, origin_key,
           duplicate_of_payment_id, duplicate_of_claim_id
         ) VALUES (
           :orderCode, CAST(:subscriberAccountId AS uuid), CAST(:serviceInquiryId AS uuid),
           :planCode, :billingPeriod, CAST(:listPrice AS numeric(12,2)), :operationNumber,
           :operationKey, CAST(:paidAt AS timestamptz), :origin, CAST(:duplicatePayment AS uuid),
           CAST(:duplicateClaim AS uuid)
         )
         ON CONFLICT (order_code) WHERE status = 'OPEN' DO NOTHING
         RETURNING subscriber_payment_claim_id::text AS id`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            orderCode: claim.orderCode,
            subscriberAccountId: claim.subscriberAccountId,
            serviceInquiryId: claim.serviceInquiryId,
            planCode: claim.planCode,
            billingPeriod: claim.billingPeriod,
            listPrice: claimListPrice(claim.planCode, claim.billingPeriod).toFixed(2),
            operationNumber: claim.operationNumber,
            operationKey: key,
            paidAt: claim.paidAt ? claim.paidAt.toISOString() : null,
            origin: claim.origin,
            duplicatePayment: evidence.payment_id,
            duplicateClaim: evidence.claim_id,
          },
        },
      );
      const created = inserted[0];
      if (!created) {
        // Lost a race with another filing of the same order: answer as its duplicate.
        const winner = await this.openClaimOf(transaction, claim.orderCode);
        throw alreadyOpenError(
          winner,
          key,
          claim,
          await filingAccountInherits(this.writer, transaction, claim, winner),
        );
      }
      return created.id;
    });
    const row = await this.reads.findById(claimId);
    if (!row) throw new NotFoundError('Payment claim', claimId);
    return row;
  }

  private async assertReferencedRowsExist(
    transaction: Transaction,
    claim: ClaimCreation,
  ): Promise<void> {
    if (claim.subscriberAccountId !== null) {
      const found = await this.writer.query<{ found: number }>(
        `SELECT 1 AS found FROM operations.subscriber_account
          WHERE subscriber_account_id = CAST(:id AS uuid)`,
        { type: QueryTypes.SELECT, transaction, replacements: { id: claim.subscriberAccountId } },
      );
      if (found.length === 0)
        throw new NotFoundError('Subscriber account', claim.subscriberAccountId);
    }
    if (claim.serviceInquiryId !== null) {
      const found = await this.writer.query<{ found: number }>(
        `SELECT 1 AS found FROM operations.service_inquiry
          WHERE service_inquiry_id = CAST(:id AS uuid)`,
        { type: QueryTypes.SELECT, transaction, replacements: { id: claim.serviceInquiryId } },
      );
      if (found.length === 0) throw new NotFoundError('Service inquiry', claim.serviceInquiryId);
    }
  }

  private async openClaimOf(
    transaction: Transaction,
    orderCode: string,
  ): Promise<OpenClaim | null> {
    const rows = await this.writer.query<{
      id: string;
      key: string;
      claimed_at: Date;
      account_id: string | null;
      inquiry_id: string | null;
    }>(
      `SELECT subscriber_payment_claim_id::text AS id, operation_key AS key, claimed_at,
              subscriber_account_id::text AS account_id,
              service_inquiry_id::text AS inquiry_id
         FROM operations.subscriber_payment_claim
        WHERE order_code = :orderCode AND status = 'OPEN'`,
      { type: QueryTypes.SELECT, transaction, replacements: { orderCode } },
    );
    const row = rows[0];
    return row
      ? {
          id: row.id,
          key: row.key,
          claimedAt: row.claimed_at,
          accountId: row.account_id,
          inquiryId: row.inquiry_id,
        }
      : null;
  }

  /**
   * Serialises the filings that share a limit. The counts of `assertWithinLimits`
   * and the insert are separate statements, so two requests in a burst would read
   * the same count and both pass; each bucket a claim counts against is locked
   * for the rest of the transaction (`pg_advisory_xact_lock`) before counting,
   * and the next filing counts after the first one committed. The keys are taken
   * in sorted order, so two filings that share several buckets can never wait
   * on each other in a cycle. A hash collision only serialises two unrelated
   * buckets; it never merges them.
   */
  private async lockBuckets(transaction: Transaction, claim: ClaimCreation): Promise<void> {
    const keys = [`claim:order:${claim.orderCode}`];
    if (claim.subscriberAccountId !== null) {
      keys.push(`claim:account:${claim.subscriberAccountId}`);
    } else {
      keys.push('claim:without-account');
      if (claim.origin !== null) keys.push(`claim:origin:${claim.origin}`);
      if (claim.serviceInquiryId !== null) keys.push(`claim:inquiry:${claim.serviceInquiryId}`);
    }
    for (const key of [...new Set(keys)].sort()) {
      await this.writer.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
        type: QueryTypes.SELECT,
        transaction,
        replacements: { key },
      });
    }
  }

  private async assertWithinLimits(transaction: Transaction, claim: ClaimCreation): Promise<void> {
    const [counts] = await this.writer.query<{
      filed_for_order: number;
      open_for_account: number;
      open_for_inquiry: number;
      open_for_origin: number;
      open_without_account: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM operations.subscriber_payment_claim
           WHERE order_code = :orderCode
             AND claimed_at > clock_timestamp() - interval '24 hours') AS filed_for_order,
         (SELECT count(*)::int FROM operations.subscriber_payment_claim
           WHERE status = 'OPEN'
             AND subscriber_account_id = CAST(:accountId AS uuid)) AS open_for_account,
         (SELECT count(*)::int FROM operations.subscriber_payment_claim
           WHERE status = 'OPEN' AND subscriber_account_id IS NULL
             AND service_inquiry_id IS NOT DISTINCT FROM CAST(:inquiryId AS uuid)) AS open_for_inquiry,
         (SELECT count(*)::int FROM operations.subscriber_payment_claim
           WHERE status = 'OPEN' AND subscriber_account_id IS NULL
             AND origin_key IS NOT DISTINCT FROM CAST(:origin AS text)) AS open_for_origin,
         (SELECT count(*)::int FROM operations.subscriber_payment_claim
           WHERE status = 'OPEN' AND subscriber_account_id IS NULL) AS open_without_account`,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: {
          orderCode: claim.orderCode,
          accountId: claim.subscriberAccountId,
          inquiryId: claim.serviceInquiryId,
          origin: claim.origin,
        },
      },
    );
    const openWithoutAccountLimit =
      this.environment?.CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT ?? CLAIM_LIMITS.openWithoutAccount;
    const reason = claimLimitReason(
      {
        filedForOrderInDay: counts?.filed_for_order ?? 0,
        openForAccount: counts?.open_for_account ?? 0,
        openForInquiry: counts?.open_for_inquiry ?? 0,
        openForOrigin: counts?.open_for_origin ?? 0,
        openWithoutAccount: counts?.open_without_account ?? 0,
      },
      claim.subscriberAccountId !== null,
      openWithoutAccountLimit,
    );
    if (claim.subscriberAccountId === null) {
      warnAboutBucket(this.logger, counts?.open_without_account ?? 0, openWithoutAccountLimit);
    }
    if (reason !== null) {
      throw new TooManyRequestsError('Too many payment claims are waiting', {
        reason: 'CLAIM_LIMIT_REACHED',
        limit: reason,
        limits: { ...CLAIM_LIMITS, openWithoutAccount: openWithoutAccountLimit },
      });
    }
  }

  /** The payment that stands, and the earliest OPEN or VERIFIED claim, already holding this operation number. */
  private async duplicateEvidence(transaction: Transaction, key: string): Promise<Evidence> {
    const [evidence] = await this.writer.query<Evidence>(
      `SELECT
         (SELECT subscriber_payment_id::text FROM operations.subscriber_reference_claim
           WHERE reference_key = :key) AS payment_id,
         (SELECT subscriber_payment_claim_id::text FROM operations.subscriber_payment_claim
           WHERE operation_key = :key AND status IN ('OPEN', 'VERIFIED')
           ORDER BY claimed_at, subscriber_payment_claim_id LIMIT 1) AS claim_id`,
      { type: QueryTypes.SELECT, transaction, replacements: { key } },
    );
    return evidence ?? { payment_id: null, claim_id: null };
  }
}
