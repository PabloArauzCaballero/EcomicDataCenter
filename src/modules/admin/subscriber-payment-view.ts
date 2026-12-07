import { ConflictError, NotFoundError } from '../../common/errors/application.error';
import type { AccountEventRow } from './subscriber-account-event';
import type { PaymentRow, RecordedPayment, VoidOutcome } from './subscriber-payment-row';

export function toPaymentItem(row: PaymentRow) {
  return {
    subscriberPaymentId: row.subscriber_payment_id,
    subscriberAccountId: row.subscriber_account_id,
    amountBob: row.amount_bob,
    coversUntil: row.covers_until,
    reference: row.reference,
    recordedBy: row.recorded_by,
    recordedAt: row.recorded_at.toISOString(),
    kind: row.kind,
    reversesPaymentId: row.reverses_payment_id,
    reversedByPaymentId: row.reversed_by_payment_id ?? null,
    reason: row.reason,
    method: row.payment_method,
    planCode: row.plan_code,
    billingPeriod: row.billing_period,
    periodStart: row.period_start,
    listPriceBob: row.list_price_bob,
    coverageOverridden: row.coverage_overridden,
    amountMismatchConfirmed: row.amount_mismatch_confirmed,
  };
}

export function toEventItem(row: AccountEventRow) {
  return {
    subscriberAccountEventId: row.subscriber_account_event_id,
    subscriberAccountId: row.subscriber_account_id,
    subscriberPaymentId: row.subscriber_payment_id,
    kind: row.kind,
    oldValue: row.old_value,
    newValue: row.new_value,
    actor: row.actor,
    reason: row.reason,
    occurredAt: row.occurred_at.toISOString(),
  };
}

/** The warning that goes with a recorded payment that did not reactivate its account, or null. */
export function paymentNotice(result: RecordedPayment) {
  if (!result.accountNotReactivated) return null;
  return {
    code: 'ACCOUNT_NOT_REACTIVATED',
    status: result.account.status,
    message: `The payment was recorded, but the account is ${result.account.status}: reactivate it explicitly if that is the intent.`,
  };
}

/** Turns every way a reversal can be refused into its HTTP answer; returns only when it was recorded. */
export function assertVoided(
  result: VoidOutcome,
  subscriberAccountId: string,
  subscriberPaymentId: string,
): asserts result is Extract<VoidOutcome, { outcome: 'VOIDED' }> {
  if (result.outcome === 'NO_ACCOUNT') {
    throw new NotFoundError('Subscriber account', subscriberAccountId);
  }
  if (result.outcome === 'NO_PAYMENT') {
    throw new NotFoundError('Subscriber payment', subscriberPaymentId);
  }
  if (result.outcome === 'NOT_A_PAYMENT') {
    throw new ConflictError('Only a payment can be reversed, not a reversal', {
      reason: 'NOT_A_PAYMENT',
    });
  }
  if (result.outcome === 'ALREADY_VOIDED') {
    throw new ConflictError('This payment was already reversed', {
      reason: 'PAYMENT_ALREADY_VOIDED',
    });
  }
  if (result.outcome === 'NOT_LATEST') {
    throw new ConflictError(
      'Only the latest payment of the account can be reversed: reverse the payments after it first',
      { reason: 'PAYMENT_NOT_LATEST', latestPaymentId: result.latestPaymentId },
    );
  }
  if (result.outcome === 'PREDATES_SNAPSHOT') {
    throw new ConflictError(
      'This payment was recorded before the ledger kept the account state it found, so reversing it cannot restore that state',
      { reason: 'PAYMENT_PREDATES_SNAPSHOT' },
    );
  }
}
