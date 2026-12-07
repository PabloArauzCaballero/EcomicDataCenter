import { ConflictError } from '../../../common/errors/application.error';
import { SubscriberPaymentRepository, type PaymentRow } from '../subscriber-payment.repository';
import { assertVoided } from '../subscriber-payment-view';
import { ACCOUNT, fakeWriter } from './subscription-fixtures';
import { ID, failure, on, paymentRow } from './subscription-payment-fixtures';

const ORIGINAL = paymentRow({ covers_until: '2026-12-31' });
const ORIGINAL_ID = ORIGINAL.subscriber_payment_id;

type Entry = Record<string, unknown>;
const standing = (id: string, coversUntil: string, previousStatus: string | null = 'PENDING') => ({
  subscriber_payment_id: id,
  kind: 'PAYMENT',
  reverses_payment_id: null,
  covers_until: coversUntil,
  previous_paid_until: null,
  previous_status: previousStatus,
});
const reversalOf = (id: string, of: string, coversUntil: string): Entry => ({
  subscriber_payment_id: id,
  kind: 'REVERSAL',
  reverses_payment_id: of,
  covers_until: coversUntil,
  previous_paid_until: null,
  previous_status: null,
});

function voidWriter(
  over: { original?: PaymentRow[]; reversal?: PaymentRow[]; ledger?: Entry[] } = {},
) {
  const reversal = paymentRow({
    subscriber_payment_id: '5b7a1c2d-0000-4000-8000-00000000000b',
    kind: 'REVERSAL',
    amount_bob: `-${ORIGINAL.amount_bob}`,
    reverses_payment_id: ORIGINAL_ID,
    reason: 'monto mal tecleado',
    reference: null,
  });
  return fakeWriter((sql) => {
    if (sql.includes('FOR UPDATE')) return [{ ...ACCOUNT, status: 'ACTIVE' }];
    if (sql.startsWith('SELECT') && sql.includes('WHERE subscriber_payment_id')) {
      return over.original ?? [ORIGINAL];
    }
    if (sql.startsWith('INSERT INTO operations.subscriber_payment')) {
      return over.reversal ?? [reversal];
    }
    if (sql.includes('previous_paid_until')) {
      return over.ledger ?? [standing(ORIGINAL_ID, '2026-12-31')];
    }
    if (sql.startsWith('UPDATE operations.subscriber_account')) return [ACCOUNT];
    return [];
  });
}

const void_ = (w: ReturnType<typeof voidWriter>, id = ORIGINAL_ID) =>
  new SubscriberPaymentRepository(w.writer).voidPayment(ID, id, 'monto mal tecleado', 'operator');

/** The statements that change something: nothing may have run for a refused reversal. */
const writes = (calls: ReturnType<typeof voidWriter>['calls']) =>
  calls.filter((call) => /^(INSERT|UPDATE|DELETE)/u.test(call.sql));

