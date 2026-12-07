import {
  claimCreationSchema,
  claimListQuerySchema,
  claimRejectionSchema,
  claimStatusQuerySchema,
  claimVerificationSchema,
} from '../payment-claim.schemas';

const valid = {
  orderCode: 'db-7k2m-9qxa',
  planCode: 'analista',
  billingPeriod: 'MONTHLY',
  operationNumber: ' 1234 5678 ',
  serviceInquiryId: '71000000-0000-4000-8000-0000000000aa',
  origin: '203.0.113.0/24',
};

describe('claim creation', () => {
  it('normalises the order code, trims the number and nulls what was left out', () => {
    expect(claimCreationSchema.parse(valid)).toEqual({
      orderCode: 'DB-7K2M-9QXA',
      planCode: 'analista',
      billingPeriod: 'MONTHLY',
      operationNumber: '1234 5678',
      paidAt: null,
      amountBob: null,
      subscriberAccountId: null,
      serviceInquiryId: '71000000-0000-4000-8000-0000000000aa',
      origin: '203.0.113.0/24',
    });
  });

  it('takes the optional fields, and null for each of them', () => {
    const when = new Date(Date.now() - 3_600_000).toISOString();
    const parsed = claimCreationSchema.parse({
      ...valid,
      paidAt: when,
      amountBob: 150,
      subscriberAccountId: '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f',
      serviceInquiryId: null,
      origin: ' 203.0.113.0/24 ',
    });
    expect(parsed.origin).toBe('203.0.113.0/24');
    expect(parsed.paidAt?.toISOString()).toBe(when);
    expect(parsed.amountBob).toBe(150);
    expect(parsed.serviceInquiryId).toBeNull();
    expect(
      claimCreationSchema.parse({ ...valid, paidAt: null, amountBob: null }).paidAt,
    ).toBeNull();
  });

  it('refuses a claim with neither an account nor an inquiry to anchor it', () => {
    const anonymous = Object.fromEntries(
      Object.entries(valid).filter(([name]) => name !== 'serviceInquiryId'),
    );
    expect(claimCreationSchema.safeParse(anonymous).success).toBe(false);
    expect(
      claimCreationSchema.safeParse({
        ...anonymous,
        serviceInquiryId: null,
        subscriberAccountId: null,
      }).success,
    ).toBe(false);
    expect(
      claimCreationSchema.safeParse({
        ...anonymous,
        subscriberAccountId: '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f',
      }).success,
    ).toBe(true);
  });

  it('needs an origin when there is no account, and only a canonical prefix', () => {
    const noOrigin = Object.fromEntries(
      Object.entries(valid).filter(([name]) => name !== 'origin'),
    );
    expect(claimCreationSchema.safeParse(noOrigin).success).toBe(false);
    expect(claimCreationSchema.safeParse({ ...noOrigin, origin: null }).success).toBe(false);
    expect(claimCreationSchema.safeParse({ ...noOrigin, origin: '  ' }).success).toBe(false);
    expect(claimCreationSchema.safeParse({ ...valid, origin: 'my-laptop' }).success).toBe(false);
    expect(claimCreationSchema.safeParse({ ...valid, origin: '203.0.113.9/24' }).success).toBe(
      false,
    );
    // With an account the origin is optional.
    expect(
      claimCreationSchema.safeParse({
        ...noOrigin,
        subscriberAccountId: '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f',
      }).success,
    ).toBe(true);
  });

  it.each([
    ['a plan outside the three', { planCode: 'gratis' }],
    ['a period outside the two', { billingPeriod: 'WEEKLY' }],
    ['an order code that is not one', { orderCode: 'DB-0000-0000' }],
    ['a number that repeats a character', { operationNumber: '000000' }],
    ['a number with markup', { operationNumber: '<img src=x>' }],
    ['a time in the future', { paidAt: new Date(Date.now() + 86_400_000).toISOString() }],
    ['a time without a zone', { paidAt: '2026-12-06T10:00:00' }],
    ['an amount with three decimals', { amountBob: 150.123 }],
    ['a negative amount', { amountBob: -5 }],
    ['an account that is not a uuid', { subscriberAccountId: 'ana' }],
    ['a field it does not know (a price, a method, a proof)', { listPriceBob: 1 }],
    ['a proof of payment', { proof: 'data:image/png;base64,AAAA' }],
  ])('refuses %s', (_name, change) => {
    expect(claimCreationSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });

  it('requires the four fields every claim needs', () => {
    for (const field of ['orderCode', 'planCode', 'billingPeriod', 'operationNumber']) {
      const rest = Object.fromEntries(Object.entries(valid).filter(([name]) => name !== field));
      expect(claimCreationSchema.safeParse(rest).success).toBe(false);
    }
  });
});

describe('claim queries', () => {
  it('normalises the order code of a status query and refuses extras', () => {
    expect(claimStatusQuerySchema.parse({ orderCode: 'db7k2m9qxa' }).orderCode).toBe(
      'DB-7K2M-9QXA',
    );
    expect(claimStatusQuerySchema.safeParse({ orderCode: 'x' }).success).toBe(false);
    expect(claimStatusQuerySchema.safeParse({ orderCode: 'DB-7K2M-9QXA', other: 1 }).success).toBe(
      false,
    );
  });

  it('lists with a page of 50 by default and caps it at 100', () => {
    expect(claimListQuerySchema.parse({}).pageSize).toBe(50);
    expect(claimListQuerySchema.parse({ status: 'OPEN', pageSize: '100' }).pageSize).toBe(100);
    expect(claimListQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(claimListQuerySchema.safeParse({ status: 'PAID' }).success).toBe(false);
    expect(claimListQuerySchema.parse({ since: '2026-12-06T10:00:00Z' }).since).toBe(
      '2026-12-06T10:00:00Z',
    );
    expect(claimListQuerySchema.safeParse({ since: 'ayer' }).success).toBe(false);
  });
});

describe('claim verification and rejection', () => {
  it('needs nothing to verify and defaults the method and the confirmation', () => {
    expect(claimVerificationSchema.parse({})).toEqual({
      method: 'YAPE',
      confirmAmountMismatch: false,
    });
  });

  it('takes the payment fields of the ledger and refuses a method other than Yape', () => {
    const parsed = claimVerificationSchema.parse({
      reference: 'QR-000123',
      amountBob: 150,
      coversUntil: '2027-01-06',
      reason: 'cobertura acordada',
      note: 'visto en la app',
      confirmAmountMismatch: true,
    });
    expect(parsed.reference).toBe('QR-000123');
    expect(claimVerificationSchema.safeParse({ method: 'TRANSFERENCIA' }).success).toBe(false);
    expect(claimVerificationSchema.safeParse({ reference: 'ab' }).success).toBe(false);
    // The same bar as the ledger: no look-alike letter, no entropy-free number, a digit.
    for (const reference of ['аb123456', '000000', 'efectivo']) {
      expect(claimVerificationSchema.safeParse({ reference }).success).toBe(false);
    }
    expect(claimVerificationSchema.safeParse({ reason: 'no' }).success).toBe(false);
    expect(claimVerificationSchema.safeParse({ activate: true }).success).toBe(false);
  });

  it('requires a reason of five characters to reject', () => {
    expect(claimRejectionSchema.parse({ reason: '  no llegó el pago  ' }).reason).toBe(
      'no llegó el pago',
    );
    expect(claimRejectionSchema.safeParse({}).success).toBe(false);
    expect(claimRejectionSchema.safeParse({ reason: 'no' }).success).toBe(false);
    expect(claimRejectionSchema.safeParse({ reason: 'x'.repeat(301) }).success).toBe(false);
  });
});
