import { PaymentClaimReadRepository } from '../payment-claim-read.repository';
import { PaymentClaimRepository } from '../payment-claim.repository';
import { claimCreationSchema } from '../payment-claim.schemas';
import { PaymentClaimResolutionService } from '../payment-claim-resolution.service';
import type { ClaimRow } from '../payment-claim-row';
import type { SubscriberPaymentRepository } from '../subscriber-payment.repository';
import type { AccountRow } from '../subscription-account-row';
import type { Payment } from '../subscription.schemas';
import { ACCOUNT, fakeWriter } from './subscription-fixtures';
import { paymentRow } from './subscription-payment-fixtures';

/** Rows and a writer that answers like the database for the payment-claim specs. */
export const CLAIM_ID = 'c1a1b2c3-0000-4000-8000-0000000000c1';
export const ORDER = 'DB-7K2M-9QXA';
export const ACCOUNT_ID = '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f';
export const PAYMENT_ID = '5b7a1c2d-0000-4000-8000-00000000000a';
export const CLAIMED_AT = new Date('2026-12-06T14:00:00.000Z');

export function claimRow(over: Partial<ClaimRow> = {}): ClaimRow {
  return {
    subscriber_payment_claim_id: CLAIM_ID,
    order_code: ORDER,
    subscriber_account_id: ACCOUNT_ID,
    service_inquiry_id: null,
    plan_code: 'analista',
    billing_period: 'MONTHLY',
    list_price_bob: '150.00',
    operation_number: '1234 5678',
    operation_key: '12345678',
    paid_at: null,
    status: 'OPEN',
    rejection_reason: null,
    claimed_at: CLAIMED_AT,
    resolved_at: null,
    resolved_by: null,
    subscriber_payment_id: null,
    duplicate_of_payment_id: null,
    duplicate_of_claim_id: null,
    operator_note: null,
    claimed_at_key: '2026-12-06T14:00:00.000000Z',
    account_email: 'ana@example.org',
    account_full_name: 'Ana Quispe',
    account_plan_code: 'analista',
    account_billing_period: 'MONTHLY',
    account_status: 'PENDING',
    account_paid_until: null,
    held_by_payment_id: null,
    same_operation_claims: 0,
    ...over,
  };
}

interface FilingState {
  /** An OPEN claim the order already has. */
  readonly open?: {
    id: string;
    key: string;
    claimed_at: Date;
    account_id: string | null;
    inquiry_id: string | null;
  };
  /** Another claim wins the insert race: the insert answers nothing, then the open claim appears. */
  readonly loseTheRace?: boolean;
  readonly counts?: {
    filed_for_order: number;
    open_for_account: number;
    open_for_inquiry: number;
    open_for_origin: number;
    open_without_account: number;
  };
  readonly evidence?: { payment_id: string | null; claim_id: string | null };
  readonly missingAccount?: boolean;
  readonly missingInquiry?: boolean;
  /** The inquiry the filing account was opened from (its own row), when it has one. */
  readonly accountInquiry?: string;
}

/** Answers the statements `PaymentClaimRepository.create` issues, one by one. */
export function filingWriter(state: FilingState = {}) {
  let inserted = false;
  const stored = claimRow();
  return fakeWriter((sql) => {
    if (sql.includes('FROM operations.subscriber_account') && sql.startsWith('SELECT 1')) {
      return state.missingAccount ? [] : [{ found: 1 }];
    }
    if (sql.startsWith('SELECT service_inquiry_id::text AS inquiry_id')) {
      return state.accountInquiry ? [{ inquiry_id: state.accountInquiry }] : [];
    }
    if (sql.includes('FROM operations.service_inquiry')) {
      return state.missingInquiry ? [] : [{ found: 1 }];
    }
    if (sql.includes("WHERE order_code = :orderCode AND status = 'OPEN'")) {
      if (state.open) return [state.open];
      if (state.loseTheRace && inserted) {
        return [
          {
            id: CLAIM_ID,
            key: 'other00001',
            claimed_at: CLAIMED_AT,
            account_id: ACCOUNT_ID,
            inquiry_id: null,
          },
        ];
      }
      return [];
    }
    if (sql.includes('open_without_account')) {
      return [
        state.counts ?? {
          filed_for_order: 0,
          open_for_account: 0,
          open_for_inquiry: 0,
          open_for_origin: 0,
          open_without_account: 0,
        },
      ];
    }
    if (sql.includes('AS payment_id')) {
      return [state.evidence ?? { payment_id: null, claim_id: null }];
    }
    if (sql.startsWith('INSERT INTO operations.subscriber_payment_claim')) {
      inserted = true;
      return state.loseTheRace ? [] : [{ id: CLAIM_ID }];
    }
    if (sql.includes('FROM operations.subscriber_payment_claim c')) return [stored];
    return [];
  });
}

interface Setup {
  readonly claim?: ClaimRow | null;
  readonly account?: AccountRow | null;
  readonly ledger?: 'records' | Error;
}

/** The service over a writer that answers like the database, and a ledger that records or refuses. */
export function service({ claim = claimRow(), account = ACCOUNT, ledger = 'records' }: Setup = {}) {
  const { writer, calls } = fakeWriter((sql) => {
    if (sql.includes('FOR UPDATE OF c')) return claim ? [claim] : [];
    if (sql.includes('FROM operations.subscriber_account') && sql.includes('FOR UPDATE')) {
      return account ? [account] : [];
    }
    if (sql.startsWith('UPDATE operations.subscriber_payment_claim')) {
      return [{ id: CLAIM_ID }];
    }
    if (sql.includes('FROM operations.subscriber_payment_claim c')) {
      return [claimRow({ status: 'VERIFIED' })];
    }
    return [];
  });
  const recordPayment = jest.fn(
    (accountId: string, payment: Payment, by: string, now: Date, transaction: unknown) => {
      calls.push({
        sql: 'LEDGER recordPayment',
        replacements: { accountId, payment, by, now, transaction },
      });
      if (ledger instanceof Error) return Promise.reject(ledger);
      return Promise.resolve({
        payment: paymentRow({ subscriber_payment_id: PAYMENT_ID }),
        account: { ...ACCOUNT, status: 'ACTIVE' as const },
        accountNotReactivated: false,
      });
    },
  );
  const resolution = new PaymentClaimResolutionService(
    writer,
    { recordPayment } as unknown as SubscriberPaymentRepository,
    new PaymentClaimReadRepository(writer),
  );
  return { resolution, calls, recordPayment };
}

/** A claim as the site files it, parsed by the schema exactly as the route does; anchored to `ACCOUNT_ID`. */
export const filingInput = (over: Record<string, unknown> = {}) =>
  claimCreationSchema.parse({
    orderCode: ORDER,
    planCode: 'analista',
    billingPeriod: 'MONTHLY',
    operationNumber: '1234 5678',
    subscriberAccountId: ACCOUNT_ID,
    ...over,
  });

export function repositoryOver(writer: ReturnType<typeof filingWriter>['writer']) {
  return new PaymentClaimRepository(writer, new PaymentClaimReadRepository(writer));
}
