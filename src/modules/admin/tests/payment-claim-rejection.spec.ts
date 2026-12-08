import { NotFoundError } from '../../../common/errors/application.error';
import { claimRejectionSchema } from '../payment-claim.schemas';
import { failure, on } from './subscription-payment-fixtures';
import { CLAIM_ID, claimRow, service } from './payment-claim-fixtures';

const writes = (calls: { sql: string }[]) =>
  calls.filter((call) => /^UPDATE|^INSERT/u.test(call.sql));

const rejection = (reason = 'el pago no llegó a mi Yape') => claimRejectionSchema.parse({ reason });

describe('rejecting a payment claim', () => {
  it('marks it REJECTED with the reason and the operator, and touches no payment or account', async () => {
    const { resolution, calls, recordPayment } = service();
    const claim = await resolution.reject(CLAIM_ID, rejection(), 'operator');
    expect(claim.subscriber_payment_claim_id).toBe(CLAIM_ID);
    const [update] = on(calls, 'UPDATE operations.subscriber_payment_claim');
    expect(update?.sql).toContain("SET status = 'REJECTED'");
    expect(update?.replacements).toMatchObject({
      claimId: CLAIM_ID,
      reason: 'el pago no llegó a mi Yape',
      resolvedBy: 'operator',
    });
    expect(recordPayment).not.toHaveBeenCalled();
    expect(writes(calls)).toHaveLength(1);
    expect(
      calls.some(
        (call) => call.sql.startsWith('UPDATE') && call.sql.includes('subscriber_account'),
      ),
    ).toBe(false);
  });

  it.each(['VERIFIED', 'REJECTED'] as const)(
    'answers 409 CLAIM_NOT_OPEN for a claim already %s',
    async (status) => {
      const { resolution, calls } = service({ claim: claimRow({ status }) });
      const error = await failure(resolution.reject(CLAIM_ID, rejection(), 'operator'));
      expect(error).toMatchObject({ statusCode: 409, details: { reason: 'CLAIM_NOT_OPEN' } });
      expect(writes(calls)).toHaveLength(0);
    },
  );

  it('answers 404 for a claim that does not exist', async () => {
    const { resolution } = service({ claim: null });
    expect(await failure(resolution.reject(CLAIM_ID, rejection(), 'operator'))).toBeInstanceOf(
      NotFoundError,
    );
  });
});
