import type { PaymentRow } from '../subscriber-payment.repository';
import type { AccountRow } from '../subscription-account-row';
import { LIST_PRICES_BOB } from '../subscription-prices';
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
    amount_bob: LIST_PRICES_BOB.analista.MONTHLY.toFixed(2),
    covers_until: '2027-01-06',
    reference: 'QR-0001',
    recorded_by: 'operator',
    recorded_at: new Date('2026-12-06T15:00:00.000Z'),
    kind: 'PAYMENT',
    reverses_payment_id: null,
    reason: null,
    payment_method: 'YAPE',
    plan_code: 'analista',
    billing_period: 'MONTHLY',
    period_start: '2026-12-06',
    list_price_bob: LIST_PRICES_BOB.analista.MONTHLY.toFixed(2),
    coverage_overridden: false,
    amount_mismatch_confirmed: false,
    ...over,
  };
}

/** A payment at the list price of Analista's monthly plan, the plan of `ACCOUNT`. */
export const payment = (over: Partial<Payment> = {}): Payment => ({
  amountBob: LIST_PRICES_BOB.analista.MONTHLY,
  reference: 'QR-0001',
  method: 'YAPE',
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

/** The payment, and its account, that already hold the reference in a conflict. */
export const HOLDER_PAYMENT_ID = '5b7a1c2d-0000-4000-8000-0000000000aa';
export const HOLDER_ACCOUNT_ID = '9a7c2f10-0000-4000-8000-0000000000bb';

/**
 * Answers like the database would for the statements `recordPayment` issues.
 * `claimTaken` makes the reference claim find the reference already held by a
 * payment of another account, as the primary key would.
 */
export function ledgerWriter(
  account: AccountRow,
  options: { inserted?: PaymentRow[]; claimTaken?: boolean } = {},
) {
  const inserted = options.inserted ?? [paymentRow()];
  return fakeWriter((sql) => {
    if (sql.includes('FROM operations.subscriber_account') && sql.includes('FOR UPDATE')) {
      return [account];
    }
    if (sql.startsWith('INSERT INTO operations.subscriber_payment')) return inserted;
    if (sql.startsWith('INSERT INTO operations.subscriber_reference_claim')) {
      return options.claimTaken ? [] : [{ reference_key: 'qr0001' }];
    }
    if (sql.includes('FROM operations.subscriber_reference_claim')) {
      return [
        {
          subscriber_payment_id: HOLDER_PAYMENT_ID,
          subscriber_account_id: HOLDER_ACCOUNT_ID,
          recorded_at: new Date('2026-12-01T10:00:00.000Z'),
        },
      ];
    }
    if (sql.startsWith('UPDATE operations.subscriber_account'))
      return [{ ...account, status: 'ACTIVE' }];
    return [];
  });
}
