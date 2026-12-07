import { listPriceBob, sameAmount } from './subscription-billing';
import { referenceKey, referenceProblem } from './subscription-reference';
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
 * The alphabet of the site's order codes (no 0, 1, I, L or O, so a code read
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
  // The ledger's own rules (ASCII only, length, entropy, a digit), so a number that can be
  // filed can also be recorded as a payment's reference, under the same key.
  const problem = referenceProblem(text, 'operation number');
  if (problem !== null) return problem.message;
  if (operationKey(text).length > OPERATION_KEY_MAX_LENGTH) {
    return `The operation number has more than ${OPERATION_KEY_MAX_LENGTH} letters or digits`;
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
 * What the core keeps in check by itself, in separate buckets so that one kind
 * of caller cannot starve another. The site limits «ya pagué» per IP and per
 * account (5 a day) at its own edge; these are the core's backstops.
 *
 * A claim must be anchored to a real row the core holds, an account or an
 * inquiry (see `claimIsAnchored`): the order code itself is the site's and the
 * core cannot look it up. A claim of an account has no global cap at all, only
 * its account's; one without an account (an order that exists before the
 * account) goes in its own bucket, small, per origin (the network prefix the
 * site passes) and per inquiry, so filling that bucket never blocks a customer
 * with an account.
 */
export const CLAIM_LIMITS = {
  /** Claims filed for one order code in a rolling 24 hours, rejected ones included. */
  perOrderPerDay: 5,
  /** Claims one account may have waiting at once. */
  openPerAccount: 3,
  /** Claims without an account that one inquiry may have waiting. */
  openPerInquiry: 3,
  /** Claims without an account that one origin may have waiting. */
  openPerOrigin: 10,
  /**
   * Claims without an account waiting in the whole queue: the bucket's own cap.
   * This is the default; `CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT` overrides it.
   */
  openWithoutAccount: 100,
} as const;

/** From this share of the bucket without an account the core warns the operator. */
export const CLAIM_BUCKET_WARNING_SHARE = 0.7;

/**
 * How full the bucket of claims without an account is once one more is filed:
 * `warning` from 70 % of its cap, `full` at the cap. `open` is what waits now.
 */
export function claimBucketLevel(open: number, limit: number): 'ok' | 'warning' | 'full' {
  if (open >= limit) return 'full';
  return open + 1 >= Math.ceil(limit * CLAIM_BUCKET_WARNING_SHARE) ? 'warning' : 'ok';
}

export type ClaimLimitReason =
  | 'ORDER_DAILY_LIMIT'
  | 'ACCOUNT_OPEN_LIMIT'
  | 'INQUIRY_OPEN_LIMIT'
  | 'ORIGIN_OPEN_LIMIT'
  | 'NO_ACCOUNT_BUCKET_FULL';

export interface ClaimCounts {
  readonly filedForOrderInDay: number;
  readonly openForAccount: number;
  readonly openForInquiry: number;
  readonly openForOrigin: number;
  readonly openWithoutAccount: number;
}

/** A claim needs an account or an inquiry the core holds; null for both is refused. */
export function claimIsAnchored(anchor: {
  readonly subscriberAccountId: string | null;
  readonly serviceInquiryId: string | null;
}): boolean {
  return anchor.subscriberAccountId !== null || anchor.serviceInquiryId !== null;
}

/**
 * A claim without an account is counted in the bucket of its origin, so it must
 * carry one: with no origin it would fall in no bucket (a NULL compares equal to
 * nothing) and escape the limit. Anchored claims of an account need none.
 */
export function claimHasBucket(claim: {
  readonly subscriberAccountId: string | null;
  readonly origin: string | null;
}): boolean {
  return claim.subscriberAccountId !== null || claim.origin !== null;
}

const IPV4_PREFIX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.0\/24$/u;
const HEXTET = /^[0-9a-f]{1,4}$/u;

/** The first four groups of an IPv6 address written as a prefix, or null when it is not a /64. */
function ipv6Prefix(text: string): string | null {
  const match = /^([0-9a-f:]+)\/64$/u.exec(text);
  if (!match || !match[1] || match[1].includes(':::')) return null;
  const sides = match[1].split('::');
  if (sides.length > 2) return null;
  const head = sides[0] ? sides[0].split(':') : [];
  const tail = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (sides.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(sides.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.length !== 8 || !groups.every((group) => HEXTET.test(group))) return null;
  const numbers = groups.map((group) => parseInt(group, 16));
  if (numbers.slice(4).some((value) => value !== 0)) return null;
  return `${numbers
    .slice(0, 4)
    .map((value) => value.toString(16))
    .join(':')}::/64`;
}

/**
 * An origin as it is stored: the canonical network prefix of the caller, an IPv4
 * /24 (`203.0.113.0/24`) or an IPv6 /64 (`2001:db8:0:1::/64`, groups without
 * leading zeros). Null for anything else, an empty text included.
 *
 * The origin is computed by the site's server from the client address it trusts
 * and sent over its authenticated role; the core never derives it and must not
 * be given a value from a free field of the browser.
 */
export function normalizeOrigin(origin: string | null): string | null {
  const text = (origin ?? '').normalize('NFKC').trim().toLowerCase();
  const v4 = IPV4_PREFIX.exec(text);
  if (v4) {
    const octets = [v4[1], v4[2], v4[3]].map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    return `${octets.join('.')}.0/24`;
  }
  return ipv6Prefix(text);
}

/** Which limit a new claim would exceed, or null. `hasAccount` picks the bucket. */
export function claimLimitReason(
  counts: ClaimCounts,
  hasAccount: boolean,
  openWithoutAccountLimit: number = CLAIM_LIMITS.openWithoutAccount,
): ClaimLimitReason | null {
  if (counts.filedForOrderInDay >= CLAIM_LIMITS.perOrderPerDay) return 'ORDER_DAILY_LIMIT';
  if (hasAccount) {
    return counts.openForAccount >= CLAIM_LIMITS.openPerAccount ? 'ACCOUNT_OPEN_LIMIT' : null;
  }
  if (counts.openWithoutAccount >= openWithoutAccountLimit) return 'NO_ACCOUNT_BUCKET_FULL';
  if (counts.openForOrigin >= CLAIM_LIMITS.openPerOrigin) return 'ORIGIN_OPEN_LIMIT';
  if (counts.openForInquiry >= CLAIM_LIMITS.openPerInquiry) return 'INQUIRY_OPEN_LIMIT';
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
