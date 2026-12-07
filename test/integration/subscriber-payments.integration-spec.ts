import type { Sequelize } from 'sequelize';
import { ConflictError } from '../../src/common/errors/application.error';
import { SubscriberAdminRepository } from '../../src/modules/admin/subscriber-admin.repository';
import { SubscriberPaymentRepository } from '../../src/modules/admin/subscriber-payment.repository';
import { endOfLaPazDay } from '../../src/modules/admin/subscription-account-row';
import { addMonths, laPazDay } from '../../src/modules/admin/subscription-billing';
import { LIST_PRICES_BOB } from '../../src/modules/admin/subscription-prices';
import { describeIntegration } from './database.harness';
import {
  FIRST,
  SECOND,
  connections,
  count,
  countClaims,
  emptyTheRegister,
  openAccount,
  payment,
  stateOf,
} from './subscriber-ledger.harness';

/**
 * The money rules of the subscriber ledger against a real PostgreSQL: the
 * reference claim, the reversal and the transaction that keeps account, ledger
 * and history together. A fake writer cannot show any of them, because each is
 * something the database itself decides.
 *
 * Needs `INTEGRATION_DATABASE_URL` to point at a disposable database migrated up
 * to 0110, connected as the migrator (it prepares and inspects). The
 * repositories run as `backend_writer` when `DATABASE_WRITER_URL` names the same
 * database (see the harness). The suite empties the subscriber tables.
 */
