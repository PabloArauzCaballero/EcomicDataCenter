import { ConflictError, NotFoundError } from '../../../common/errors/application.error';
import { claimVerificationSchema } from '../payment-claim.schemas';
import { NOW, failure, on } from './subscription-payment-fixtures';
import { ACCOUNT_ID, CLAIM_ID, PAYMENT_ID, claimRow, service } from './payment-claim-fixtures';

const verification = (body: Record<string, unknown> = {}) => claimVerificationSchema.parse(body);

const writes = (calls: { sql: string }[]) =>
  calls.filter((call) => /^UPDATE|^INSERT/u.test(call.sql));

describe('verifying a payment claim', () => {
  it('records the payment with the ledger’s own logic, in the claim’s transaction, then marks the claim', async () => {
    const { resolution, calls, recordPayment } = service();
    const result = await resolution.verify(CLAIM_ID, verification(), 'operator', NOW);

    expect(recordPayment).toHaveBeenCalledTimes(1);
    const call = recordPayment.mock.calls[0];
    expect(call?.[0]).toBe(ACCOUNT_ID);
    expect(call?.[1]).toEqual({
      amountBob: 150,
      reference: '1234 5678',
      method: 'YAPE',
      confirmAmountMismatch: false,
      reason: `Pago reclamado por el cliente (reclamo ${CLAIM_ID})`,
    });
    expect(call?.[2]).toBe('operator');
    expect(call?.[3]).toBe(NOW);
    expect(call?.[4]).toBeDefined();

    const sqls = calls.map((entry) => entry.sql);
    const recorded = sqls.indexOf('LEDGER recordPayment');
    const marked = sqls.findIndex((sql) =>
      sql.startsWith('UPDATE operations.subscriber_payment_claim'),
    );
    expect(recorded).toBeGreaterThan(-1);
    expect(recorded).toBeLessThan(marked);
    const [update] = on(calls, 'UPDATE operations.subscriber_payment_claim');
    expect(update?.sql).toContain("SET status = 'VERIFIED'");
    expect(update?.sql).toContain("status = 'OPEN'");
    expect(update?.replacements).toMatchObject({
      claimId: CLAIM_ID,
      accountId: ACCOUNT_ID,
      paymentId: PAYMENT_ID,
      resolvedBy: 'operator',
      note: null,
    });
    expect(result.recorded.payment.subscriber_payment_id).toBe(PAYMENT_ID);
    expect(result.claim.status).toBe('VERIFIED');
  });

  it('locks the claim before anything else and the account before the payment', async () => {
    const { resolution, calls } = service();
    await resolution.verify(CLAIM_ID, verification(), 'operator', NOW);
    expect(calls[0]?.sql).toContain('FOR UPDATE OF c');
    expect(calls[1]?.sql).toContain('FOR UPDATE');
    expect(calls[1]?.sql).toContain('operations.subscriber_account');
    expect(calls[2]?.sql).toBe('LEDGER recordPayment');
  });

  it('takes what the operator sends over the claim’s own number and price, and keeps the note', async () => {
    const { resolution, calls, recordPayment } = service();
    await resolution.verify(
      CLAIM_ID,
      verification({
        reference: 'QR-000009',
        amountBob: 100,
        confirmAmountMismatch: true,
        coversUntil: '2027-02-01',
        reason: 'acordado con el cliente',
        note: 'visto en la app',
      }),
      'operator',
      NOW,
    );
    expect(recordPayment.mock.calls[0]?.[1]).toEqual({
      amountBob: 100,
      reference: 'QR-000009',
      method: 'YAPE',
      confirmAmountMismatch: true,
      coversUntil: '2027-02-01',
      reason: 'acordado con el cliente',
    });
    expect(on(calls, 'UPDATE operations.subscriber_payment_claim')[0]?.replacements).toMatchObject({
      note: 'visto en la app',
    });
  });

  it('does not invent the reason an override of coversUntil needs: the ledger refuses it', async () => {
    const { resolution, recordPayment } = service();
    await resolution.verify(CLAIM_ID, verification({ coversUntil: '2027-02-01' }), 'op', NOW);
    expect(recordPayment.mock.calls[0]?.[1]).not.toHaveProperty('reason');
  });

  it('propagates a refusal of the payment and leaves the claim untouched', async () => {
    const refusal = new ConflictError('This payment reference was already recorded', {
      reason: 'PAYMENT_REFERENCE_DUPLICATE',
    });
    const { resolution, calls } = service({ ledger: refusal });
    const error = await failure(resolution.verify(CLAIM_ID, verification(), 'operator', NOW));
    expect(error).toBe(refusal);
    expect(writes(calls)).toHaveLength(0);
  });

  it('refuses a claim for another plan or period than the account has, without recording anything', async () => {
    const { resolution, calls, recordPayment } = service({
      claim: claimRow({ plan_code: 'profesional' }),
    });
    const error = await failure(resolution.verify(CLAIM_ID, verification(), 'operator', NOW));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({
      statusCode: 409,
      details: {
        reason: 'CLAIM_PLAN_MISMATCH',
        claimPlanCode: 'profesional',
        accountPlanCode: 'analista',
      },
    });
    expect(recordPayment).not.toHaveBeenCalled();
    expect(writes(calls)).toHaveLength(0);
  });

  describe('a claim that names no account yet', () => {
    const unlinked = claimRow({
      subscriber_account_id: null,
      account_email: null,
      account_full_name: null,
      account_plan_code: null,
      account_billing_period: null,
      account_status: null,
    });

    it('is refused with a clear 422 until the operator names the account', async () => {
      const { resolution, recordPayment } = service({ claim: unlinked });
      const error = await failure(resolution.verify(CLAIM_ID, verification(), 'operator', NOW));
      expect(error).toMatchObject({
        statusCode: 422,
        details: { reason: 'CLAIM_ACCOUNT_REQUIRED', orderCode: 'DB-7K2M-9QXA' },
      });
      expect(recordPayment).not.toHaveBeenCalled();
    });

    it('is verified against the account the operator names, and links it to the claim', async () => {
      const { resolution, calls, recordPayment } = service({ claim: unlinked });
      await resolution.verify(
        CLAIM_ID,
        verification({ subscriberAccountId: ACCOUNT_ID }),
        'operator',
        NOW,
      );
      expect(recordPayment.mock.calls[0]?.[0]).toBe(ACCOUNT_ID);
      expect(on(calls, 'UPDATE operations.subscriber_payment_claim')[0]?.sql).toContain(
        'subscriber_account_id = CAST(:accountId AS uuid)',
      );
    });

    it('answers 404 when the account the operator names does not exist', async () => {
      const { resolution } = service({ claim: unlinked, account: null });
      const error = await failure(
        resolution.verify(
          CLAIM_ID,
          verification({ subscriberAccountId: ACCOUNT_ID }),
          'operator',
          NOW,
        ),
      );
      expect(error).toBeInstanceOf(NotFoundError);
    });
  });

  it('refuses to move a claim that already has another account', async () => {
    const { resolution, recordPayment } = service();
    const error = await failure(
      resolution.verify(
        CLAIM_ID,
        verification({ subscriberAccountId: '71000000-0000-4000-8000-000000000002' }),
        'operator',
        NOW,
      ),
    );
    expect(error).toMatchObject({ details: { reason: 'CLAIM_ACCOUNT_MISMATCH' } });
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it('answers 404 for a claim that does not exist', async () => {
    const { resolution } = service({ claim: null });
    expect(
      await failure(resolution.verify(CLAIM_ID, verification(), 'operator', NOW)),
    ).toBeInstanceOf(NotFoundError);
  });

  it.each(['VERIFIED', 'REJECTED'] as const)(
    'answers 409 CLAIM_NOT_OPEN for a claim already %s, and records nothing',
    async (status) => {
      const { resolution, calls, recordPayment } = service({
        claim: claimRow({
          status,
          resolved_at: NOW,
          resolved_by: 'other',
          subscriber_payment_id: status === 'VERIFIED' ? PAYMENT_ID : null,
        }),
      });
      const error = await failure(resolution.verify(CLAIM_ID, verification(), 'operator', NOW));
      expect(error).toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_NOT_OPEN', status },
      });
      expect(recordPayment).not.toHaveBeenCalled();
      expect(writes(calls)).toHaveLength(0);
    },
  );
});
