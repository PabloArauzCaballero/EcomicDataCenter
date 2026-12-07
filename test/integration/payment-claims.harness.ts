import { QueryTypes, type Sequelize } from 'sequelize';
import { PaymentClaimReadRepository } from '../../src/modules/admin/payment-claim-read.repository';
import { PaymentClaimResolutionService } from '../../src/modules/admin/payment-claim-resolution.service';
import { PaymentClaimRepository } from '../../src/modules/admin/payment-claim.repository';
import {
  claimCreationSchema,
  claimRejectionSchema,
  claimVerificationSchema,
} from '../../src/modules/admin/payment-claim.schemas';
import { SubscriberPaymentRepository } from '../../src/modules/admin/subscriber-payment.repository';
import { FIRST } from './subscriber-ledger.harness';

/**
 * Shared pieces of the payment-claim integration specs (0111). They build the
 * services the API wires, over the writer connection, so what runs is what runs
 * in production under the role `backend_writer`.
 */
export const ORDER_ONE = 'DB-7K2M-9QXA';
export const ORDER_TWO = 'DB-4HJN-PRT2';
export const ORDER_THREE = 'DB-6WZE-3FGC';
export const ORDER_FOUR = 'DB-5BDK-8MSV';
/** Canonical network prefixes, as the site's server computes them. */
export const ORIGIN_A = '203.0.113.0/24';
export const ORIGIN_B = '198.51.100.0/24';

export function claimServices(writer: Sequelize) {
  const reads = new PaymentClaimReadRepository(writer);
  const ledger = new SubscriberPaymentRepository(writer);
  return {
    reads,
    ledger,
    claims: new PaymentClaimRepository(writer, reads),
    resolution: new PaymentClaimResolutionService(writer, ledger, reads),
  };
}

/**
 * A claim as the site files it; the schema normalises it exactly as the route
 * does. It is anchored to the account `FIRST` unless the test says otherwise,
 * because a claim with neither an account nor an inquiry is refused.
 */
export function claimInput(over: Record<string, unknown> = {}) {
  return claimCreationSchema.parse({
    orderCode: ORDER_ONE,
    planCode: 'analista',
    billingPeriod: 'MONTHLY',
    operationNumber: '1234 5678',
    subscriberAccountId: FIRST,
    ...over,
  });
}

/** The nth valid order code (`DB-2222-X222`), for tests that need many. */
export function orderCodeNumber(index: number): string {
  return `DB-2222-${'23456789ABCDEFGHJKMNPQRSTUVWXYZ'.charAt(index)}222`;
}

/** The nth operation number that passes the format rules (at least 5 different digits). */
export const operationNumberNumber = (index: number): string =>
  `4815${String(index).padStart(4, '0')}`;

/** Opens an inquiry (an order that exists before its account) as the table owner; returns its id. */
export async function openInquiry(database: Sequelize, suffix: string): Promise<string> {
  const [row] = await database.query<{ id: string }>(
    `INSERT INTO operations.service_inquiry
       (request_id, full_name, email, plan_code, message, source_route)
     VALUES (gen_random_uuid(), 'Ana Quispe', :email, 'analista', 'quiero el plan analista', '/servicios')
     RETURNING service_inquiry_id::text AS id`,
    { type: QueryTypes.SELECT, replacements: { email: `pedido-${suffix}@example.org` } },
  );
  return row!.id;
}

export const verification = (body: Record<string, unknown> = {}) =>
  claimVerificationSchema.parse(body);

export const rejection = (reason = 'el pago no llegó a mi Yape') =>
  claimRejectionSchema.parse({ reason });

export interface ClaimState {
  readonly status: string;
  readonly subscriber_payment_id: string | null;
  readonly subscriber_account_id: string | null;
  readonly resolved_by: string | null;
  readonly rejection_reason: string | null;
  readonly duplicate_of_payment_id: string | null;
  readonly duplicate_of_claim_id: string | null;
}

/** The stored claim, read as the table owner, whatever the API says. */
export async function claimState(database: Sequelize, claimId: string): Promise<ClaimState> {
  const [row] = await database.query<ClaimState>(
    `SELECT status, subscriber_payment_id::text AS subscriber_payment_id,
            subscriber_account_id::text AS subscriber_account_id, resolved_by, rejection_reason,
            duplicate_of_payment_id::text AS duplicate_of_payment_id,
            duplicate_of_claim_id::text AS duplicate_of_claim_id
       FROM operations.subscriber_payment_claim
      WHERE subscriber_payment_claim_id = :claimId`,
    { type: QueryTypes.SELECT, replacements: { claimId } },
  );
  return row!;
}

export async function countClaimsWhere(database: Sequelize, where = 'true'): Promise<number> {
  const [row] = await database.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM operations.subscriber_payment_claim WHERE ${where}`,
    { type: QueryTypes.SELECT },
  );
  return row!.total;
}

/** Inserts a claim as the table owner, bypassing the API; returns its id. */
export async function insertClaim(
  database: Sequelize,
  row: {
    readonly orderCode?: string;
    readonly account?: string | null;
    readonly planCode?: string;
    readonly operationKey?: string;
    readonly status?: string;
    /** Defaults to a prefix when there is no account, because a claim needs an account or an origin. */
    readonly origin?: string | null;
  } = {},
): Promise<string> {
  const [inserted] = await database.query<{ id: string }>(
    `INSERT INTO operations.subscriber_payment_claim
       (order_code, subscriber_account_id, plan_code, billing_period, list_price_bob,
        operation_number, operation_key, status, origin_key)
     VALUES (:orderCode, :account, :planCode, 'MONTHLY', 150, 'raw number', :operationKey, :status,
             :origin)
     RETURNING subscriber_payment_claim_id::text AS id`,
    {
      type: QueryTypes.SELECT,
      replacements: {
        orderCode: row.orderCode ?? ORDER_ONE,
        account: row.account ?? null,
        planCode: row.planCode ?? 'analista',
        operationKey: row.operationKey ?? 'rawnumber1',
        status: row.status ?? 'OPEN',
        origin:
          row.origin !== undefined
            ? row.origin
            : (row.account ?? null) === null
              ? '203.0.113.0/24'
              : null,
      },
    },
  );
  return inserted!.id;
}
