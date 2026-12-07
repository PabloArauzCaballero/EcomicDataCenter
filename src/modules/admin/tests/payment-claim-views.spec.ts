import { NotFoundError } from '../../../common/errors/application.error';
import type { Actor } from '../../../common/auth/actor';
import { AdminPaymentClaimsController } from '../admin-payment-claims.controller';
import type { PaymentClaimReadRepository } from '../payment-claim-read.repository';
import type { PaymentClaimResolutionService } from '../payment-claim-resolution.service';
import { toAdminClaim, toSiteClaim, type ClaimRow } from '../payment-claim-row';
import type { PaymentClaimRepository } from '../payment-claim.repository';
import { SitePaymentClaimsController } from '../site-payment-claims.controller';
import { ACCOUNT, identity } from './subscription-fixtures';
import { failure, paymentRow } from './subscription-payment-fixtures';
import { ACCOUNT_ID, CLAIM_ID, PAYMENT_ID, claimRow } from './payment-claim-fixtures';

describe('what the site reads of its own claim', () => {
  const site = toSiteClaim(claimRow({ rejection_reason: null }));

  it('has the state and what was asked, and the operation number only by its tail', () => {
    expect(site).toEqual({
      claimId: CLAIM_ID,
      orderCode: 'DB-7K2M-9QXA',
      status: 'OPEN',
      planCode: 'analista',
      billingPeriod: 'MONTHLY',
      listPriceBob: '150.00',
      operationNumberTail: '5678',
      paidAt: null,
      claimedAt: '2026-12-06T14:00:00.000Z',
      resolvedAt: null,
      rejectionReason: null,
    });
  });

  it('carries no e-mail, no account, no full number and nothing about duplicates', () => {
    const text = JSON.stringify(toSiteClaim(claimRow({ held_by_payment_id: PAYMENT_ID })));
    expect(text).not.toContain('ana@example.org');
    expect(text).not.toContain('12345678');
    expect(text).not.toContain(ACCOUNT_ID);
    expect(text).not.toContain(PAYMENT_ID);
    expect(text).not.toMatch(/duplicate|account/iu);
  });

  it('shows the reason a claim was rejected', () => {
    const rejected = toSiteClaim(
      claimRow({
        status: 'REJECTED',
        rejection_reason: 'el pago no llegó',
        resolved_at: new Date('2026-12-06T16:00:00.000Z'),
      }),
    );
    expect(rejected).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'el pago no llegó',
      resolvedAt: '2026-12-06T16:00:00.000Z',
    });
  });
});

describe('what the operator reads of a claim', () => {
  it('shows the account, the number, and whether the account has the claim’s plan', () => {
    const view = toAdminClaim(claimRow());
    expect(view).toMatchObject({
      claimId: CLAIM_ID,
      operationNumber: '1234 5678',
      operationKey: '12345678',
      subscriberAccountId: ACCOUNT_ID,
      duplicate: { isDuplicate: false, sameOperationClaims: 0 },
      account: {
        email: 'ana@example.org',
        fullName: 'Ana Quispe',
        planCode: 'analista',
        listPriceBob: '150.00',
        planMatchesClaim: true,
      },
    });
    expect(toAdminClaim(claimRow({ plan_code: 'profesional' })).account?.planMatchesClaim).toBe(
      false,
    );
  });

  it('has no account for a claim that names none', () => {
    const view = toAdminClaim(
      claimRow({ subscriber_account_id: null, account_email: null, account_plan_code: null }),
    );
    expect(view.account).toBeNull();
  });

  const flagged: Array<[string, Partial<ClaimRow>]> = [
    ['a payment held it when the claim was filed', { duplicate_of_payment_id: PAYMENT_ID }],
    ['another claim held it when the claim was filed', { duplicate_of_claim_id: CLAIM_ID }],
    ['a payment holds it now', { held_by_payment_id: PAYMENT_ID }],
    ['another open or verified claim has it', { same_operation_claims: 1 }],
  ];

  it.each(flagged)('flags a duplicate when %s', (_name, over) => {
    expect(toAdminClaim(claimRow(over)).duplicate.isDuplicate).toBe(true);
  });
});

const operator: Actor = { subject: 'operator-1', roles: ['SUBSCRIPTION_ADMIN'] };

