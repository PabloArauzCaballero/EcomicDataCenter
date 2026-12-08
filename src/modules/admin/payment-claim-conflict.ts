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
 * Who owns a claim is decided in one place, `payment-claim-ownership.ts` (rule 4).
 * `accountInheritsInquiry` is that file's rule 3 for the account of the filing,
 * read from the database; it only matters for a claim without an account.
 */
export function alreadyOpenError(
  open: OpenClaim | null,
  key: string,
  claim: ClaimCreation,
  accountInheritsInquiry = false,
): ConflictError {
  const message = 'This order already has a payment claim waiting for verification';
  const ownsIt =
    open !== null &&
    (open.accountId !== null
      ? open.accountId === claim.subscriberAccountId
      : open.inquiryId !== null &&
        open.inquiryId === claim.serviceInquiryId &&
        (claim.subscriberAccountId === null || accountInheritsInquiry));
  if (!open || !ownsIt) return new ConflictError(message, { reason: 'CLAIM_ALREADY_OPEN' });
  return new ConflictError(message, {
    reason: 'CLAIM_ALREADY_OPEN',
    claimId: open.id,
    claimedAt: open.claimedAt.toISOString(),
    sameOperationNumber: open.key === key,
  });
}
