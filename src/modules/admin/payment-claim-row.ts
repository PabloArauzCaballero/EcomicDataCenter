import type { ClaimStatus } from './payment-claim-rules';
import { listPriceBob } from './subscription-prices';
import type { AccountStatus, BillingPeriod, PlanCode } from './subscription.schemas';

/** One stored payment claim, with the account it names and what else holds its operation number. */
export interface ClaimRow {
  readonly subscriber_payment_claim_id: string;
  readonly order_code: string;
  readonly subscriber_account_id: string | null;
  readonly service_inquiry_id: string | null;
  readonly plan_code: PlanCode;
  readonly billing_period: BillingPeriod;
  readonly list_price_bob: string;
  readonly operation_number: string;
  readonly operation_key: string;
  readonly paid_at: Date | null;
  readonly status: ClaimStatus;
  readonly rejection_reason: string | null;
  readonly claimed_at: Date;
  readonly resolved_at: Date | null;
  readonly resolved_by: string | null;
  readonly subscriber_payment_id: string | null;
  readonly duplicate_of_payment_id: string | null;
  readonly duplicate_of_claim_id: string | null;
  readonly operator_note: string | null;
  /** `claimed_at` with its microseconds, used only for the cursor. */
  readonly claimed_at_key: string;
  readonly account_email: string | null;
  readonly account_full_name: string | null;
  readonly account_plan_code: PlanCode | null;
  readonly account_billing_period: BillingPeriod | null;
  readonly account_status: AccountStatus | null;
  readonly account_paid_until: Date | null;
  /** The payment that stands and holds this operation number today (not the one this claim verified). */
  readonly held_by_payment_id: string | null;
  /** Other OPEN or VERIFIED claims with the same operation number. */
  readonly same_operation_claims: number;
}

/**
 * The select list and joins every read of a claim shares, aliased `c` (claim),
 * `a` (the account it names, if any) and `held` (the payment holding its
 * operation number). Callers add the WHERE, ORDER and LIMIT; a lock is
 * `FOR UPDATE OF c`, because the joins are outer.
 */
export const CLAIM_SELECT = `
SELECT c.subscriber_payment_claim_id::text AS subscriber_payment_claim_id, c.order_code,
       c.subscriber_account_id::text AS subscriber_account_id,
       c.service_inquiry_id::text AS service_inquiry_id, c.plan_code, c.billing_period,
       c.list_price_bob::text AS list_price_bob, c.operation_number, c.operation_key, c.paid_at,
       c.status, c.rejection_reason, c.claimed_at, c.resolved_at, c.resolved_by,
       c.subscriber_payment_id::text AS subscriber_payment_id,
       c.duplicate_of_payment_id::text AS duplicate_of_payment_id,
       c.duplicate_of_claim_id::text AS duplicate_of_claim_id, c.operator_note,
       to_char(c.claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS claimed_at_key,
       a.email AS account_email, a.full_name AS account_full_name,
       a.plan_code AS account_plan_code, a.billing_period AS account_billing_period,
       a.status AS account_status, a.paid_until AS account_paid_until,
       held.subscriber_payment_id::text AS held_by_payment_id,
       (SELECT count(*)::int FROM operations.subscriber_payment_claim other
         WHERE other.operation_key = c.operation_key
           AND other.subscriber_payment_claim_id <> c.subscriber_payment_claim_id
           AND other.status IN ('OPEN', 'VERIFIED')) AS same_operation_claims
  FROM operations.subscriber_payment_claim c
  LEFT JOIN operations.subscriber_account a ON a.subscriber_account_id = c.subscriber_account_id
  LEFT JOIN operations.subscriber_reference_claim held
    ON held.reference_key = c.operation_key
   AND held.subscriber_payment_id IS DISTINCT FROM c.subscriber_payment_id`;

/** The last characters of the operation number: enough for the customer to recognise it, not to reuse it. */
const TAIL_LENGTH = 4;

/**
 * What the site may read back about its own claim: state and what was asked, the
 * operation number only by its tail, no e-mail and nothing about anybody else.
 */
export function toSiteClaim(row: ClaimRow) {
  return {
    claimId: row.subscriber_payment_claim_id,
    orderCode: row.order_code,
    status: row.status,
    planCode: row.plan_code,
    billingPeriod: row.billing_period,
    listPriceBob: row.list_price_bob,
    operationNumberTail: row.operation_key.slice(-TAIL_LENGTH),
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    claimedAt: row.claimed_at.toISOString(),
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
    rejectionReason: row.rejection_reason,
  };
}

/** Whether the claim and the account it names are for the same plan and period (null without an account). */
function planMatchesAccount(row: ClaimRow): boolean | null {
  if (row.account_plan_code === null || row.account_billing_period === null) return null;
  return (
    row.account_plan_code === row.plan_code && row.account_billing_period === row.billing_period
  );
}

/** What the operator's queue shows: everything about the claim, its account and its duplicates. */
export function toAdminClaim(row: ClaimRow) {
  const isDuplicate =
    row.duplicate_of_payment_id !== null ||
    row.duplicate_of_claim_id !== null ||
    row.held_by_payment_id !== null ||
    row.same_operation_claims > 0;
  return {
    claimId: row.subscriber_payment_claim_id,
    orderCode: row.order_code,
    status: row.status,
    planCode: row.plan_code,
    billingPeriod: row.billing_period,
    listPriceBob: row.list_price_bob,
    operationNumber: row.operation_number,
    operationKey: row.operation_key,
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    claimedAt: row.claimed_at.toISOString(),
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
    resolvedBy: row.resolved_by,
    rejectionReason: row.rejection_reason,
    operatorNote: row.operator_note,
    subscriberAccountId: row.subscriber_account_id,
    serviceInquiryId: row.service_inquiry_id,
    subscriberPaymentId: row.subscriber_payment_id,
    duplicate: {
      isDuplicate,
      ofPaymentId: row.duplicate_of_payment_id,
      ofClaimId: row.duplicate_of_claim_id,
      heldByPaymentId: row.held_by_payment_id,
      sameOperationClaims: row.same_operation_claims,
    },
    account:
      row.subscriber_account_id === null || row.account_email === null
        ? null
        : {
            email: row.account_email,
            fullName: row.account_full_name,
            planCode: row.account_plan_code,
            billingPeriod: row.account_billing_period,
            status: row.account_status,
            paidUntil: row.account_paid_until ? row.account_paid_until.toISOString() : null,
            listPriceBob:
              row.account_plan_code && row.account_billing_period
                ? listPriceBob(row.account_plan_code, row.account_billing_period).toFixed(2)
                : null,
            planMatchesClaim: planMatchesAccount(row),
          },
  };
}
