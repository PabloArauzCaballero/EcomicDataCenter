import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../../common/errors/application.error';
import { failure, on } from './subscription-payment-fixtures';
import {
  ACCOUNT_ID,
  CLAIMED_AT,
  CLAIM_ID,
  ORDER,
  PAYMENT_ID,
  filingInput as input,
  filingWriter,
  repositoryOver,
} from './payment-claim-fixtures';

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
        open: {
          id: CLAIM_ID,
          key: '12345678',
          claimed_at: CLAIMED_AT,
          account_id: ACCOUNT_ID,
          inquiry_id: null,
        },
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
        open: {
          id: CLAIM_ID,
          key: '99999999',
          claimed_at: CLAIMED_AT,
          account_id: ACCOUNT_ID,
          inquiry_id: null,
        },
      });
      await expect(repositoryOver(other.writer).create(input())).rejects.toMatchObject({
        details: { sameOperationNumber: false },
      });
    });

    it('tells nothing about the open claim of another customer: a bare 409', async () => {
      const { writer } = filingWriter({
        open: {
          id: CLAIM_ID,
          key: '12345678',
          claimed_at: CLAIMED_AT,
          account_id: null,
          inquiry_id: null,
        },
      });
      const error = await failure(repositoryOver(writer).create(input()));
      expect(error).toMatchObject({ statusCode: 409, details: { reason: 'CLAIM_ALREADY_OPEN' } });
      expect((error as { details: object }).details).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
      const other = filingWriter({
        open: {
          id: CLAIM_ID,
          key: '12345678',
          claimed_at: CLAIMED_AT,
          account_id: '71000000-0000-4000-8000-0000000000bb',
          inquiry_id: null,
        },
      });
      const second = await failure(repositoryOver(other.writer).create(input()));
      expect((second as { details: object }).details).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
    });

    it('gives the details only to the proven owner: the same account, or the same inquiry without one', async () => {
      const INQUIRY = '71000000-0000-4000-8000-0000000000aa';
      const open = (accountId: string | null, inquiryId: string | null) =>
        filingWriter({
          open: {
            id: CLAIM_ID,
            key: '12345678',
            claimed_at: CLAIMED_AT,
            account_id: accountId,
            inquiry_id: inquiryId,
          },
        });
      const without = { subscriberAccountId: null, origin: '203.0.113.0/24' };
      const bare = { reason: 'CLAIM_ALREADY_OPEN' };
      const detailsOf = async (
        writer: ReturnType<typeof open>['writer'],
        claim: Record<string, unknown>,
      ) =>
        ((await failure(repositoryOver(writer).create(input(claim)))) as { details: object })
          .details;

      // Owner by account: full details.
      expect(await detailsOf(open(ACCOUNT_ID, null).writer, {})).toMatchObject({
        claimId: CLAIM_ID,
        sameOperationNumber: true,
      });
      // Owner by inquiry, both without an account: full details.
      expect(
        await detailsOf(open(null, INQUIRY).writer, { ...without, serviceInquiryId: INQUIRY }),
      ).toMatchObject({ claimId: CLAIM_ID });
      // Another inquiry, no inquiry, or an open claim without proof of its own: the bare 409.
      const OTHER = '71000000-0000-4000-8000-0000000000bb';
      expect(
        await detailsOf(open(null, INQUIRY).writer, { ...without, serviceInquiryId: OTHER }),
      ).toEqual(bare);
      expect(
        await detailsOf(open(null, null).writer, { ...without, serviceInquiryId: INQUIRY }),
      ).toEqual(bare);
      // A caller with an account over a claim without one, and the reverse.
      expect(await detailsOf(open(null, INQUIRY).writer, {})).toEqual(bare);
      expect(
        await detailsOf(open(ACCOUNT_ID, null).writer, { ...without, serviceInquiryId: INQUIRY }),
      ).toEqual(bare);
    });

    it('gives the details to an account that inherits the inquiry of a claim without an account, if the filing carries that inquiry', async () => {
      const INQUIRY = '71000000-0000-4000-8000-0000000000aa';
      const OTHER = '71000000-0000-4000-8000-0000000000bb';
      const open = (accountInherits: boolean) =>
        filingWriter({
          open: {
            id: CLAIM_ID,
            key: '12345678',
            claimed_at: CLAIMED_AT,
            account_id: null,
            inquiry_id: INQUIRY,
          },
          accountInherits,
        });
      const detailsOf = async (
        writer: ReturnType<typeof open>['writer'],
        claim: Record<string, unknown>,
      ) =>
        ((await failure(repositoryOver(writer).create(input(claim)))) as { details: object })
          .details;
      const bare = { reason: 'CLAIM_ALREADY_OPEN' };

      // Account that inherits AND a filing that carries the claim's inquiry: the details.
      const owner = open(true);
      expect(await detailsOf(owner.writer, { serviceInquiryId: INQUIRY })).toMatchObject({
        claimId: CLAIM_ID,
        sameOperationNumber: true,
      });
      // The rule is read from the database, once, with the inquiry of the open claim.
      const lookups = owner.calls.filter((call) => call.sql.startsWith('SELECT EXISTS'));
      expect(lookups).toHaveLength(1);
      expect(lookups[0]?.replacements).toEqual({ account: ACCOUNT_ID, inquiry: INQUIRY });
      // The account does not inherit (shared inquiry, other e-mail, other inquiry): bare.
      expect(await detailsOf(open(false).writer, { serviceInquiryId: INQUIRY })).toEqual(bare);
      // A filing that names the account but not the claim's inquiry proves nothing: bare, and
      // the database is not even asked.
      for (const serviceInquiryId of [undefined, OTHER]) {
        const notProven = open(true);
        expect(await detailsOf(notProven.writer, { serviceInquiryId })).toEqual(bare);
        expect(notProven.calls.filter((call) => call.sql.startsWith('SELECT EXISTS'))).toHaveLength(
          0,
        );
      }
    });

    it('does not read the account row when the open claim already has an account', async () => {
      const { writer, calls } = filingWriter({
        open: {
          id: CLAIM_ID,
          key: '12345678',
          claimed_at: CLAIMED_AT,
          account_id: ACCOUNT_ID,
          inquiry_id: null,
        },
      });
      await failure(repositoryOver(writer).create(input()));
      expect(calls.filter((call) => call.sql.startsWith('SELECT EXISTS'))).toHaveLength(0);
    });

    it('answers the loser of a race as the winner’s duplicate', async () => {
      const { writer } = filingWriter({ loseTheRace: true });
      await expect(repositoryOver(writer).create(input())).rejects.toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_ALREADY_OPEN', claimId: CLAIM_ID, sameOperationNumber: false },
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
