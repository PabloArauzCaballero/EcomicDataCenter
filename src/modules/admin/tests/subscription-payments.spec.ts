import {
  BusinessRuleError,
  ConflictError,
  RequestValidationError,
} from '../../../common/errors/application.error';
import { SubscriberPaymentRepository } from '../subscriber-payment.repository';
import type { AccountRow } from '../subscription-account-row';
import { LIST_PRICES_BOB } from '../subscription-prices';
import { ACCOUNT, fakeWriter } from './subscription-fixtures';
import {
  HOLDER_ACCOUNT_ID,
  HOLDER_PAYMENT_ID,
  ID,
  LAPSED,
  LA_PAZ_END,
  NOW,
  failure,
  ledgerWriter,
  on,
  payment,
} from './subscription-payment-fixtures';

const MONTHLY = LIST_PRICES_BOB.analista.MONTHLY;

describe('recording a payment', () => {
  it('locks the account, inserts the ledger row, claims the reference, moves the account and writes the history, in that order', async () => {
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
      expect.stringContaining('INSERT INTO operations.subscriber_reference_claim'),
      expect.stringContaining('UPDATE operations.subscriber_account'),
      expect.stringContaining('INSERT INTO operations.subscriber_account_event'),
    ]);
    expect(calls[0]?.sql).toContain('FOR UPDATE');
  });

  it('computes the period and stores plan, period, list price, method and the account it found', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'operator', NOW);
    const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment');
    expect(insert?.replacements).toMatchObject({
      coversUntil: '2027-01-06',
      periodStart: '2026-12-06',
      planCode: 'analista',
      billingPeriod: 'MONTHLY',
      listPriceBob: MONTHLY.toFixed(2),
      method: 'YAPE',
      overridden: false,
      mismatchConfirmed: false,
      previousStatus: 'PENDING',
      previousPaidUntil: null,
      referenceKey: 'qr0001',
    });
    const [update] = on(calls, 'UPDATE operations.subscriber_account');
    expect(update?.replacements).toMatchObject({ paidUntil: '2027-01-07T03:59:59.000Z' });
  });

  it('gives twelve months for an annual plan', async () => {
    const annual: AccountRow = { ...LAPSED, plan_code: 'profesional', billing_period: 'ANNUAL' };
    const { writer, calls } = ledgerWriter(annual);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ amountBob: LIST_PRICES_BOB.profesional.ANNUAL, reference: 'QR-0002' }),
      'operator',
      NOW,
    );
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      coversUntil: '2027-12-06',
      listPriceBob: LIST_PRICES_BOB.profesional.ANNUAL.toFixed(2),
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

  it('answers 409 PAYMENT_REFERENCE_DUPLICATE naming the payment and the account that hold the reference, and moves nothing', async () => {
    const { writer, calls } = ledgerWriter(LAPSED, { claimTaken: true });
    const error = await failure(
      new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'operator', NOW),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({
      statusCode: 409,
      details: {
        reason: 'PAYMENT_REFERENCE_DUPLICATE',
        existingPaymentId: HOLDER_PAYMENT_ID,
        existingSubscriberAccountId: HOLDER_ACCOUNT_ID,
      },
    });
    // The claim, not an index on the ledger, decides: the primary key of the claim table.
    const [claim] = on(calls, 'INSERT INTO operations.subscriber_reference_claim');
    expect(claim?.sql).toContain('ON CONFLICT (reference_key) DO NOTHING');
    expect(claim?.replacements).toMatchObject({ key: 'qr0001' });
    // Nothing after the claim ran, so the transaction that inserted the row is abandoned.
    expect(on(calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
    expect(on(calls, 'subscriber_account_event')).toHaveLength(0);
  });

  it('claims the normalised reference, so two spellings of one receipt are one claim', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ reference: ' QR\u200b-00 01 ' }),
      'operator',
      NOW,
    );
    expect(
      on(calls, 'INSERT INTO operations.subscriber_reference_claim')[0]?.replacements,
    ).toMatchObject({ key: 'qr0001' });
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
        payment({ reference: `QR-90${status.length}1` }),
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

describe('the amount of a payment against the list price', () => {
  it('refuses an amount that is not the list price, and writes nothing', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    const error = await failure(
      new SubscriberPaymentRepository(writer).recordPayment(
        ID,
        payment({ amountBob: 0.01 }),
        'operator',
        NOW,
      ),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error).toMatchObject({
      details: { reason: 'PAYMENT_AMOUNT_MISMATCH', listPriceBob: MONTHLY, amountBob: 0.01 },
    });
    expect(on(calls, 'INSERT INTO')).toHaveLength(0);
    expect(on(calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
  });

  it('accepts a different amount once the operator confirms it, and says so on the row', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ amountBob: MONTHLY - 50, confirmAmountMismatch: true }),
      'operator',
      NOW,
    );
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      mismatchConfirmed: true,
    });
  });

  it('judges every plan, Institucional included, month or year', async () => {
    for (const plan of ['analista', 'profesional', 'institucional'] as const) {
      for (const period of ['MONTHLY', 'ANNUAL'] as const) {
        const account: AccountRow = { ...LAPSED, plan_code: plan, billing_period: period };
        const price = LIST_PRICES_BOB[plan][period];

        const exact = ledgerWriter(account);
        await new SubscriberPaymentRepository(exact.writer).recordPayment(
          ID,
          payment({ amountBob: price }),
          'operator',
          NOW,
        );
        expect(
          on(exact.calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements,
        ).toMatchObject({ listPriceBob: price.toFixed(2), mismatchConfirmed: false });

        const off = ledgerWriter(account);
        await expect(
          new SubscriberPaymentRepository(off.writer).recordPayment(
            ID,
            payment({ amountBob: price + 1 }),
            'operator',
            NOW,
          ),
        ).rejects.toMatchObject({
          details: { reason: 'PAYMENT_AMOUNT_MISMATCH', listPriceBob: price, planCode: plan },
        });
        expect(on(off.calls, 'INSERT INTO')).toHaveLength(0);
      }
    }
  });

  it('refuses a look-alike or low-entropy reference with a 400 and writes nothing', async () => {
    for (const [reference, code] of [
      ['аb1234', 'PAYMENT_REFERENCE_NON_ASCII'],
      ['000000', 'PAYMENT_REFERENCE_LOW_ENTROPY'],
      ['efectivo', 'PAYMENT_REFERENCE_NO_DIGIT'],
      ['QR-1', 'PAYMENT_REFERENCE_TOO_SHORT'],
    ] as const) {
      const { writer, calls } = ledgerWriter(LAPSED);
      const error = await failure(
        new SubscriberPaymentRepository(writer).recordPayment(
          ID,
          payment({ reference }),
          'op',
          NOW,
        ),
      );
      expect(error).toBeInstanceOf(RequestValidationError);
      expect(error).toMatchObject({ statusCode: 400, details: { reason: code } });
      expect(on(calls, 'INSERT INTO')).toHaveLength(0);
    }
  });
});
