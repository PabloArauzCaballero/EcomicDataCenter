import { RequestValidationError } from '../../../common/errors/application.error';
import { SubscriberPaymentRepository } from '../subscriber-payment.repository';
import {
  ID,
  LAPSED,
  NOW,
  failure,
  ledgerWriter,
  on,
  payment,
} from './subscription-payment-fixtures';

describe('what a payment may say about itself', () => {
  async function refusedWith(over: Parameters<typeof payment>[0]) {
    const { writer, calls } = ledgerWriter(LAPSED);
    const error = await failure(
      new SubscriberPaymentRepository(writer).recordPayment(ID, payment(over), 'operator', NOW),
    );
    return { error, calls };
  }

  it('takes an override only inside the allowed window, with a reason, and marks it', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(
      ID,
      payment({ coversUntil: '2027-02-15', reason: 'adelanto acordado' }),
      'operator',
      NOW,
    );
    expect(on(calls, 'INSERT INTO operations.subscriber_payment')[0]?.replacements).toMatchObject({
      coversUntil: '2027-02-15',
      overridden: true,
      reason: 'adelanto acordado',
    });

    for (const day of ['2026-12-05', '2028-01-07']) {
      const refused = ledgerWriter(LAPSED);
      await expect(
        new SubscriberPaymentRepository(refused.writer).recordPayment(
          ID,
          payment({ coversUntil: day, reason: 'adelanto acordado' }),
          'operator',
          NOW,
        ),
      ).rejects.toBeInstanceOf(RequestValidationError);
      expect(on(refused.calls, 'INSERT INTO')).toHaveLength(0);
    }
  });

  it('refuses an override without a reason of five characters, and writes nothing', async () => {
    const withoutReason: Array<Parameters<typeof payment>[0]> = [
      { coversUntil: '2027-02-15' },
      { coversUntil: '2027-02-15', reason: 'si' },
      { coversUntil: '2027-02-15', reason: '    ' },
    ];
    for (const over of withoutReason) {
      const { writer, calls } = ledgerWriter(LAPSED);
      const error = await failure(
        new SubscriberPaymentRepository(writer).recordPayment(ID, payment(over), 'operator', NOW),
      );
      expect(error).toBeInstanceOf(RequestValidationError);
      expect((error as RequestValidationError).details).toHaveProperty('reason');
      expect(on(calls, 'INSERT INTO')).toHaveLength(0);
    }
  });

  it('refuses a reference that is too short once normalised, even past the schema', async () => {
    for (const reference of ['QR-1', ' - - - ', 'ab', '\u200b\u200b\u200b\u200b\u200b\u200b']) {
      const { error, calls } = await refusedWith({ reference });
      expect(error).toBeInstanceOf(RequestValidationError);
      expect((error as RequestValidationError).details).toHaveProperty('reference');
      expect(on(calls, 'INSERT INTO')).toHaveLength(0);
    }
  });

  it('stores YAPE as the method of the payment', async () => {
    const { writer, calls } = ledgerWriter(LAPSED);
    await new SubscriberPaymentRepository(writer).recordPayment(ID, payment(), 'operator', NOW);
    const [insert] = on(calls, 'INSERT INTO operations.subscriber_payment');
    expect(insert?.sql).toContain('payment_method');
    expect(insert?.replacements).toMatchObject({ method: 'YAPE' });
  });
});
