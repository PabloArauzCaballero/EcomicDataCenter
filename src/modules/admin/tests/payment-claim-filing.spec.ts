import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
} from '../../../common/errors/application.error';
import { CLAIM_LIMITS } from '../payment-claim-rules';
import { PaymentClaimReadRepository } from '../payment-claim-read.repository';
import { PaymentClaimRepository } from '../payment-claim.repository';
import { claimCreationSchema } from '../payment-claim.schemas';
import { failure, on } from './subscription-payment-fixtures';
import {
  ACCOUNT_ID,
  CLAIMED_AT,
  CLAIM_ID,
  ORDER,
  PAYMENT_ID,
  filingWriter,
} from './payment-claim-fixtures';

const input = (over: Record<string, unknown> = {}) =>
  claimCreationSchema.parse({
    orderCode: ORDER,
    planCode: 'analista',
    billingPeriod: 'MONTHLY',
    operationNumber: '1234 5678',
    subscriberAccountId: ACCOUNT_ID,
    ...over,
  });

function repositoryOver(writer: ReturnType<typeof filingWriter>['writer']) {
  return new PaymentClaimRepository(writer, new PaymentClaimReadRepository(writer));
}

describe('filing a payment claim', () => {
  it('inserts an OPEN claim with the core list price and the key of the number, and nothing else', async () => {
    const { writer, calls } = filingWriter();
    const row = await repositoryOver(writer).create(input());
    expect(row.subscriber_payment_claim_id).toBe(CLAIM_ID);
    const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment_claim');
    expect(insert?.replacements).toMatchObject({
      orderCode: ORDER,
      subscriberAccountId: ACCOUNT_ID,
      planCode: 'analista',
      billingPeriod: 'MONTHLY',
      listPrice: '150.00',
      operationNumber: '1234 5678',
      operationKey: '12345678',
      paidAt: null,
      duplicatePayment: null,
      duplicateClaim: null,
    });
    expect(insert?.sql).toContain("ON CONFLICT (order_code) WHERE status = 'OPEN' DO NOTHING");
  });

  it('never touches an account, a payment or the ledger: the only write is the claim itself', async () => {
    const { writer, calls } = filingWriter();
    await repositoryOver(writer).create(input());
    const writes = calls.filter((call) => /^(INSERT|UPDATE|DELETE)/u.test(call.sql));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toMatch(/^INSERT INTO operations\.subscriber_payment_claim/u);
  });

  it('keeps its own list price when the site states the right amount, and refuses another before any query', async () => {
    const { writer, calls } = filingWriter();
    await repositoryOver(writer).create(input({ amountBob: 150 }));
    const wrong = filingWriter();
    const error = await failure(repositoryOver(wrong.writer).create(input({ amountBob: 100 })));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error).toMatchObject({
      statusCode: 422,
      details: { reason: 'CLAIM_AMOUNT_MISMATCH', listPriceBob: 150, amountBob: 100 },
    });
    expect(wrong.calls).toHaveLength(0);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('answers 404 for an account or an inquiry that does not exist, and files nothing', async () => {
    const noAccount = filingWriter({ missingAccount: true });
    const first = await failure(repositoryOver(noAccount.writer).create(input()));
    expect(first).toBeInstanceOf(NotFoundError);
    expect(on(noAccount.calls, 'INSERT INTO operations.subscriber_payment_claim')).toHaveLength(0);

    const noInquiry = filingWriter({ missingInquiry: true });
    const second = await failure(
      repositoryOver(noInquiry.writer).create(
        input({ serviceInquiryId: '71000000-0000-4000-8000-0000000000aa' }),
      ),
    );
    expect(second).toBeInstanceOf(NotFoundError);
  });

  it('files for an order whose account does not exist yet: no account check', async () => {
    const { writer, calls } = filingWriter();
    await repositoryOver(writer).create(
      input({
        subscriberAccountId: null,
        serviceInquiryId: '71000000-0000-4000-8000-0000000000aa',
        origin: '203.0.113.0/24',
      }),
    );
    expect(
      calls.filter(
        (call) => call.sql.startsWith('SELECT 1') && call.sql.includes('subscriber_account'),
      ),
    ).toHaveLength(0);
    const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment_claim');
    expect(insert?.replacements).toMatchObject({ subscriberAccountId: null });
  });

  describe('one open claim per order', () => {
    it('answers 409 CLAIM_ALREADY_OPEN, saying whether it is the same number, and inserts nothing', async () => {
      const { writer, calls } = filingWriter({
        open: { id: CLAIM_ID, key: '12345678', claimed_at: CLAIMED_AT },
      });
      const error = await failure(repositoryOver(writer).create(input()));
      expect(error).toBeInstanceOf(ConflictError);
      expect(error).toMatchObject({
        statusCode: 409,
        details: {
          reason: 'CLAIM_ALREADY_OPEN',
          claimId: CLAIM_ID,
          claimedAt: CLAIMED_AT.toISOString(),
          sameOperationNumber: true,
        },
      });
      expect(on(calls, 'INSERT INTO operations.subscriber_payment_claim')).toHaveLength(0);

      const other = filingWriter({
        open: { id: CLAIM_ID, key: '99999999', claimed_at: CLAIMED_AT },
      });
      await expect(repositoryOver(other.writer).create(input())).rejects.toMatchObject({
        details: { sameOperationNumber: false },
      });
    });

    it('answers the loser of a race as the winner’s duplicate', async () => {
      const { writer } = filingWriter({ loseTheRace: true });
      await expect(repositoryOver(writer).create(input())).rejects.toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_ALREADY_OPEN', claimId: CLAIM_ID, sameOperationNumber: false },
      });
    });
  });

  describe('the core’s limits', () => {
    interface Counts {
      filed_for_order: number;
      open_for_account: number;
      open_for_inquiry: number;
      open_for_origin: number;
      open_without_account: number;
    }
    const counts = (over: Partial<Counts>): Counts => ({
      filed_for_order: 0,
      open_for_account: 0,
      open_for_inquiry: 0,
      open_for_origin: 0,
      open_without_account: 0,
      ...over,
    });
    const INQUIRY = '71000000-0000-4000-8000-0000000000aa';
    const withAccount = { subscriberAccountId: ACCOUNT_ID };
    const withoutAccount = {
      subscriberAccountId: null,
      serviceInquiryId: INQUIRY,
      origin: '203.0.113.0/24',
    };
    const reached: Array<[string, Partial<Counts>, Record<string, unknown>]> = [
      ['ACCOUNT_OPEN_LIMIT', { open_for_account: CLAIM_LIMITS.openPerAccount }, withAccount],
      ['ORDER_DAILY_LIMIT', { filed_for_order: CLAIM_LIMITS.perOrderPerDay }, withAccount],
      ['ORDER_DAILY_LIMIT', { filed_for_order: CLAIM_LIMITS.perOrderPerDay }, withoutAccount],
      ['INQUIRY_OPEN_LIMIT', { open_for_inquiry: CLAIM_LIMITS.openPerInquiry }, withoutAccount],
      ['ORIGIN_OPEN_LIMIT', { open_for_origin: CLAIM_LIMITS.openPerOrigin }, withoutAccount],
      [
        'NO_ACCOUNT_BUCKET_FULL',
        { open_without_account: CLAIM_LIMITS.openWithoutAccount },
        withoutAccount,
      ],
    ];

    it.each(reached)('answers 429 %s and inserts nothing', async (limit, over, claim) => {
      const { writer, calls } = filingWriter({ counts: counts(over) });
      const error = await failure(repositoryOver(writer).create(input(claim)));
      expect(error).toBeInstanceOf(TooManyRequestsError);
      expect(error).toMatchObject({
        statusCode: 429,
        code: 'RATE_LIMITED',
        details: { reason: 'CLAIM_LIMIT_REACHED', limit },
      });
      expect(on(calls, 'INSERT INTO operations.subscriber_payment_claim')).toHaveLength(0);
    });

    it('lets a customer with an account claim while the bucket without one is flooded', async () => {
      const flooded = counts({
        open_without_account: CLAIM_LIMITS.openWithoutAccount * 5,
        open_for_origin: 999,
        open_for_inquiry: 999,
      });
      const { writer, calls } = filingWriter({ counts: flooded });
      await repositoryOver(writer).create(input(withAccount));
      expect(on(calls, 'INSERT INTO operations.subscriber_payment_claim')).toHaveLength(1);
      const blocked = filingWriter({ counts: flooded });
      await expect(
        repositoryOver(blocked.writer).create(input(withoutAccount)),
      ).rejects.toMatchObject({ statusCode: 429 });
    });

    it('asks the database for each bucket separately and keeps the origin it was given', async () => {
      const { writer, calls } = filingWriter();
      await repositoryOver(writer).create(input({ ...withoutAccount, origin: ' 203.0.113.0/24 ' }));
      const [lookup] = on(calls, 'AS open_without_account');
      expect(lookup?.replacements).toMatchObject({
        accountId: null,
        inquiryId: INQUIRY,
        origin: '203.0.113.0/24',
      });
      const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment_claim');
      expect(insert?.replacements).toMatchObject({ origin: '203.0.113.0/24' });
    });

    it('locks every bucket the claim counts against, in sorted order, before counting', async () => {
      const { writer, calls } = filingWriter();
      await repositoryOver(writer).create(input(withoutAccount));
      const locks = on(calls, 'pg_advisory_xact_lock');
      const keys = locks.map((call) => String(call.replacements.key));
      expect(keys).toEqual([
        'claim:inquiry:71000000-0000-4000-8000-0000000000aa',
        'claim:order:DB-7K2M-9QXA',
        'claim:origin:203.0.113.0/24',
        'claim:without-account',
      ]);
      const sqls = calls.map((call) => call.sql);
      const lastLock = sqls.map((sql) => sql.includes('pg_advisory_xact_lock')).lastIndexOf(true);
      const counting = sqls.findIndex((sql) => sql.includes('AS open_without_account'));
      expect(lastLock).toBeLessThan(counting);
    });

    it('locks the account bucket, and not the buckets without an account, for a claim with one', async () => {
      const { writer, calls } = filingWriter();
      await repositoryOver(writer).create(input(withAccount));
      const keys = on(calls, 'pg_advisory_xact_lock').map((call) => String(call.replacements.key));
      expect(keys).toEqual([`claim:account:${ACCOUNT_ID}`, 'claim:order:DB-7K2M-9QXA']);
    });

    it('answers the open claim of the order before any limit: a retry is a 409, not a 429', async () => {
      const { writer } = filingWriter({
        open: { id: CLAIM_ID, key: '12345678', claimed_at: CLAIMED_AT },
        counts: counts({ filed_for_order: 99, open_for_account: 99 }),
      });
      await expect(repositoryOver(writer).create(input())).rejects.toMatchObject({
        statusCode: 409,
      });
    });
  });

  describe('an operation number already used', () => {
    it('is filed anyway, marked with the payment that stands and the claim that holds it', async () => {
      const { writer, calls } = filingWriter({
        evidence: { payment_id: PAYMENT_ID, claim_id: CLAIM_ID },
      });
      await repositoryOver(writer).create(input());
      const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment_claim');
      expect(insert?.replacements).toMatchObject({
        duplicatePayment: PAYMENT_ID,
        duplicateClaim: CLAIM_ID,
      });
    });

    it('looks the key up in the ledger’s reference claims and in the OPEN and VERIFIED claims only', async () => {
      const { writer, calls } = filingWriter();
      await repositoryOver(writer).create(input());
      const [lookup] = on(calls, 'AS payment_id');
      expect(lookup?.sql).toContain('operations.subscriber_reference_claim');
      expect(lookup?.sql).toContain("status IN ('OPEN', 'VERIFIED')");
      expect(lookup?.replacements).toEqual({ key: '12345678' });
    });
  });
});