describeIntegration('the subscriber payment ledger', () => {
  let migrator: Sequelize;
  let database: Sequelize;
  let ledger: SubscriberPaymentRepository;
  let register: SubscriberAdminRepository;

  beforeAll(() => {
    const open = connections();
    migrator = open.migrator;
    database = open.writer;
    ledger = new SubscriberPaymentRepository(database);
    register = new SubscriberAdminRepository(database);
  });

  afterAll(async () => {
    await database.close();
    if (database !== migrator) await migrator.close();
  });

  beforeEach(async () => {
    await emptyTheRegister(migrator);
    await openAccount(migrator, FIRST, 'ana@example.org');
    await openAccount(migrator, SECOND, 'luis@example.org');
  });

  const rows = (table: string, id: string) => count(migrator, table, id);
  const claims = () => countClaims(migrator);

  it('lets one of two simultaneous payments with the same reference through and answers 409 to the other', async () => {
    // The same transfer, spelled two ways, sent twice at once to one account.
    const outcomes = await Promise.allSettled([
      ledger.recordPayment(FIRST, payment({ reference: 'QR-000001' }), 'operator-a'),
      ledger.recordPayment(FIRST, payment({ reference: ' qr\u200b-000 001 ' }), 'operator-b'),
    ]);
    const lost = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const error = (lost[0] as PromiseRejectedResult).reason as ConflictError;
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.statusCode).toBe(409);
    expect(error.details).toMatchObject({ reason: 'PAYMENT_REFERENCE_DUPLICATE' });
    expect(await rows('subscriber_payment', FIRST)).toBe(1);
    expect(await rows('subscriber_account_event', FIRST)).toBe(1);
    expect(await claims()).toBe(1);
  });

  it('holds across accounts, and the loser leaves no row, no history and no change behind', async () => {
    const outcomes = await Promise.allSettled([
      ledger.recordPayment(FIRST, payment({ reference: 'QR-000002' }), 'operator'),
      ledger.recordPayment(SECOND, payment({ reference: 'QR-000002' }), 'operator'),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const loser = outcomes.findIndex((outcome) => outcome.status === 'rejected') === 0 ? FIRST : SECOND;
    const winner = loser === FIRST ? SECOND : FIRST;
    // The payment row was inserted before the claim failed: it is gone, by rollback.
    expect(await rows('subscriber_payment', loser)).toBe(0);
    expect(await rows('subscriber_account_event', loser)).toBe(0);
    expect(await stateOf(migrator, loser)).toMatchObject({ status: 'PENDING', paid_until: null });
    expect(await rows('subscriber_payment', winner)).toBe(1);
    expect(await claims()).toBe(1);
  });

  it('names the payment and the account that hold the reference, once the first call finished', async () => {
    const first = await ledger.recordPayment(FIRST, payment(), 'operator');
    const error = await ledger
      .recordPayment(SECOND, payment({ reference: 'qr 000001' }), 'operator')
      .then(
        () => null,
        (rejection: unknown) => rejection as ConflictError,
      );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error?.details).toMatchObject({
      reason: 'PAYMENT_REFERENCE_DUPLICATE',
      existingPaymentId: first?.payment.subscriber_payment_id,
      existingSubscriberAccountId: FIRST,
    });
    expect(await rows('subscriber_payment', SECOND)).toBe(0);
  });

  it('adds the period the plan buys to the later of paid_until and today', async () => {
    const result = await ledger.recordPayment(FIRST, payment(), 'operator');
    const today = laPazDay(new Date());
    expect(result?.account.status).toBe('ACTIVE');
    expect(result?.account.paid_until?.toISOString()).toBe(
      endOfLaPazDay(addMonths(today, 1)).toISOString(),
    );
    const second = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000003' }), 'operator');
    expect(second?.account.paid_until?.toISOString()).toBe(
      endOfLaPazDay(addMonths(addMonths(today, 1), 1)).toISOString(),
    );
  });

  it('reverses only the latest payment, recomputes paid_until, frees the reference and keeps every row', async () => {
    const today = laPazDay(new Date());
    const first = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000004' }), 'operator');
    const second = await ledger.recordPayment(
      FIRST,
      payment({ reference: 'QR-000005', coversUntil: addMonths(today, 6), reason: 'adelanto' }),
      'operator',
    );
    const firstId = first!.payment.subscriber_payment_id;
    const secondId = second!.payment.subscriber_payment_id;

    // The earlier one cannot go first: its days would be handed over for free.
    await expect(ledger.voidPayment(FIRST, firstId, 'devuelto', 'operator')).resolves.toEqual({
      outcome: 'NOT_LATEST',
      latestPaymentId: secondId,
    });
    expect(await rows('subscriber_payment', FIRST)).toBe(2);

    const voided = await ledger.voidPayment(FIRST, secondId, 'monto mal tecleado', 'operator');
    expect(voided.outcome).toBe('VOIDED');
    expect((await stateOf(migrator, FIRST)).paid_until?.toISOString()).toBe(
      first!.account.paid_until?.toISOString(),
    );
    expect((await stateOf(migrator, FIRST)).status).toBe('ACTIVE');
    expect(await claims()).toBe(1);

    await expect(ledger.voidPayment(FIRST, secondId, 'otra vez', 'operator')).resolves.toEqual({
      outcome: 'ALREADY_VOIDED',
    });

    // Reversing the last payment that stands leaves the account as it was before paying.
    await ledger.voidPayment(FIRST, firstId, 'devuelto', 'operator');
    expect(await stateOf(migrator, FIRST)).toMatchObject({ status: 'PENDING', paid_until: null });
    expect(await claims()).toBe(0);
    // The ledger kept all four rows; nothing was updated or deleted.
    expect(await rows('subscriber_payment', FIRST)).toBe(4);
    expect(await rows('subscriber_account_event', FIRST)).toBe(4);
  });

  it('answers ALREADY_VOIDED to the second of two simultaneous reversals of one payment', async () => {
    const recorded = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000006' }), 'operator');
    const id = recorded!.payment.subscriber_payment_id;
    const outcomes = await Promise.all([
      ledger.voidPayment(FIRST, id, 'primer clic', 'operator-a'),
      ledger.voidPayment(FIRST, id, 'segundo clic', 'operator-b'),
    ]);
    expect(outcomes.map((outcome) => outcome.outcome).sort()).toEqual(['ALREADY_VOIDED', 'VOIDED']);
    expect(await rows('subscriber_payment', FIRST)).toBe(2);
    expect(await rows('subscriber_account_event', FIRST)).toBe(2);
    expect(await stateOf(migrator, FIRST)).toMatchObject({ status: 'PENDING', paid_until: null });
  });

  it('frees the reference of a reversed payment, so the same receipt can be recorded again', async () => {
    const recorded = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000007' }), 'operator');
    await ledger.voidPayment(FIRST, recorded!.payment.subscriber_payment_id, 'monto mal', 'operator');
    const again = await ledger.recordPayment(
      FIRST,
      payment({ reference: 'qr-000007', amountBob: LIST_PRICES_BOB.analista.MONTHLY }),
      'operator',
    );
    expect(again?.account.status).toBe('ACTIVE');
    expect(await claims()).toBe(1);
    // ...and while that second payment stands the reference is spent again, on any account.
    await expect(
      ledger.recordPayment(SECOND, payment({ reference: 'QR 000007' }), 'operator'),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await rows('subscriber_payment', FIRST)).toBe(3);
  });

  it('does not reverse a payment of another account, nor a reversal', async () => {
    const mine = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000008' }), 'operator');
    const id = mine!.payment.subscriber_payment_id;
    await expect(ledger.voidPayment(SECOND, id, 'no es mío', 'operator')).resolves.toEqual({
      outcome: 'NO_PAYMENT',
    });
    expect(await rows('subscriber_payment', FIRST)).toBe(1);

    const voided = await ledger.voidPayment(FIRST, id, 'monto mal', 'operator');
    if (voided.outcome !== 'VOIDED') throw new Error('the payment should have been reversed');
    await expect(
      ledger.voidPayment(FIRST, voided.reversal.subscriber_payment_id, 'deshacer', 'operator'),
    ).resolves.toEqual({ outcome: 'NOT_A_PAYMENT' });
    expect(await rows('subscriber_payment', FIRST)).toBe(2);
  });

  it('does not reactivate a suspended or cancelled account, and records the days anyway', async () => {
    await openAccount(migrator, '71000000-0000-4000-8000-000000000003', 'rosa@example.org', 'SUSPENDED');
    const result = await ledger.recordPayment(
      '71000000-0000-4000-8000-000000000003',
      payment({ reference: 'QR-000009' }),
      'operator',
    );
    expect(result?.accountNotReactivated).toBe(true);
    expect(result?.account.status).toBe('SUSPENDED');
    expect(result?.account.paid_until).not.toBeNull();
  });

  it('keeps a cancelled account cancelled by PATCH until a payment is recorded after the cancellation', async () => {
    await ledger.recordPayment(FIRST, payment({ reference: 'QR-000010' }), 'operator');
    await register.update(FIRST, { status: 'CANCELLED', reason: 'baja del cliente' }, 'operator');
    const comeBack = { status: 'ACTIVE' as const, reason: 'volvió a pagar' };
    await expect(register.update(FIRST, comeBack, 'operator')).rejects.toMatchObject({
      details: { reason: 'PAYMENT_REQUIRED' },
    });
    await ledger.recordPayment(FIRST, payment({ reference: 'QR-000011' }), 'operator');
    const back = await register.update(FIRST, comeBack, 'operator');
    expect(back?.status).toBe('ACTIVE');
  });

  it('answers 400 to a status change without a reason, and leaves the account as it was', async () => {
    await expect(register.update(FIRST, { status: 'CANCELLED' }, 'operator')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(await stateOf(migrator, FIRST)).toMatchObject({ status: 'PENDING' });
    expect(await rows('subscriber_account_event', FIRST)).toBe(0);
  });

  it('leaves no payment and no history when the amount is refused, for every plan', async () => {
    await openAccount(migrator, '71000000-0000-4000-8000-000000000004', 'inst@example.org', 'PENDING', 'institucional');
    await expect(
      ledger.recordPayment(FIRST, payment({ amountBob: 0.01, reference: 'QR-000012' }), 'operator'),
    ).rejects.toMatchObject({ details: { reason: 'PAYMENT_AMOUNT_MISMATCH' } });
    await expect(
      ledger.recordPayment(
        '71000000-0000-4000-8000-000000000004',
        payment({ amountBob: LIST_PRICES_BOB.analista.MONTHLY, reference: 'QR-000013' }),
        'operator',
      ),
    ).rejects.toMatchObject({
      details: { reason: 'PAYMENT_AMOUNT_MISMATCH', listPriceBob: LIST_PRICES_BOB.institucional.MONTHLY },
    });
    expect(await rows('subscriber_payment', FIRST)).toBe(0);
    expect(await rows('subscriber_account_event', FIRST)).toBe(0);
    expect(await claims()).toBe(0);
    expect(await stateOf(migrator, FIRST)).toMatchObject({ status: 'PENDING', paid_until: null });
  });
});
