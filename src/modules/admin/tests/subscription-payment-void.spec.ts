import { SubscriberPaymentRepository, type PaymentRow } from '../subscriber-payment.repository';
import { ACCOUNT, fakeWriter } from './subscription-fixtures';
import { ID, on, paymentRow } from './subscription-payment-fixtures';

describe('reversing a payment', () => {
  const original = paymentRow({ covers_until: '2026-12-31' });
  const ledger = (extra: Array<Record<string, unknown>> = []) => [
    {
      subscriber_payment_id: original.subscriber_payment_id,
      kind: 'PAYMENT',
      reverses_payment_id: null,
      covers_until: '2026-12-31',
      previous_paid_until: null,
      previous_status: 'PENDING',
    },
    ...extra,
  ];

  function voidWriter(
    over: { original?: PaymentRow[]; reversal?: PaymentRow[]; ledger?: unknown[] } = {},
  ) {
    const reversal = paymentRow({
      subscriber_payment_id: '5b7a1c2d-0000-4000-8000-00000000000b',
      kind: 'REVERSAL',
      amount_bob: '-350.00',
      reverses_payment_id: original.subscriber_payment_id,
      reason: 'monto mal tecleado',
      reference: null,
    });
    return fakeWriter((sql) => {
      if (sql.includes('FOR UPDATE')) return [{ ...ACCOUNT, status: 'ACTIVE' }];
      if (sql.startsWith('SELECT') && sql.includes('WHERE subscriber_payment_id')) {
        return over.original ?? [original];
      }
      if (sql.startsWith('INSERT INTO operations.subscriber_payment'))
        return over.reversal ?? [reversal];
      if (sql.includes('previous_paid_until')) {
        return (
          over.ledger ??
          ledger([
            {
              subscriber_payment_id: 'reversal',
              kind: 'REVERSAL',
              reverses_payment_id: original.subscriber_payment_id,
              covers_until: '2026-12-31',
              previous_paid_until: null,
              previous_status: null,
            },
          ])
        );
      }
      if (sql.startsWith('UPDATE operations.subscriber_account')) return [ACCOUNT];
      return [];
    });
  }

  it('inserts a linked negative row and recomputes paid_until from the ledger, in one transaction', async () => {
    const { writer, calls } = voidWriter();
    const result = await new SubscriberPaymentRepository(writer).voidPayment(
      ID,
      original.subscriber_payment_id,
      'monto mal tecleado',
      'operator',
    );
    expect(result.outcome).toBe('VOIDED');
    const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment');
    expect(insert?.sql).toContain('-amount_bob');
    expect(insert?.sql).toContain("'REVERSAL'");
    expect(insert?.sql).toContain(
      'ON CONFLICT (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL DO NOTHING',
    );
    expect(insert?.replacements).toMatchObject({ reason: 'monto mal tecleado' });
    const [update] = on(calls, 'UPDATE operations.subscriber_account');
    // Its only payment was reversed: no paid time is left and the account is PENDING again.
    expect(update?.replacements).toMatchObject({ paidUntil: null, status: 'PENDING' });
    const [event] = on(calls, 'INSERT INTO operations.subscriber_account_event');
    expect(event?.replacements).toMatchObject({
      kind: 'PAYMENT_REVERSED',
      reason: 'monto mal tecleado',
    });
  });

  it('falls back to the payment that still stands', async () => {
    const earlier = {
      subscriber_payment_id: 'earlier',
      kind: 'PAYMENT',
      reverses_payment_id: null,
      covers_until: '2026-11-30',
      previous_paid_until: null,
      previous_status: 'PENDING',
    };
    const { writer, calls } = voidWriter({
      ledger: [
        earlier,
        ...ledger([
          {
            subscriber_payment_id: 'rev',
            kind: 'REVERSAL',
            reverses_payment_id: original.subscriber_payment_id,
            covers_until: '2026-12-31',
            previous_paid_until: null,
            previous_status: null,
          },
        ]),
      ],
    });
    await new SubscriberPaymentRepository(writer).voidPayment(
      ID,
      original.subscriber_payment_id,
      'r',
      'op',
    );
    expect(on(calls, 'UPDATE operations.subscriber_account')[0]?.replacements).toMatchObject({
      paidUntil: '2026-12-01T03:59:59.000Z',
      status: 'ACTIVE',
    });
  });

  it('answers each way it can refuse, without writing', async () => {
    const repository = (w: ReturnType<typeof voidWriter>) =>
      new SubscriberPaymentRepository(w.writer);
    const missingAccount = fakeWriter(() => []);
    await expect(
      new SubscriberPaymentRepository(missingAccount.writer).voidPayment(ID, 'p', 'r', 'op'),
    ).resolves.toEqual({ outcome: 'NO_ACCOUNT' });

    const none = voidWriter({ original: [] });
    await expect(repository(none).voidPayment(ID, 'p', 'r', 'op')).resolves.toEqual({
      outcome: 'NO_PAYMENT',
    });

    const reversalRow = voidWriter({ original: [paymentRow({ kind: 'REVERSAL' })] });
    await expect(repository(reversalRow).voidPayment(ID, 'p', 'r', 'op')).resolves.toEqual({
      outcome: 'NOT_A_PAYMENT',
    });

    const twice = voidWriter({ reversal: [] });
    await expect(repository(twice).voidPayment(ID, 'p', 'r', 'op')).resolves.toEqual({
      outcome: 'ALREADY_VOIDED',
    });
    expect(on(twice.calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
  });
});