describe('reversing a payment', () => {
  it('inserts a linked negative row, frees the reference and recomputes paid_until, in one transaction', async () => {
    const w = voidWriter();
    const result = await void_(w);
    expect(result.outcome).toBe('VOIDED');
    expect(w.calls[0]?.sql).toContain('FOR UPDATE');
    expect(w.calls.map((call) => call.sql.split('\n')[0]?.slice(0, 60))).toEqual([
      expect.stringContaining('SELECT'),
      expect.stringContaining('SELECT'),
      expect.stringContaining('SELECT'),
      expect.stringContaining('INSERT INTO operations.subscriber_payment'),
      expect.stringContaining('DELETE FROM operations.subscriber_reference_claim'),
      expect.stringContaining('UPDATE operations.subscriber_account'),
      expect.stringContaining('INSERT INTO operations.subscriber_account_event'),
    ]);
    const [insert] = on(w.calls, 'INSERT INTO operations.subscriber_payment');
    expect(insert?.sql).toContain('-amount_bob');
    expect(insert?.sql).toContain("'REVERSAL'");
    expect(insert?.sql).toContain('payment_method');
    expect(insert?.sql).toContain(
      'ON CONFLICT (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL DO NOTHING',
    );
    expect(insert?.replacements).toMatchObject({ reason: 'monto mal tecleado' });
    const [claim] = on(w.calls, 'DELETE FROM operations.subscriber_reference_claim');
    expect(claim?.replacements).toEqual({ subscriberPaymentId: ORIGINAL_ID });
    const [update] = on(w.calls, 'UPDATE operations.subscriber_account');
    // Its only payment was reversed: no paid time is left and the account is PENDING again.
    expect(update?.replacements).toMatchObject({ paidUntil: null, status: 'PENDING' });
    const [event] = on(w.calls, 'INSERT INTO operations.subscriber_account_event');
    expect(event?.replacements).toMatchObject({
      kind: 'PAYMENT_REVERSED',
      reason: 'monto mal tecleado',
    });
  });

  it('falls back to the earlier payment that still stands', async () => {
    const w = voidWriter({
      ledger: [standing('earlier', '2026-11-30'), standing(ORIGINAL_ID, '2026-12-31')],
    });
    await void_(w);
    expect(on(w.calls, 'UPDATE operations.subscriber_account')[0]?.replacements).toMatchObject({
      paidUntil: '2026-12-01T03:59:59.000Z',
      status: 'ACTIVE',
    });
  });

  it('refuses to reverse a payment that is not the latest, and writes nothing', async () => {
    const w = voidWriter({
      ledger: [standing(ORIGINAL_ID, '2026-12-31'), standing('later', '2027-01-31')],
    });
    await expect(void_(w)).resolves.toEqual({ outcome: 'NOT_LATEST', latestPaymentId: 'later' });
    expect(writes(w.calls)).toHaveLength(0);
  });

  it('answers 409 PAYMENT_NOT_LATEST naming the payment to reverse first', async () => {
    const w = voidWriter({
      ledger: [standing(ORIGINAL_ID, '2026-12-31'), standing('later', '2027-01-31')],
    });
    const result = await void_(w);
    const error = await failure(
      Promise.resolve().then(() => assertVoided(result, ID, ORIGINAL_ID)),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({
      statusCode: 409,
      details: { reason: 'PAYMENT_NOT_LATEST', latestPaymentId: 'later' },
    });
  });

  it('lets the earlier payment go once the later one was reversed', async () => {
    const w = voidWriter({
      ledger: [
        standing(ORIGINAL_ID, '2026-12-31'),
        standing('later', '2027-01-31'),
        reversalOf('rev', 'later', '2027-01-31'),
      ],
    });
    expect((await void_(w)).outcome).toBe('VOIDED');
  });

  it('refuses without guessing when the first payment predates the snapshots and none would remain', async () => {
    const legacyOnly = voidWriter({ ledger: [standing(ORIGINAL_ID, '2026-12-31', null)] });
    await expect(void_(legacyOnly)).resolves.toEqual({ outcome: 'PREDATES_SNAPSHOT' });
    expect(writes(legacyOnly.calls)).toHaveLength(0);

    // With another payment still standing the account does not depend on the missing snapshot.
    const withOther = voidWriter({
      ledger: [standing('legacy', '2026-11-30', null), standing(ORIGINAL_ID, '2026-12-31')],
    });
    expect((await void_(withOther)).outcome).toBe('VOIDED');
  });

  it('answers each other way it can refuse, without writing', async () => {
    const missingAccount = fakeWriter(() => []);
    await expect(
      new SubscriberPaymentRepository(missingAccount.writer).voidPayment(ID, 'p', 'r', 'op'),
    ).resolves.toEqual({ outcome: 'NO_ACCOUNT' });

    const none = voidWriter({ original: [] });
    await expect(void_(none, 'p')).resolves.toEqual({ outcome: 'NO_PAYMENT' });
    // The lookup is scoped to the account, so a payment of another account is «not found».
    expect(on(none.calls, 'WHERE subscriber_payment_id')[0]?.sql).toContain(
      'AND subscriber_account_id = CAST(:subscriberAccountId AS uuid)',
    );

    const reversalRow = voidWriter({ original: [paymentRow({ kind: 'REVERSAL' })] });
    await expect(void_(reversalRow, 'p')).resolves.toEqual({ outcome: 'NOT_A_PAYMENT' });

    const already = voidWriter({
      ledger: [standing(ORIGINAL_ID, '2026-12-31'), reversalOf('rev', ORIGINAL_ID, '2026-12-31')],
    });
    await expect(void_(already)).resolves.toEqual({ outcome: 'ALREADY_VOIDED' });

    // Two reversals that got past the read: the unique index answers, and nothing else runs.
    const race = voidWriter({ reversal: [] });
    await expect(void_(race)).resolves.toEqual({ outcome: 'ALREADY_VOIDED' });
    expect(on(race.calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
    expect(on(race.calls, 'DELETE FROM')).toHaveLength(0);

    for (const refused of [none, reversalRow, already]) {
      expect(writes(refused.calls)).toHaveLength(0);
    }
  });
});
