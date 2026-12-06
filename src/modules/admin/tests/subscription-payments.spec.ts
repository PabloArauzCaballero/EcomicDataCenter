import {
  BusinessRuleError,
  ConflictError,
  RequestValidationError,
} from '../../../common/errors/application.error';
import { SubscriberPaymentRepository } from '../subscriber-payment.repository';
import type { AccountRow } from '../subscription-account-row';
import { ACCOUNT, fakeWriter } from './subscription-fixtures';
import {
  ID,
  LAPSED,
  LA_PAZ_END,
  NOW,
  failure,
  ledgerWriter,
  on,
  payment,
} from './subscription-payment-fixtures';

describe('recording a payment', () => {
  it('locks the account, inserts the ledger row, moves the account and writes the history, in that order', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    const result = await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment(),
      'operator',
      NOW,
    );
    expect(result?.accountNotReactivated).toBe(false);
    expect(calls.map((call) => call.sql.split('\n')[0]?.slice(0, 70))).toEqual([
      expect.stringContaining('SELECT'),
      expect.stringContaining('INSERT INTO operations.subscriber_payment'),
      expect.stringContaining('UPDATE operations.subscriber_account'),
      expect.stringContaining('INSERT INTO operations.subscriber_account_event'),
    ]);
    expect(calls[0]?.sql).toContain('FOR UPDATE');
  });

  it('computes the period and stores plan, period, list price and the account it found', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'operator', NOW);
    const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment');
    expect(insert?.replacements).toMatchObject({
      coversUntil: '2027-01-06',
      periodStart: '2026-12-06',
      planCode: 'analista',
      billingPeriod: 'MONTHLY',
      listPriceBob: '350.00',
      overridden: false,
      mismatchConfirmed: false,
      previousStatus: 'PENDING',
      previousPaidUntil: null,
      referenceKey: 'qr-1',
    });
    const [update] = on(calls, 'UPDATE operations.subscriber_account');
    expect(update?.replacements).toMatchObject({ paidUntil: '2027-01-07T03:59:59.000Z' });
  });

  it('gives twelve months for an annual plan', async () => {
    const annual: AccountRow = { ...LAPSED, plan_code: 'profesional', billing_period: 'ANNUAL' };
    const { writer, calls } = ledgerWriter(annual);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ amountBob: 14000, reference: 'QR-2' }),
      'operator',
      NOW,
    );
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      coversUntil: '2027-12-06',
      listPriceBob: '14000.00',
    });
  });

  it('adds to the days that remain instead of restarting from today', async () => {
    const paid: AccountRow = { ...ACCOUNT, status: 'ACTIVE', paid_until: LA_PAZ_END('2026-12-16') };
    const { writer, calls } = ledgerWriter(paid);
    await new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'operator', NOW);
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      periodStart: '2026-12-17',
      coversUntil: '2027-01-16',
    });
  });

  it('refuses an amount that is not the list price, and writes nothing', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    const repository = new SubscriberPaymentRepository(writer);
    const error = await failure(
      repository.recordPayment(ID, payment({ amountBob: 0.01 }), 'operator', NOW),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error).toMatchObject({
      details: { reason: 'PAYMENT_AMOUNT_MISMATCH', listPriceBob: 350, amountBob: 0.01 },
    });
    expect(on(calls, 'INSERT INTO')).toHaveLength(0);
    expect(on(calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
  });

  it('accepts a different amount once the operator confirms it, and says so on the row', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ amountBob: 300, confirmAmountMismatch: true }),
      'operator',
      NOW,
    );
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      mismatchConfirmed: true,
    });
  });

  it('judges no amount for a plan without a fixed price', async () => {
    const institutional: AccountRow = { ...LAPSED, plan_code: 'institucional' };
    const { writer, calls } = ledgerWriter(institutional);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ amountBob: 7321.5 }),
      'operator',
      NOW,
    );
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      listPriceBob: null,
      mismatchConfirmed: false,
    });
  });

  it('takes an override only inside the allowed window, and marks it', async () => {
    const accepted = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(accepted.writer).recordPayment(
      ID,
      payment({ coversUntil: '2027-02-15' }),
      'operator',
      NOW,
    );
    expect(
      on(accepted.calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements,
    ).toMatchObject({ coversUntil: '2027-02-15', overridden: true });

    for (const day of ['2026-12-05', '2028-01-07']) {
      const refused = ledgerWriter(LAPSED);
      await expect(
        new SubscriberPaymentRepository(refused.writer).recordPayment(
          ID,
          payment({ coversUntil: day }),
          'operator',
          NOW,
        ),
      ).rejects.toBeInstanceOf(RequestValidationError);
      expect(on(refused.calls, 'INSERT INTO')).toHaveLength(0);
    }
  });

  it('answers 409 PAYMENT_REFERENCE_DUPLICATE, naming the payment that holds the reference', async () => {
    const { writer, calls } = ledgerWriter(LAPSED, []);
    const error = await failure(
      new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'operator', NOW),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({
      statusCode: 409,
      details: {
        reason: 'PAYMENT_REFERENCE_DUPLICATE',
        existingPaymentId: '5b7a1c2d-0000-4000-8000-00000000000a',
      },
    });
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.sql).toContain(
      'ON CONFLICT (reference_key) WHERE reference_key IS NOT NULL DO NOTHING',
    );
    // The account is neither moved nor given a history entry.
    expect(on(calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
    expect(on(calls, 'subscriber_account_event')).toHaveLength(0);
  });

  it('reactivates only PENDING, TRIAL and ACTIVE, and tells the operator about the rest', async () => {
    const sql = ledgerWriter(ACCOUNT);
    await new SubscriberPaymentRepository(sql.writer).recordPayment(ID, payment(), 'op', NOW);
    expect(on(sql.calls, 'UPDATE operations.subscriber_account')[0]?.sql).toContain(
      "status = CASE WHEN status IN ('PENDING', 'TRIAL', 'ACTIVE') THEN 'ACTIVE'",
    );
    for (const status of ['SUSPENDED', 'CANCELLED'] as const) {
      const { writer } = ledgerWriter({ ...ACCOUNT, status });
      const result = await new SubscriberPaymentRepository(writer).recordPayment(
        ID,
        payment({ reference: `QR-${status}` }),
        'op',
        NOW,
      );
      expect(result?.accountNotReactivated).toBe(true);
    }
  });

  it('returns null, and writes nothing, for an account that does not exist', async () => {
    const { writer, calls } = fakeWriter(() => []);
    await expect(
      new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'op', NOW),
    ).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('records the entitlement before and after in the history', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ reason: 'cliente pagó por QR' }),
      'operator',
      NOW,
    );
    const [event] = on(calls, 'INSERT INTO operations.subscriber_account_event');
    expect(event?.replacements).toMatchObject({
      kind: 'PAYMENT_RECORDED',
      actor: 'operator',
      reason: 'cliente pagó por QR',
      subscriberPaymentId: '5b7a1c2d-0000-4000-8000-00000000000a',
    });
    expect(JSON.parse(String(event?.replacements['oldValue']))).toEqual({
      status: 'PENDING',
      paidUntil: null,
    });
    expect(JSON.parse(String(event?.replacements['newValue']))).toMatchObject({ status: 'ACTIVE' });
  });
});
