import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { ACCOUNT_COLUMNS, type AccountRow } from './subscription-account-row';
import type { LedgerEntry } from './subscription-billing';
import type { AccountStatus, BillingPeriod, PaymentMethod, PlanCode } from './subscription.schemas';

export type PaymentKind = 'PAYMENT' | 'REVERSAL';

export interface PaymentRow {
  readonly subscriber_payment_id: string;
  readonly subscriber_account_id: string;
  /** Negative on a reversal. */
  readonly amount_bob: string;
  readonly covers_until: string;
  readonly reference: string | null;
  readonly recorded_by: string;
  readonly recorded_at: Date;
  readonly kind: PaymentKind;
  readonly reverses_payment_id: string | null;
  readonly reason: string | null;
  /** Null on rows recorded before the method was kept. */
  readonly payment_method: PaymentMethod | null;
  readonly plan_code: PlanCode | null;
  readonly billing_period: BillingPeriod | null;
  readonly period_start: string | null;
  readonly list_price_bob: string | null;
  readonly coverage_overridden: boolean;
  readonly amount_mismatch_confirmed: boolean;
  /** Only the account's list fills this in, naming the reversal that cancelled the row. */
  readonly reversed_by_payment_id?: string | null;
}

export const PAYMENT_COLUMNS = `
  subscriber_payment_id::text AS subscriber_payment_id,
  subscriber_account_id::text AS subscriber_account_id, amount_bob::text AS amount_bob,
  to_char(covers_until, 'YYYY-MM-DD') AS covers_until, reference, recorded_by, recorded_at,
  kind, reverses_payment_id::text AS reverses_payment_id, reason, payment_method, plan_code,
  billing_period,
  to_char(period_start, 'YYYY-MM-DD') AS period_start, list_price_bob::text AS list_price_bob,
  coverage_overridden, amount_mismatch_confirmed`;

export const LEDGER_COLUMNS = `
  subscriber_payment_id::text AS subscriber_payment_id, kind,
  reverses_payment_id::text AS reverses_payment_id,
  to_char(covers_until, 'YYYY-MM-DD') AS covers_until, previous_paid_until, previous_status`;

export interface LedgerRow {
  readonly subscriber_payment_id: string;
  readonly kind: PaymentKind;
  readonly reverses_payment_id: string | null;
  readonly covers_until: string;
  readonly previous_paid_until: Date | null;
  readonly previous_status: AccountStatus | null;
}

export function toLedgerEntry(row: LedgerRow): LedgerEntry {
  return {
    kind: row.kind,
    paymentId: row.subscriber_payment_id,
    reversesPaymentId: row.reverses_payment_id,
    coversUntil: row.covers_until,
    previousPaidUntil: row.previous_paid_until,
    previousStatus: row.previous_status,
  };
}

/** What the account's entitlement was, in the shape the history stores. */
export function snapshot(account: AccountRow): Record<string, unknown> {
  return {
    status: account.status,
    paidUntil: account.paid_until ? account.paid_until.toISOString() : null,
  };
}

export interface RecordedPayment {
  readonly payment: PaymentRow;
  readonly account: AccountRow;
  /**
   * True when the payment was recorded and the days added, but the account is
   * SUSPENDED or CANCELLED and so stays that way: reactivating it is a separate
   * decision of the operator.
   */
  readonly accountNotReactivated: boolean;
}

export type VoidOutcome =
  | { readonly outcome: 'VOIDED'; readonly reversal: PaymentRow; readonly account: AccountRow }
  | { readonly outcome: 'NO_ACCOUNT' }
  | { readonly outcome: 'NO_PAYMENT' }
  | { readonly outcome: 'NOT_A_PAYMENT' }
  | { readonly outcome: 'ALREADY_VOIDED' }
  /** Another payment covers a later day; it has to be reversed first. */
  | { readonly outcome: 'NOT_LATEST'; readonly latestPaymentId: string }
  /** The account's first payment predates the snapshots: what it was before is unknown. */
  | { readonly outcome: 'PREDATES_SNAPSHOT' };

/** Locks the account row until the transaction ends, so its ledger changes one at a time. */
export async function lockAccount(
  writer: Sequelize,
  subscriberAccountId: string,
  transaction: Transaction,
): Promise<AccountRow | null> {
  const rows = await writer.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM operations.subscriber_account
      WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
      FOR UPDATE`,
    { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId } },
  );
  return rows[0] ?? null;
}
