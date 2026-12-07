import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import type { OpenClaim } from './payment-claim-conflict';
import type { ClaimCreation } from './payment-claim.schemas';

/**
 * The inquiry the filing account was opened from, read from the account's own
 * row and only when it can matter: the order's open claim has no account yet and
 * the filing names one. Null otherwise.
 */
export async function accountInquiryOf(
  writer: Sequelize,
  transaction: Transaction,
  claim: ClaimCreation,
  open: OpenClaim | null,
): Promise<string | null> {
  if (open === null || open.accountId !== null || claim.subscriberAccountId === null) return null;
  const rows = await writer.query<{ inquiry_id: string | null }>(
    `SELECT service_inquiry_id::text AS inquiry_id FROM operations.subscriber_account
      WHERE subscriber_account_id = CAST(:id AS uuid)`,
    { type: QueryTypes.SELECT, transaction, replacements: { id: claim.subscriberAccountId } },
  );
  return rows[0]?.inquiry_id ?? null;
}
