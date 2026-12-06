import type { PaymentRow } from '../subscriber-payment.repository';
import type { AccountRow } from '../subscription-account-row';
import type { Payment } from '../subscription.schemas';
import { ACCOUNT, fakeWriter, type RecordedQuery } from './subscription-fixtures';

/** Rows and a writer that answers like the database for the payment specs. */
export const ID = ACCOUNT.subscriber_account_id;
export const NOW = new Date('2026-12-06T15:00:00.000Z');
export const LA_PAZ_END = (day: string) => new Date(`${day}T23:59:59.000-04:00`);

export const LAPSED: AccountRow = {
  ...ACCOUNT,
  status: 'PENDING',
  paid_until: null,
};

export function paymentRow(over: Partial<PaymentRow> = {}): PaymentRow {
  return {
    subscriber_payment_id: '5b7a1c2d-0000-4000-8000-00000000000a',
    subscriber_account_id: ID,
    amount_bob: '350.00',
    covers_until: '2027-01-06',
    reference: 'QR-1',
    recorded_by: 'operator',
    recorded_at: new Date('2026-12-06T15:00:00.000Z'),
    kind: 'PAYMENT',
    reverses_payment_id: null,
    reason: null,
    plan_code: 'analista',
    billing_period: 'MONTHLY',
    period_start: '2026-12-06',
    list_price_bob: '350.00',
    coverage_overridden: false,
    amount_mismatch_confirmed: false,
    ...over,
  };
}

export const payment = (over: Partial<Payment> = {}): Payment => ({
  amountBob: 350,
  reference: 'QR-1',
  confirmAmountMismatch: false,
  ...over,
});

/** The error a promise rejects with; the test fails if it resolves. */
export async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject');
}

export function on(calls: RecordedQuery[], fragment: string): RecordedQuery[] {
  return calls.filter((call) => call.sql.includes(fragment));
}

/** Answers like the database would for the statements `recordPayment` issues. */
export function ledgerWriter(account: AccountRow, inserted: PaymentRow[] = [paymentRow()]) {
  return fakeWriter((sql) => {
    if (sql.includes('FROM operations.subscriber_account') && sql.includes('FOR UPDATE')) {
      return [account];
    }
    if (sql.startsWith('INSERT INTO operations.subscriber_payment')) return inserted;
    if (sql.startsWith('UPDATE operations.subscriber_account'))
      return [{ ...account, status: 'ACTIVE' }];
    if (sql.includes('WHERE reference_key = :referenceKey')) {
      return [paymentRow({ subscriber_account_id: 'other-account' })];
    }
    return [];
  });
}
