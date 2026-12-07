import { listPriceBob, sameAmount } from './subscription-billing';
import { MIN_REFERENCE_KEY_LENGTH, referenceKey } from './subscription-reference';
import type { BillingPeriod, PlanCode } from './subscription.schemas';

/**
 * The rules of a payment claim («ya pagué») that need no database.
 *
 * A claim is what the customer says after paying the Yape QR: the order code
 * that went on the transfer and the operation number Yape gave. It is never a
 * payment. These functions decide what is acceptable to file, how many may be
 * waiting, and how a claim may change state; the repository only applies them.
 */

export const CLAIM_STATUSES = ['OPEN', 'VERIFIED', 'REJECTED'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/* ------------------------------------------------------------ order code */

/**
 * The alphabet of the site's order codes (no 0, 1, I, L, O or U, so a code read
 * aloud or copied by hand is not confused). It is the site's: the core only
 * checks the shape, it does not derive or look up the order.
 */
export const ORDER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const ORDER_CODE = /^DB-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u;

/**
 * An order code as it is stored and compared: `DB-XXXX-XXXX` in capitals. The
 * customer's spelling is forgiven (lowercase, spaces, missing or extra hyphens,
 * full-width characters), the alphabet is not. Null when it is not a code.
 */
export function normalizeOrderCode(raw: string): string | null {
  const squeezed = raw
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '');
  if (squeezed.length !== 10 || !squeezed.startsWith('DB')) return null;
  const candidate = `DB-${squeezed.slice(2, 6)}-${squeezed.slice(6)}`;
  return ORDER_CODE.test(candidate) ? candidate : null;
}

/* ------------------------------------------------------ operation number */

/** What the customer types is kept as typed up to this many characters. */
export const OPERATION_TEXT_MAX_LENGTH = 64;
/** A Yape operation number is far shorter than this once normalised. */
export const OPERATION_KEY_MAX_LENGTH = 32;
/** Fewer different characters than this (000000, 111111, aaaaaa) is not a real number. */
const MIN_DISTINCT_CHARACTERS = 3;
/** Letters, digits and the separators people copy with a number: no markup, no free text. */
const OPERATION_CHARACTERS = /^[\p{L}\p{N}][\p{L}\p{N} ._/#-]*$/u;

/**
 * The key of an operation number: the ledger's own normalisation
 * (`referenceKey`, NFKC, lowercase, ASCII letters and digits), so the key of a
 * claim and the `reference_key` of a payment recorded for it are the same text.
 */
export function operationKey(operationNumber: string): string {
  return referenceKey(operationNumber);
}

/** Why an operation number cannot be filed, or null when it can. */
export function operationNumberError(operationNumber: string): string | null {
  const text = operationNumber.trim();
  if (text.length === 0) return 'The operation number is required';
  if (text.length > OPERATION_TEXT_MAX_LENGTH) {
    return `The operation number is longer than ${OPERATION_TEXT_MAX_LENGTH} characters`;
  }
  if (!OPERATION_CHARACTERS.test(text)) {
    return 'The operation number may only hold letters, digits, spaces and . _ / # -';
  }
  const key = operationKey(text);
  if (key.length < MIN_REFERENCE_KEY_LENGTH) {
    return `The operation number needs at least ${MIN_REFERENCE_KEY_LENGTH} letters or digits`;
  }
  if (key.length > OPERATION_KEY_MAX_LENGTH) {
    return `The operation number has more than ${OPERATION_KEY_MAX_LENGTH} letters or digits`;
  }
  if (new Set(key).size < MIN_DISTINCT_CHARACTERS) {
    return 'The operation number uses too few different characters: it is not a Yape operation number';
  }
  return null;
}

/* --------------------------------------------------------- date and price */

/** The customer's approximate payment time may not be older than this. */
export const PAID_AT_MAX_AGE_DAYS = 45;
/** Clock drift tolerated between the customer's device and the core. */
const PAID_AT_FUTURE_TOLERANCE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Why an approximate payment time is refused, or null: not in the future, not older than 45 days. */
export function paidAtError(paidAt: Date, now: Date): string | null {
  if (Number.isNaN(paidAt.getTime())) return 'Not a date and time';
  if (paidAt.getTime() > now.getTime() + PAID_AT_FUTURE_TOLERANCE_MS) {
    return 'The payment time is in the future';
  }
  if (paidAt.getTime() < now.getTime() - PAID_AT_MAX_AGE_DAYS * DAY_MS) {
    return `The payment time is more than ${PAID_AT_MAX_AGE_DAYS} days old`;
  }
  return null;
}

/** The list price the core holds for an order: what a claim records, whatever the browser says. */
export function claimListPrice(planCode: PlanCode, billingPeriod: BillingPeriod): number {
  return listPriceBob(planCode, billingPeriod);
}

/** Whether an amount the site states for the order is the list price (to the centavo). */
export function claimAmountMatches(
  amountBob: number,
  planCode: PlanCode,
  billingPeriod: BillingPeriod,
): boolean {
  return sameAmount(amountBob, claimListPrice(planCode, billingPeriod));
}

/* ----------------------------------------------------------------- limits */

/**
 * What the core keeps in check by itself. The site limits «ya pagué» per IP
 * and per account (5 a day) at its own edge; these are the core's backstops, so
 * a leaked site credential or a bug in the site cannot bury the operator.
 */
export const CLAIM_LIMITS = {
  /** Claims one account may have waiting at once. */
  openPerAccount: 3,
  /** Claims filed for one order code in a rolling 24 hours, rejected ones included. */
  perOrderPerDay: 5,
  /** Claims waiting in the whole queue. */
  openInQueue: 500,
} as const;

export type ClaimLimitReason = 'ACCOUNT_OPEN_LIMIT' | 'ORDER_DAILY_LIMIT' | 'QUEUE_FULL';

export interface ClaimCounts {
  readonly openForAccount: number;
  readonly filedForOrderInDay: number;
  readonly openInQueue: number;
}

/** Which limit a new claim would exceed, or null. */
export function claimLimitReason(counts: ClaimCounts): ClaimLimitReason | null {
  if (counts.openInQueue >= CLAIM_LIMITS.openInQueue) return 'QUEUE_FULL';
  if (counts.filedForOrderInDay >= CLAIM_LIMITS.perOrderPerDay) return 'ORDER_DAILY_LIMIT';
  if (counts.openForAccount >= CLAIM_LIMITS.openPerAccount) return 'ACCOUNT_OPEN_LIMIT';
  return null;
}

/* ------------------------------------------------------------ transitions */

const TRANSITIONS: Readonly<Record<ClaimStatus, readonly ClaimStatus[]>> = {
  OPEN: ['VERIFIED', 'REJECTED'],
  VERIFIED: [],
  REJECTED: [],
};

/** A claim leaves OPEN once, for VERIFIED or REJECTED, and then never changes. */
export function canTransition(from: ClaimStatus, to: ClaimStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** The reason an operator gives for rejecting a claim, at least this long. */
export const MIN_REJECTION_REASON_LENGTH = 5;
