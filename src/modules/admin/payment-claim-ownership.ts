import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import type { OpenClaim } from './payment-claim-conflict';
import type { ClaimCreation } from './payment-claim.schemas';

/**
 * WHO OWNS A PAYMENT CLAIM. The one model; the read (`latestForOrder`) and the
 * conflict answer (`alreadyOpenError`) both follow it and nothing else.
 *
 * 1. A claim WITH an account belongs to that account, at every state. Only a
 *    query (or a filing) that names that same account sees it.
 * 2. A claim WITHOUT an account is anchored to an inquiry and is seen through
 *    two doors that do NOT filter alike:
 *    a. By the ORDER: a query that names that inquiry (the site verified
 *       server-side that the inquiry belongs to the order code) sees it at
 *       EVERY state; the read applies no status filter here. VERIFYING names the
 *       account, so a verified claim stops being «without an account» and
 *       rule 1 serves it; REJECTING does not, so a rejected claim stays without
 *       an account and stays visible through this door.
 *    b. By an ACCOUNT that inherits it (rule 3): only while the claim is OPEN.
 *       Once rejected, the inheriting account no longer sees it.
 * 3. An account INHERITS rule 2 only if all three hold, read from the account's
 *    and the inquiry's own rows, never from anything the caller sends:
 *    a. its `service_inquiry_id` is the claim's inquiry;
 *    b. it is the ONLY account carrying that inquiry (two accounts sharing one
 *       inquiry: neither inherits, nobody sees the claim through it);
 *    c. its e-mail is the inquiry's e-mail (case apart).
 *    The uniqueness in (b) is enforced where it is read (fail closed: a second
 *    account appearing later makes the first lose the inheritance, never share
 *    it), not by an index: no migration was added for it.
 * 4. The 409 on a second filing for an order gives its details (`claimId`,
 *    `claimedAt`, `sameOperationNumber`) only to the proven owner: the same
 *    account (rule 1), or, for a claim without an account, a filing that carries
 *    the SAME inquiry as the open claim and, if it names an account, that
 *    account inherits it (rule 3). Anybody else gets the bare 409, identical
 *    whatever the open claim holds. A filing that names an account but not the
 *    claim's inquiry proves nothing about it.
 * 5. The order code alone proves nothing, and «not yours» and «there is none»
 *    are the same answer.
 *
 * Not done: the 409s do not count against the daily limit of the order. That
 * limit counts rows and a 409 writes none; counting it needs a table (a
 * migration). It is not needed for the oracle either: a stranger's 409 is bare.
 */

/**
 * SQL (an `EXISTS`): `:account` names an account that inherits the claim whose
 * inquiry is `inquiryExpression` (rule 3). `:account` must be bound.
 */
export function accountInheritsInquirySql(inquiryExpression: string): string {
  return `EXISTS (
            SELECT 1 FROM operations.subscriber_account a
              JOIN operations.service_inquiry i ON i.service_inquiry_id = a.service_inquiry_id
             WHERE a.subscriber_account_id = CAST(:account AS uuid)
               AND a.service_inquiry_id = ${inquiryExpression}
               AND lower(a.email) = lower(i.email)
               AND NOT EXISTS (
                 SELECT 1 FROM operations.subscriber_account other
                  WHERE other.service_inquiry_id = a.service_inquiry_id
                    AND other.subscriber_account_id <> a.subscriber_account_id))`;
}

/** Whether `accountId` inherits the claims anchored to `inquiryId` (rule 3), read in `transaction`. */
export async function accountInheritsInquiry(
  writer: Sequelize,
  transaction: Transaction,
  accountId: string,
  inquiryId: string,
): Promise<boolean> {
  const rows = await writer.query<{ owns: boolean }>(
    `SELECT ${accountInheritsInquirySql('CAST(:inquiry AS uuid)')} AS owns`,
    {
      type: QueryTypes.SELECT,
      transaction,
      replacements: { account: accountId, inquiry: inquiryId },
    },
  );
  return rows[0]?.owns === true;
}

/**
 * Rule 3 for the account of a filing over the order's open claim: read only when
 * it can matter (the open claim has no account, the filing names an account and
 * carries the claim's own inquiry), false otherwise.
 */
export async function filingAccountInherits(
  writer: Sequelize,
  transaction: Transaction,
  claim: ClaimCreation,
  open: OpenClaim | null,
): Promise<boolean> {
  if (
    open === null ||
    open.accountId !== null ||
    open.inquiryId === null ||
    open.inquiryId !== claim.serviceInquiryId ||
    claim.subscriberAccountId === null
  ) {
    return false;
  }
  return accountInheritsInquiry(writer, transaction, claim.subscriberAccountId, open.inquiryId);
}
