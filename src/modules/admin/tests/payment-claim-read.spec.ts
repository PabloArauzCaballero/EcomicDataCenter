import { PaymentClaimReadRepository } from '../payment-claim-read.repository';
import { ACCOUNT_ID, ORDER, claimRow } from './payment-claim-fixtures';
import { fakeWriter } from './subscription-fixtures';

/**
 * The site reads only its own claim. The ownership rule is in the SQL
 * (`IS NOT DISTINCT FROM`), so the double checks what is asked of the database:
 * the account named by the caller, or NULL, and no other way to widen it.
 */
function readerOver(rows: unknown[]) {
  const { writer, calls } = fakeWriter(() => rows);
  return { reads: new PaymentClaimReadRepository(writer), calls };
}

describe('the site’s read of a claim', () => {
  const INQUIRY = '71000000-0000-4000-8000-0000000000aa';

  it('asks for the claims of the named account when it names one', async () => {
    const { reads, calls } = readerOver([claimRow()]);
    const row = await reads.latestForOrder(ORDER, { subscriberAccountId: ACCOUNT_ID });
    expect(row?.order_code).toBe(ORDER);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.replacements).toEqual({
      orderCode: ORDER,
      account: ACCOUNT_ID,
      inquiry: null,
    });
    expect(calls[0]?.sql).toContain('c.subscriber_account_id = CAST(:account AS uuid)');
  });

  it('also reads the OPEN claim without an account of the inquiry the account inherits, and only then', async () => {
    const { reads, calls } = readerOver([claimRow({ subscriber_account_id: null })]);
    await reads.latestForOrder(ORDER, { subscriberAccountId: ACCOUNT_ID });
    const sql = calls[0]?.sql ?? '';
    // Rule 3 of the ownership model, all three parts, read from the account's and inquiry's rows.
    expect(sql).toMatch(/c\.subscriber_account_id IS NULL\s+AND c\.status = 'OPEN'\s+AND EXISTS/u);
    expect(sql).toContain('a.subscriber_account_id = CAST(:account AS uuid)');
    expect(sql).toContain('a.service_inquiry_id = c.service_inquiry_id');
    expect(sql).toContain('lower(a.email) = lower(i.email)');
    expect(sql).toMatch(
      /NOT EXISTS \(\s+SELECT 1 FROM operations\.subscriber_account other\s+WHERE other\.service_inquiry_id = a\.service_inquiry_id\s+AND other\.subscriber_account_id <> a\.subscriber_account_id/u,
    );
    // Bound to the account the caller names and nothing else.
    expect(calls[0]?.replacements).toEqual({
      orderCode: ORDER,
      account: ACCOUNT_ID,
      inquiry: null,
    });
  });

  it('asks only for claims without an account of the named inquiry when it names no account', async () => {
    const { reads, calls } = readerOver([claimRow({ subscriber_account_id: null })]);
    await reads.latestForOrder(ORDER, { serviceInquiryId: INQUIRY });
    expect(calls[0]?.replacements).toEqual({ orderCode: ORDER, account: null, inquiry: INQUIRY });
    expect(calls[0]?.sql).toContain('c.subscriber_account_id IS NULL');
    expect(calls[0]?.sql).toContain('c.service_inquiry_id = CAST(:inquiry AS uuid)');
  });

  it('uses the account alone when it is given with an inquiry: the inquiry never widens it', async () => {
    const { reads, calls } = readerOver([]);
    await reads.latestForOrder(ORDER, {
      subscriberAccountId: ACCOUNT_ID,
      serviceInquiryId: INQUIRY,
    });
    expect(calls[0]?.replacements).toEqual({
      orderCode: ORDER,
      account: ACCOUNT_ID,
      inquiry: null,
    });
  });

  it('answers null without asking the database when the caller proves nothing', async () => {
    const { reads, calls } = readerOver([claimRow()]);
    expect(await reads.latestForOrder(ORDER)).toBeNull();
    expect(await reads.latestForOrder(ORDER, {})).toBeNull();
    expect(
      await reads.latestForOrder(ORDER, {
        subscriberAccountId: undefined,
        serviceInquiryId: undefined,
      }),
    ).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('answers null when there is nothing, whatever the reason', async () => {
    const { reads } = readerOver([]);
    expect(await reads.latestForOrder(ORDER, { subscriberAccountId: ACCOUNT_ID })).toBeNull();
    expect(await reads.latestForOrder(ORDER, { serviceInquiryId: INQUIRY })).toBeNull();
  });
});
