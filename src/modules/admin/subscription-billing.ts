import { endOfLaPazDay } from './subscription-account-row';
import type { AccountStatus, BillingPeriod } from './subscription.schemas';

export { LIST_PRICES_BOB, listPriceBob } from './subscription-prices';
export {
  MIN_DISTINCT_REFERENCE_CHARACTERS,
  MIN_REFERENCE_KEY_LENGTH,
  referenceError,
  referenceIssueMessage,
  referenceKey,
  referenceProblem,
} from './subscription-reference';

/**
 * Months of access one payment buys. The annual price is ten months' worth
 * (`LIST_PRICES_BOB`) and grants twelve: that is the discount.
 */
export const MONTHS_OF_ACCESS: Readonly<Record<BillingPeriod, number>> = {
  MONTHLY: 1,
  ANNUAL: 12,
};

/** The furthest an operator may push a covered day past today, in months. */
export const MAX_COVERAGE_AHEAD_MONTHS = 13;

/** True when two amounts in bolivianos are the same to the centavo. */
export function sameAmount(left: number, right: number): boolean {
  return Math.round(left * 100) === Math.round(right * 100);
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Bolivia keeps UTC−4 all year, so the calendar day in La Paz is a fixed shift. */
const LA_PAZ_OFFSET_MS = -4 * HOUR_MS;

/** The calendar day (YYYY-MM-DD) it is in La Paz at `instant`. */
export function laPazDay(instant: Date): string {
  return new Date(instant.getTime() + LA_PAZ_OFFSET_MS).toISOString().slice(0, 10);
}

function parts(day: string): { year: number; month: number; date: number } {
  const [year, month, date] = day.split('-').map(Number);
  return { year: year!, month: month!, date: date! };
}

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function format(year: number, month: number, date: number): string {
  const pad = (value: number, width: number) => String(value).padStart(width, '0');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(date, 2)}`;
}

/** Whether `day` names a real calendar day, so 2026-02-30 is refused. */
export function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false;
  const { year, month, date } = parts(day);
  return month >= 1 && month <= 12 && date >= 1 && date <= daysIn(year, month);
}

export function addDays(day: string, days: number): string {
  const { year, month, date } = parts(day);
  return new Date(Date.UTC(year, month - 1, date) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * `day` plus whole calendar months. A day that does not exist in the target
 * month falls to that month's last day, and the last day of a month stays the
 * last day (31 Dec + 1 month is 31 Jan, 31 Jan + 1 month is 28 Feb, then 31
 * Mar), so a plan renewed at month's end does not drift earlier each time.
 */
export function addMonths(day: string, months: number): string {
  const { year, month, date } = parts(day);
  const index = month - 1 + months;
  const targetYear = year + Math.floor(index / 12);
  const targetMonth = (((index % 12) + 12) % 12) + 1;
  const lastOfTarget = daysIn(targetYear, targetMonth);
  const wasLastDay = date === daysIn(year, month);
  return format(targetYear, targetMonth, wasLastDay ? lastOfTarget : Math.min(date, lastOfTarget));
}

export interface Coverage {
  /** First day this payment pays for. */
  readonly periodStart: string;
  /** Last day it covers, which `paid_until` becomes the end of. */
  readonly coversUntil: string;
  /** True when the operator named the day instead of the core computing it. */
  readonly overridden: boolean;
}

/**
 * The period a payment buys: `GREATEST(paid_until, today in La Paz)` plus one
 * or twelve months by `billing_period`. A renewal made while days remain adds to
 * them, so none of what was paid is lost; one made after the plan lapsed counts
 * from today, so a late payer is not billed for the gap.
 *
 * `override` replaces the computed day. It is checked by
 * `coversUntilOverrideError` and recorded as overridden.
 */
export function planCoverage(input: {
  readonly paidUntil: Date | null;
  readonly now: Date;
  readonly billingPeriod: BillingPeriod;
  readonly override: string | null;
}): Coverage {
  const today = laPazDay(input.now);
  const stillPaid = input.paidUntil !== null && input.paidUntil.getTime() >= input.now.getTime();
  const baseDay = stillPaid ? laPazDay(input.paidUntil) : today;
  const periodStart = stillPaid ? addDays(baseDay, 1) : today;
  if (input.override !== null) {
    return { periodStart, coversUntil: input.override, overridden: true };
  }
  return {
    periodStart,
    coversUntil: addMonths(baseDay, MONTHS_OF_ACCESS[input.billingPeriod]),
    overridden: false,
  };
}

/** Why an operator-chosen covered day is refused, or null when it is acceptable. */
export function coversUntilOverrideError(day: string, now: Date): string | null {
  if (!isRealDay(day)) return 'Not a calendar day';
  const today = laPazDay(now);
  if (day < today) return 'The covered day is already past';
  if (day > addMonths(today, MAX_COVERAGE_AHEAD_MONTHS)) {
    return `The covered day is more than ${MAX_COVERAGE_AHEAD_MONTHS} months ahead`;
  }
  return null;
}

/** Statuses a payment moves to ACTIVE; a suspended or cancelled account stays as it is. */
const PAYMENT_ACTIVATES: readonly AccountStatus[] = ['PENDING', 'TRIAL', 'ACTIVE'];

export function paymentActivates(status: AccountStatus): boolean {
  return PAYMENT_ACTIVATES.includes(status);
}

/** The ledger columns the entitlement is recomputed from. */
export interface LedgerEntry {
  readonly kind: 'PAYMENT' | 'REVERSAL';
  readonly paymentId: string;
  readonly reversesPaymentId: string | null;
  readonly coversUntil: string;
  readonly previousPaidUntil: Date | null;
  readonly previousStatus: AccountStatus | null;
}

function standingPayments(entries: readonly LedgerEntry[]): LedgerEntry[] {
  const reversed = new Set(
    entries.filter((entry) => entry.kind === 'REVERSAL').map((entry) => entry.reversesPaymentId),
  );
  return entries.filter((entry) => entry.kind === 'PAYMENT' && !reversed.has(entry.paymentId));
}

/**
 * The one payment of the account that may be reversed: among those that stand,
 * the one that covers the latest day, and the last recorded of two that tie.
 *
 * Only the latest can go. `paid_until` is the latest covered day, so reversing
 * an earlier payment would leave it where it was and hand its period over for
 * free; the operator reverses the later ones first. `entries` must be in
 * recording order. Null when nothing stands.
 */
export function latestStandingPaymentId(entries: readonly LedgerEntry[]): string | null {
  let latest: LedgerEntry | null = null;
  for (const entry of standingPayments(entries)) {
    if (latest === null || entry.coversUntil >= latest.coversUntil) latest = entry;
  }
  return latest?.paymentId ?? null;
}

/**
 * Whether reversing `paymentId` would have to guess what the account was before
 * its first payment. That is the case when it leaves no payment standing and the
 * first payment of the account was recorded before 0110, so it kept no snapshot
 * of the status it found: sending the account to PENDING would be an invention.
 */
export function reversalNeedsSnapshot(entries: readonly LedgerEntry[], paymentId: string): boolean {
  const remaining = standingPayments(entries).filter((entry) => entry.paymentId !== paymentId);
  if (remaining.length > 0) return false;
  const first = entries.find((entry) => entry.kind === 'PAYMENT');
  return first !== undefined && first.previousStatus === null;
}

/**
 * What `paid_until` and `status` are once some payments are reversed, computed
 * from the ledger and not from what is stored.
 *
 * `paid_until` is the latest covered day among the payments not reversed, or —
 * when the account had days before its first payment (a trial) — that earlier
 * instant if it is later. With no payment left, an ACTIVE account goes back to
 * the state it was in before its first payment (PENDING, or TRIAL), because the
 * only reason it was ACTIVE is gone. SUSPENDED and CANCELLED are decisions and
 * are never touched here.
 *
 * `entries` must be in recording order.
 */
export function recomputeEntitlement(
  status: AccountStatus,
  entries: readonly LedgerEntry[],
): { paidUntil: Date | null; status: AccountStatus } {
  const standing = standingPayments(entries);
  const first = entries.find((entry) => entry.kind === 'PAYMENT');

  const instants = standing.map((entry) => endOfLaPazDay(entry.coversUntil).getTime());
  if (first?.previousPaidUntil) instants.push(first.previousPaidUntil.getTime());
  const paidUntil = instants.length > 0 ? new Date(Math.max(...instants)) : null;

  if (status !== 'ACTIVE' || standing.length > 0) return { paidUntil, status };
  const before = first?.previousStatus ?? null;
  if (before === 'TRIAL' || (before === 'ACTIVE' && paidUntil !== null)) {
    return { paidUntil, status: before };
  }
  return { paidUntil, status: 'PENDING' };
}

const STATUS_TRANSITIONS: Readonly<Record<AccountStatus, readonly AccountStatus[]>> = {
  PENDING: ['ACTIVE', 'SUSPENDED', 'CANCELLED'],
  TRIAL: ['ACTIVE', 'SUSPENDED', 'CANCELLED'],
  ACTIVE: ['SUSPENDED', 'CANCELLED'],
  SUSPENDED: ['ACTIVE', 'CANCELLED'],
  CANCELLED: ['ACTIVE'],
};

export type TransitionVerdict =
  'UNCHANGED' | 'ALLOWED' | 'NOT_ALLOWED' | 'REASON_REQUIRED' | 'PAYMENT_REQUIRED';

/** Shortest reason an operator must give to change a status by hand. */
export const MIN_REASON_LENGTH = 5;

/**
 * Whether an operator may move an account from one status to another by hand.
 *
 * TRIAL and PENDING are only ever the start of an account, never a place to go
 * back to. Every real change needs a reason (`MIN_REASON_LENGTH` characters),
 * which the history keeps: moving a TRIAL account to ACTIVE with no payment on
 * it is a courtesy that must say why. Activating needs some paid time on the
 * account (`paid_until` set), and a CANCELLED account comes back only after a
 * payment recorded since the cancellation: leaving CANCELLED by PATCH alone
 * would hand back an access that was ended, with a `paid_until` that may still
 * be in the future.
 */
export function judgeStatusTransition(input: {
  readonly from: AccountStatus;
  readonly to: AccountStatus;
  readonly hasPaidUntil: boolean;
  readonly paidSinceCancellation: boolean;
  readonly reason: string | null;
}): TransitionVerdict {
  if (input.from === input.to) return 'UNCHANGED';
  if (!STATUS_TRANSITIONS[input.from].includes(input.to)) return 'NOT_ALLOWED';
  if ((input.reason ?? '').trim().length < MIN_REASON_LENGTH) return 'REASON_REQUIRED';
  if (input.to !== 'ACTIVE') return 'ALLOWED';
  if (!input.hasPaidUntil) return 'PAYMENT_REQUIRED';
  if (input.from === 'CANCELLED' && !input.paidSinceCancellation) return 'PAYMENT_REQUIRED';
  return 'ALLOWED';
}
