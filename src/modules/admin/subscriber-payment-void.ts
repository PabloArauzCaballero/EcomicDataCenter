import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { recordAccountEvent } from './subscriber-account-event';
import { releaseReference } from './subscriber-reference-claim';
import {
  LEDGER_COLUMNS,
  PAYMENT_COLUMNS,
  snapshot,
  toLedgerEntry,
  type LedgerRow,
  type PaymentRow,
  type VoidOutcome,
} from './subscriber-payment-row';
import { ACCOUNT_COLUMNS, type AccountRow } from './subscription-account-row';
import {
  latestStandingPaymentId,
  recomputeEntitlement,
  reversalNeedsSnapshot,
  type LedgerEntry,
} from './subscription-billing';

/**
 * Cancels a payment by recording its reverse — a negative row linked to it with
 * a mandatory reason — and recomputes `paid_until` and the status from the
 * ledger. The caller holds the account's row lock and the transaction, so the
 * reversal, the claim released, the account and its history change together or
 * not at all. The original row is not touched: the ledger still shows what was
 * received and what was undone.
 *
 * Only the latest payment that stands (the one that covers the latest day) can
 * be reversed. `paid_until` is the latest covered day, so undoing an earlier one
 * would leave it unchanged and hand its period over for free; the operator
 * reverses the later payments first. A payment is reversed once: the ledger is
 * read under the lock, and the unique `reverses_payment_id` still decides if two
 * ever got past it. Its reference is freed, so the receipt can be recorded
 * again once the mistake is corrected.
 *
 * When the reversal would leave the account with no payment and its first
 * payment predates the snapshots (0110), what the account was before is not
 * known and nothing is guessed: it is refused as `PREDATES_SNAPSHOT`.
 */
export async function reversePayment(
  writer: Sequelize,
  transaction: Transaction,
  account: AccountRow,
  subscriberPaymentId: string,
  reason: string,
  recordedBy: string,
): Promise<VoidOutcome> {
  const subscriberAccountId = account.subscriber_account_id;
  const original = await writer.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS} FROM operations.subscriber_payment
      WHERE subscriber_payment_id = CAST(:subscriberPaymentId AS uuid)
        AND subscriber_account_id = CAST(:subscriberAccountId AS uuid)`,
    {
      type: QueryTypes.SELECT,
      transaction,
      replacements: { subscriberPaymentId, subscriberAccountId },
    },
  );
  const target = original[0];
  if (!target) return { outcome: 'NO_PAYMENT' };
  if (target.kind !== 'PAYMENT') return { outcome: 'NOT_A_PAYMENT' };

  const rows = await writer.query<LedgerRow>(
    `SELECT ${LEDGER_COLUMNS} FROM operations.subscriber_payment
      WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
      ORDER BY recorded_at, subscriber_payment_id`,
    { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId } },
  );
  const ledger = rows.map(toLedgerEntry);
  if (ledger.some((entry) => entry.reversesPaymentId === subscriberPaymentId)) {
    return { outcome: 'ALREADY_VOIDED' };
  }
  const latest = latestStandingPaymentId(ledger);
  if (latest !== subscriberPaymentId) {
    return { outcome: 'NOT_LATEST', latestPaymentId: latest ?? subscriberPaymentId };
  }
  if (reversalNeedsSnapshot(ledger, subscriberPaymentId)) return { outcome: 'PREDATES_SNAPSHOT' };

  const inserted = await writer.query<PaymentRow>(
    `INSERT INTO operations.subscriber_payment (
       subscriber_account_id, amount_bob, covers_until, reference, recorded_by, recorded_at,
       kind, reverses_payment_id, reason, payment_method, plan_code, billing_period,
       period_start, list_price_bob
     )
     SELECT subscriber_account_id, -amount_bob, covers_until, NULL, :recordedBy,
            clock_timestamp(), 'REVERSAL', subscriber_payment_id, :reason, payment_method,
            plan_code, billing_period, period_start, list_price_bob
       FROM operations.subscriber_payment
      WHERE subscriber_payment_id = CAST(:subscriberPaymentId AS uuid)
     ON CONFLICT (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL DO NOTHING
     RETURNING ${PAYMENT_COLUMNS}`,
    {
      type: QueryTypes.SELECT,
      transaction,
      replacements: { subscriberPaymentId, reason, recordedBy: recordedBy.slice(0, 200) },
    },
  );
  const reversal = inserted[0];
  if (!reversal) return { outcome: 'ALREADY_VOIDED' };
  await releaseReference(writer, transaction, subscriberPaymentId);

  const reversalEntry: LedgerEntry = {
    kind: 'REVERSAL',
    paymentId: reversal.subscriber_payment_id,
    reversesPaymentId: subscriberPaymentId,
    coversUntil: reversal.covers_until,
    previousPaidUntil: null,
    previousStatus: null,
  };
  const entitlement = recomputeEntitlement(account.status, [...ledger, reversalEntry]);
  const updated = await writer.query<AccountRow>(
    `UPDATE operations.subscriber_account
        SET paid_until = CAST(:paidUntil AS timestamptz), status = :status, updated_at = now()
      WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
      RETURNING ${ACCOUNT_COLUMNS}`,
    {
      type: QueryTypes.SELECT,
      transaction,
      replacements: {
        subscriberAccountId,
        paidUntil: entitlement.paidUntil ? entitlement.paidUntil.toISOString() : null,
        status: entitlement.status,
      },
    },
  );
  const after = updated[0]!;
  await recordAccountEvent(writer, transaction, {
    subscriberAccountId,
    subscriberPaymentId: reversal.subscriber_payment_id,
    kind: 'PAYMENT_REVERSED',
    oldValue: snapshot(account),
    newValue: { ...snapshot(after), reversedPaymentId: subscriberPaymentId },
    actor: recordedBy,
    reason,
  });
  return { outcome: 'VOIDED', reversal, account: after };
}
