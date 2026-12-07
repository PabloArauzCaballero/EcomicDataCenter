import { TooManyRequestsError } from '../../../common/errors/application.error';
import { CLAIM_LIMITS } from '../payment-claim-rules';
import { failure, on } from './subscription-payment-fixtures';
import {
  ACCOUNT_ID,
  CLAIMED_AT,
  CLAIM_ID,
  filingInput as input,
  filingWriter,
  repositoryOver,
} from './payment-claim-fixtures';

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
      open: {
        id: CLAIM_ID,
        key: '12345678',
        claimed_at: CLAIMED_AT,
        account_id: ACCOUNT_ID,
        inquiry_id: null,
      },
      counts: counts({ filed_for_order: 99, open_for_account: 99 }),
    });
    await expect(repositoryOver(writer).create(input())).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});
