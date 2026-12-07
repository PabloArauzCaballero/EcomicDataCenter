import { ConflictError } from '../../common/errors/application.error';
import type { ClaimCreation } from './payment-claim.schemas';

/** The claim an order already has waiting, as much of it as the answer to a second filing may use. */
export interface OpenClaim {
  readonly id: string;
  readonly key: string;
  readonly claimedAt: Date;
  readonly accountId: string | null;
  readonly inquiryId: string | null;
}

/**
 * The 409 for an order that already has a claim waiting. What it says about that
 * claim (its id, when it was filed and above all whether the operation number is
 * the same, which would tell anybody whether a Yape number was already used) is
 * given only to a caller who proves to own it: the same account, or, for a claim
 * without an account, the same inquiry. Anybody else, and a caller with no proof
 * at all, gets the bare 409, identical whatever the open claim holds.
 *
 * A claim filed before the customer had an account stays without one while it
 * waits, so the account the filing names owns it too when it was opened from the
 * claim's inquiry (`accountInquiryId`, read from the account's own row).
 */
export function alreadyOpenError(
  open: OpenClaim | null,
  key: string,
  claim: ClaimCreation,
  accountInquiryId: string | null = null,
): ConflictError {
  const message = 'This order already has a payment claim waiting for verification';
  const ownsIt =
    open !== null &&
    ((open.accountId !== null && open.accountId === claim.subscriberAccountId) ||
      (open.accountId === null &&
        open.inquiryId !== null &&
        ((claim.subscriberAccountId === null && open.inquiryId === claim.serviceInquiryId) ||
          (claim.subscriberAccountId !== null && open.inquiryId === accountInquiryId))));
  if (!open || !ownsIt) return new ConflictError(message, { reason: 'CLAIM_ALREADY_OPEN' });
  return new ConflictError(message, {
    reason: 'CLAIM_ALREADY_OPEN',
    claimId: open.id,
    claimedAt: open.claimedAt.toISOString(),
    sameOperationNumber: open.key === key,
  });
}