describe('the site claim routes', () => {
  it('files a claim and answers the site’s view of it', async () => {
    const create = jest.fn().mockResolvedValue(claimRow());
    const controller = new SitePaymentClaimsController(
      identity,
      { create } as unknown as PaymentClaimRepository,
      {} as PaymentClaimReadRepository,
    );
    const body = {
      orderCode: 'DB-7K2M-9QXA',
      planCode: 'analista',
      billingPeriod: 'MONTHLY',
      operationNumber: '1234 5678',
      paidAt: null,
      amountBob: null,
      subscriberAccountId: ACCOUNT_ID,
      serviceInquiryId: null,
      origin: null,
    } as const;
    const answer = await controller.file(body, 'req-1');
    expect(create).toHaveBeenCalledWith(body);
    expect(answer.data).toEqual({ claim: toSiteClaim(claimRow()) });
  });

  it('answers the state of an order, or null when nobody claimed it', async () => {
    const latestForOrder = jest.fn().mockResolvedValueOnce(claimRow()).mockResolvedValueOnce(null);
    const controller = new SitePaymentClaimsController(
      identity,
      {} as PaymentClaimRepository,
      { latestForOrder } as unknown as PaymentClaimReadRepository,
    );
    const query = { orderCode: 'DB-7K2M-9QXA', subscriberAccountId: ACCOUNT_ID };
    expect((await controller.status(query, 'r')).data).toEqual({
      claim: toSiteClaim(claimRow()),
    });
    expect(latestForOrder).toHaveBeenCalledWith('DB-7K2M-9QXA', {
      subscriberAccountId: ACCOUNT_ID,
      serviceInquiryId: undefined,
    });
    expect((await controller.status({ orderCode: 'DB-7K2M-9QXA' }, 'r')).data).toEqual({
      claim: null,
    });
  });
});

describe('the admin claim routes', () => {
  function controllerOver(
    reads: Partial<PaymentClaimReadRepository>,
    resolution: Partial<PaymentClaimResolutionService> = {},
  ) {
    return new AdminPaymentClaimsController(
      identity,
      reads as PaymentClaimReadRepository,
      resolution as PaymentClaimResolutionService,
    );
  }

  it('lists the queue with the counts, and a cursor only when there is another page', async () => {
    const rows = [
      claimRow({ subscriber_payment_claim_id: 'c1a1b2c3-0000-4000-8000-0000000000c1' }),
      claimRow({ subscriber_payment_claim_id: 'c1a1b2c3-0000-4000-8000-0000000000c2' }),
    ];
    const list = jest.fn().mockResolvedValue({
      rows,
      total: 7,
      newSince: 2,
      counts: { OPEN: 7, VERIFIED: 3, REJECTED: 1 },
    });
    const controller = controllerOver({ list });
    const full = await controller.list({ pageSize: 1 }, 'r');
    const data = full.data as {
      items: unknown[];
      total: number;
      newSince: number | null;
      counts: unknown;
      nextCursor: string;
    };
    expect(data.items).toHaveLength(1);
    expect(data.total).toBe(7);
    expect(data.newSince).toBe(2);
    expect(data.counts).toEqual({ OPEN: 7, VERIFIED: 3, REJECTED: 1 });
    expect(data.nextCursor).toEqual(expect.any(String));

    const last = await controller.list({ pageSize: 5 }, 'r');
    expect((last.data as { nextCursor: string | null }).nextCursor).toBeNull();
  });

  it('reads one claim, and answers 404 for one that does not exist', async () => {
    const findById = jest.fn().mockResolvedValueOnce(claimRow()).mockResolvedValueOnce(null);
    const controller = controllerOver({ findById });
    expect((await controller.get({ claimId: CLAIM_ID }, 'r')).data).toEqual({
      claim: toAdminClaim(claimRow()),
    });
    expect(await failure(controller.get({ claimId: CLAIM_ID }, 'r'))).toBeInstanceOf(NotFoundError);
  });

  it('verifies as the operator and answers the claim, the payment, the account and the notice', async () => {
    const verified = claimRow({ status: 'VERIFIED', subscriber_payment_id: PAYMENT_ID });
    const verify = jest.fn().mockResolvedValue({
      claim: verified,
      recorded: {
        payment: paymentRow({ subscriber_payment_id: PAYMENT_ID }),
        account: { ...ACCOUNT, status: 'SUSPENDED' },
        accountNotReactivated: true,
      },
    });
    const controller = controllerOver({}, { verify });
    const body = { method: 'YAPE', confirmAmountMismatch: false } as const;
    const answer = await controller.verify({ claimId: CLAIM_ID }, body, operator, 'r');
    expect(verify).toHaveBeenCalledWith(CLAIM_ID, body, 'operator-1');
    const data = answer.data as {
      claim: { status: string; subscriberPaymentId: string };
      payment: { subscriberPaymentId: string };
      account: { email: string };
      notice: { code: string };
    };
    expect(data.claim).toMatchObject({ status: 'VERIFIED', subscriberPaymentId: PAYMENT_ID });
    expect(data.payment.subscriberPaymentId).toBe(PAYMENT_ID);
    expect(data.account.email).toBe('ana@example.org');
    expect(data.notice.code).toBe('ACCOUNT_NOT_REACTIVATED');
  });

  it('rejects as the operator and answers the claim with its reason', async () => {
    const reject = jest
      .fn()
      .mockResolvedValue(claimRow({ status: 'REJECTED', rejection_reason: 'el pago no llegó' }));
    const controller = controllerOver({}, { reject });
    const answer = await controller.reject(
      { claimId: CLAIM_ID },
      { reason: 'el pago no llegó' },
      operator,
      'r',
    );
    expect(reject).toHaveBeenCalledWith(CLAIM_ID, { reason: 'el pago no llegó' }, 'operator-1');
    expect(answer.data).toMatchObject({
      claim: { status: 'REJECTED', rejectionReason: 'el pago no llegó' },
    });
  });
});
