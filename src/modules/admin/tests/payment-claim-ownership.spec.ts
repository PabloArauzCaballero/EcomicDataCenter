import { alreadyOpenError, type OpenClaim } from '../payment-claim-conflict';
import { accountInheritsInquirySql } from '../payment-claim-ownership';
import { ACCOUNT_ID, CLAIMED_AT, CLAIM_ID, filingInput } from './payment-claim-fixtures';

/**
 * The ownership matrix of `payment-claim-ownership.ts`, conflict side: who gets
 * the details of the claim an order already has open, and who the bare 409.
 * (The read side is the same model in SQL: the integration spec runs the whole
 * matrix against Postgres.)
 */
const INQUIRY = '71000000-0000-4000-8000-0000000000aa';
const OTHER_INQUIRY = '71000000-0000-4000-8000-0000000000bb';
const OTHER_ACCOUNT = '71000000-0000-4000-8000-000000000002';
const BARE = { reason: 'CLAIM_ALREADY_OPEN' };

const open = (accountId: string | null, inquiryId: string | null): OpenClaim => ({
  id: CLAIM_ID,
  key: '12345678',
  claimedAt: CLAIMED_AT,
  accountId,
  inquiryId,
});

const detailsFor = (
  claim: OpenClaim,
  filing: Record<string, unknown>,
  inherits = false,
): Record<string, unknown> | undefined =>
  alreadyOpenError(claim, '12345678', filingInput(filing), inherits).details;

const withDetails = { claimId: CLAIM_ID, sameOperationNumber: true };
const byInquiry = { subscriberAccountId: null, origin: '203.0.113.0/24' };

describe('who is told about the open claim of an order', () => {
  describe('a claim WITH an account', () => {
    const claim = open(ACCOUNT_ID, null);

    it('is the account’s alone', () => {
      expect(detailsFor(claim, { subscriberAccountId: ACCOUNT_ID })).toMatchObject(withDetails);
      expect(detailsFor(claim, { subscriberAccountId: OTHER_ACCOUNT })).toEqual(BARE);
    });

    it('is not shown by an inquiry, nor by an account that inherits one', () => {
      expect(detailsFor(claim, { ...byInquiry, serviceInquiryId: INQUIRY })).toEqual(BARE);
      expect(
        detailsFor(claim, { subscriberAccountId: OTHER_ACCOUNT, serviceInquiryId: INQUIRY }, true),
      ).toEqual(BARE);
    });
  });

  describe('a claim WITHOUT an account, anchored to an inquiry', () => {
    const claim = open(null, INQUIRY);

    it('is shown to a filing that carries the same inquiry and no account', () => {
      expect(detailsFor(claim, { ...byInquiry, serviceInquiryId: INQUIRY })).toMatchObject(
        withDetails,
      );
    });

    it('is not shown to another inquiry', () => {
      expect(detailsFor(claim, { ...byInquiry, serviceInquiryId: OTHER_INQUIRY })).toEqual(BARE);
    });

    it('is shown to the account that inherits the inquiry, if the filing carries it', () => {
      const filing = { subscriberAccountId: ACCOUNT_ID, serviceInquiryId: INQUIRY };
      expect(detailsFor(claim, filing, true)).toMatchObject(withDetails);
    });

    it('is not shown to an account that does not inherit it (shared inquiry or other e-mail)', () => {
      const filing = { subscriberAccountId: ACCOUNT_ID, serviceInquiryId: INQUIRY };
      expect(detailsFor(claim, filing, false)).toEqual(BARE);
    });

    it('is not shown to an account whose filing does not carry the claim’s inquiry', () => {
      expect(detailsFor(claim, { subscriberAccountId: ACCOUNT_ID }, true)).toEqual(BARE);
      expect(
        detailsFor(
          claim,
          { subscriberAccountId: ACCOUNT_ID, serviceInquiryId: OTHER_INQUIRY },
          true,
        ),
      ).toEqual(BARE);
    });
  });

  it('gives the same bare answer for a claim that holds nothing the caller could prove', () => {
    expect(alreadyOpenError(null, '12345678', filingInput()).details).toEqual(BARE);
    expect(detailsFor(open(null, null), { ...byInquiry, serviceInquiryId: INQUIRY })).toEqual(BARE);
  });
});

describe('the SQL of the inheritance rule', () => {
  const sql = accountInheritsInquirySql('c.service_inquiry_id');

  it('needs the account’s own inquiry, the inquiry’s e-mail and no other account on that inquiry', () => {
    expect(sql).toContain('a.subscriber_account_id = CAST(:account AS uuid)');
    expect(sql).toContain('a.service_inquiry_id = c.service_inquiry_id');
    expect(sql).toContain('lower(a.email) = lower(i.email)');
    expect(sql).toContain('other.subscriber_account_id <> a.subscriber_account_id');
  });
});
