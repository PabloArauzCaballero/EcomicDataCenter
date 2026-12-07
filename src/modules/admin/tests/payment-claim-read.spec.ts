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

  it('also reads the claim filed before the account, through the inquiry the account was opened from', async () => {
    const { reads, calls } = readerOver([claimRow({ subscriber_account_id: null })]);
    await reads.latestForOrder(ORDER, { subscriberAccountId: ACCOUNT_ID });
    // The link is the account's own row, bound to the account the caller names and nothing else.
    expect(calls[0]?.sql).toContain(
      'SELECT a.service_inquiry_id FROM operations.subscriber_account a',
    );
    expect(calls[0]?.sql).toContain('a.subscriber_account_id = CAST(:account AS uuid)');
    // Only while the claim waits: a resolved claim without an account never comes back by this branch.
    expect(calls[0]?.sql).toMatch(
      /c\.subscriber_account_id IS NULL\s+AND c\.status = 'OPEN'\s+AND c\.service_inquiry_id = \(\s+SELECT a\.service_inquiry_id/u,
    );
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
