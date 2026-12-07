import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { ConflictError } from '../../common/errors/application.error';
import { referenceKey } from './subscription-reference';

/**
 * The claims on payment references: one row per reference that a payment which
 * has not been reversed is holding.
 *
 * Why a table and not a unique index on the ledger: the ledger is append-only,
 * so a payment is never marked as reversed, yet a reversed payment must free its
 * reference (the same Yape receipt can be recorded again once the mistake is
 * corrected) while two payments that stand must never share one. A partial
 * index cannot look at the reversal row that cancels another row, so the claim
 * is its own row: `claimReference` inserts it with the payment and
 * `releaseReference` deletes it with the reversal, in the same transaction and
 * under the account's lock. The primary key on `reference_key` is what decides
 * a race, including between two accounts, not a read first. The writer may
 * insert, read and delete here and nothing else: the money stays in the ledger.
 */

interface ClaimHolderRow {
  readonly subscriber_payment_id: string;
  readonly subscriber_account_id: string;
  readonly recorded_at: Date;
}

/**
 * Takes the reference for a payment already inserted in this transaction.
 * Throws the 409 (naming the payment that holds it) when it is taken, which
 * rolls the whole transaction back, the payment row included.
 */
export async function claimReference(
  writer: Sequelize,
  transaction: Transaction,
  claim: {
    readonly reference: string;
    readonly subscriberPaymentId: string;
    readonly subscriberAccountId: string;
  },
): Promise<void> {
  const key = referenceKey(claim.reference);
  const taken = await writer.query<{ reference_key: string }>(
    `INSERT INTO operations.subscriber_reference_claim (
       reference_key, subscriber_payment_id, subscriber_account_id
     ) VALUES (:key, CAST(:subscriberPaymentId AS uuid), CAST(:subscriberAccountId AS uuid))
     ON CONFLICT (reference_key) DO NOTHING
     RETURNING reference_key`,
    {
      type: QueryTypes.SELECT,
      transaction,
      replacements: {
        key,
        subscriberPaymentId: claim.subscriberPaymentId,
        subscriberAccountId: claim.subscriberAccountId,
      },
    },
  );
  if (taken.length > 0) return;

  const holders = await writer.query<ClaimHolderRow>(
    `SELECT subscriber_payment_id::text AS subscriber_payment_id,
            subscriber_account_id::text AS subscriber_account_id, claimed_at AS recorded_at
       FROM operations.subscriber_reference_claim
      WHERE reference_key = :key`,
    { type: QueryTypes.SELECT, transaction, replacements: { key } },
  );
  const holder = holders[0];
  throw new ConflictError('This payment reference was already recorded', {
    reason: 'PAYMENT_REFERENCE_DUPLICATE',
    existingPaymentId: holder?.subscriber_payment_id ?? null,
    existingSubscriberAccountId: holder?.subscriber_account_id ?? null,
    recordedAt: holder?.recorded_at.toISOString() ?? null,
  });
}

/** Frees the reference a reversed payment was holding, so the receipt can be recorded again. */
export async function releaseReference(
  writer: Sequelize,
  transaction: Transaction,
  subscriberPaymentId: string,
): Promise<void> {
  await writer.query(
    `DELETE FROM operations.subscriber_reference_claim
      WHERE subscriber_payment_id = CAST(:subscriberPaymentId AS uuid)`,
    { type: QueryTypes.DELETE, transaction, replacements: { subscriberPaymentId } },
  );
}
