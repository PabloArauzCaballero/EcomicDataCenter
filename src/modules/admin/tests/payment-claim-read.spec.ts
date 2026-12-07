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
  it('asks for the claims of the named account and of no other when it names one', async () => {
    const { reads, calls } = readerOver([claimRow()]);
    const row = await reads.latestForOrder(ORDER, ACCOUNT_ID);
    expect(row?.order_code).toBe(ORDER);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.replacements).toEqual({ orderCode: ORDER, subscriberAccountId: ACCOUNT_ID });
    expect(calls[0]?.sql).toContain(
      'c.subscriber_account_id IS NOT DISTINCT FROM CAST(:subscriberAccountId AS uuid)',
    );
  });

  it('asks only for claims with no account when it names none: never «any account»', async () => {
    const { reads, calls } = readerOver([]);
    expect(await reads.latestForOrder(ORDER)).toBeNull();
    expect(calls[0]?.replacements).toEqual({ orderCode: ORDER, subscriberAccountId: null });
    expect(calls[0]?.sql).not.toMatch(/CAST\(:subscriberAccountId AS uuid\) IS NULL/u);
    expect(calls[0]?.sql).toContain('IS NOT DISTINCT FROM');
  });

  it('answers null when there is nothing, whatever the reason', async () => {
    const { reads } = readerOver([]);
    expect(await reads.latestForOrder(ORDER, ACCOUNT_ID)).toBeNull();
    expect(await reads.latestForOrder(ORDER)).toBeNull();
  });
});
