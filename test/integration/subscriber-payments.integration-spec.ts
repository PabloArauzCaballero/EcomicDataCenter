import { QueryTypes, type Sequelize } from 'sequelize';
import { ConflictError } from '../../src/common/errors/application.error';
import { SubscriberAdminRepository } from '../../src/modules/admin/subscriber-admin.repository';
import { SubscriberPaymentRepository } from '../../src/modules/admin/subscriber-payment.repository';
import { endOfLaPazDay } from '../../src/modules/admin/subscription-account-row';
import { addMonths, laPazDay } from '../../src/modules/admin/subscription-billing';
import type { Payment } from '../../src/modules/admin/subscription.schemas';
import { createIntegrationDatabase, describeIntegration } from './database.harness';

/**
 * The money rules of the subscriber ledger against a real PostgreSQL: the
 * unique reference, the reversal and the transaction that keeps account, ledger
 * and history together. A fake writer cannot show any of them, because each is
 * something the database itself decides.
 *
 * Needs `INTEGRATION_DATABASE_URL` to point at a disposable database migrated up
 * to 0110, connected as the migrator or as the writer. The suite empties the
 * subscriber tables.
 */
const FIRST = '71000000-0000-4000-8000-000000000001';
const SECOND = '71000000-0000-4000-8000-000000000002';

const payment = (over: Partial<Payment> = {}): Payment => ({
  amountBob: 350,
  reference: 'QR-0001',
  confirmAmountMismatch: false,
  ...over,
});

interface AccountState {
  readonly status: string;
  readonly paid_until: Date | null;
}

describeIntegration('the subscriber payment ledger', () => {
  let database: Sequelize;
  let ledger: SubscriberPaymentRepository;
  let register: SubscriberAdminRepository;

  beforeAll(() => {
    database = createIntegrationDatabase();
    ledger = new SubscriberPaymentRepository(database);
    register = new SubscriberAdminRepository(database);
  });

  afterAll(async () => {
    await database.close();
  });

  async function openAccount(id: string, email: string, status = 'PENDING'): Promise<void> {
    await database.query(
      `INSERT INTO operations.subscriber_account
         (subscriber_account_id, email, full_name, plan_code, billing_period, status)
       VALUES (:id, :email, 'Ana Quispe', 'analista', 'MONTHLY', :status)`,
      { replacements: { id, email, status } },
    );
  }

  async function stateOf(id: string): Promise<AccountState> {
    const [row] = await database.query<AccountState>(
      `SELECT status, paid_until FROM operations.subscriber_account WHERE subscriber_account_id = :id`,
      { type: QueryTypes.SELECT, replacements: { id } },
    );
    return row!;
  }

  async function count(table: string, id: string): Promise<number> {
    const [row] = await database.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM operations.${table} WHERE subscriber_account_id = :id`,
      { type: QueryTypes.SELECT, replacements: { id } },
    );
    return row!.total;
  }

  beforeEach(async () => {
    await database.query(`
      TRUNCATE TABLE operations.subscriber_account_event, operations.subscriber_payment,
                     operations.subscriber_account CASCADE`);
    await openAccount(FIRST, 'ana@example.org');
    await openAccount(SECOND, 'luis@example.org');
  });

  it('lets one of two simultaneous payments with the same reference through and answers 409 to the other', async () => {
    // The same transfer, spelled two ways, sent twice at once to one account.
    const outcomes = await Promise.allSettled([
      ledger.recordPayment(FIRST, payment({ reference: 'QR-0001' }), 'operator-a'),
      ledger.recordPayment(FIRST, payment({ reference: ' qr-0001 ' }), 'operator-b'),
    ]);
    const lost = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const error = (lost[0] as PromiseRejectedResult).reason as ConflictError;
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.statusCode).toBe(409);
    expect(error.details).toMatchObject({ reason: 'PAYMENT_REFERENCE_DUPLICATE' });
    expect(await count('subscriber_payment', FIRST)).toBe(1);
    expect(await count('subscriber_account_event', FIRST)).toBe(1);
  });

  it('holds across accounts: the same reference cannot be spent on two customers at once', async () => {
    const outcomes = await Promise.allSettled([
      ledger.recordPayment(FIRST, payment({ reference: 'QR-0002' }), 'operator'),
      ledger.recordPayment(SECOND, payment({ reference: 'QR-0002' }), 'operator'),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const total = (await count('subscriber_payment', FIRST)) + (await count('subscriber_payment', SECOND));
    expect(total).toBe(1);
  });

  it('refuses the same reference again after the first call finished', async () => {
    await ledger.recordPayment(FIRST, payment(), 'operator');
    await expect(ledger.recordPayment(FIRST, payment(), 'operator')).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(await count('subscriber_payment', FIRST)).toBe(1);
  });

  it('adds the period the plan buys to the later of paid_until and today', async () => {
    const result = await ledger.recordPayment(FIRST, payment(), 'operator');
    const today = laPazDay(new Date());
    expect(result?.account.status).toBe('ACTIVE');
    expect(result?.account.paid_until?.toISOString()).toBe(
      endOfLaPazDay(addMonths(today, 1)).toISOString(),
    );
    const second = await ledger.recordPayment(FIRST, payment({ reference: 'QR-0003' }), 'operator');
    expect(second?.account.paid_until?.toISOString()).toBe(
      endOfLaPazDay(addMonths(addMonths(today, 1), 1)).toISOString(),
    );
  });

  it('recomputes paid_until from the ledger when a payment is reversed, and only once', async () => {
    const today = laPazDay(new Date());
    const first = await ledger.recordPayment(FIRST, payment({ reference: 'QR-0004' }), 'operator');
    const second = await ledger.recordPayment(
      FIRST,
      payment({ reference: 'QR-0005', coversUntil: addMonths(today, 6), reason: 'adelanto' }),
      'operator',
    );
    expect((await stateOf(FIRST)).paid_until?.toISOString()).toBe(
      endOfLaPazDay(addMonths(today, 6)).toISOString(),
    );

    const voided = await ledger.voidPayment(
      FIRST,
      second!.payment.subscriber_payment_id,
      'monto mal tecleado',
      'operator',
    );
    expect(voided.outcome).toBe('VOIDED');
    expect((await stateOf(FIRST)).paid_until?.toISOString()).toBe(
      first!.account.paid_until?.toISOString(),
    );
    expect((await stateOf(FIRST)).status).toBe('ACTIVE');

    const again = await ledger.voidPayment(
      FIRST,
      second!.payment.subscriber_payment_id,
      'otra vez',
      'operator',
    );
    expect(again.outcome).toBe('ALREADY_VOIDED');

    // Reversing the last payment that stands leaves the account as it was before paying.
    await ledger.voidPayment(FIRST, first!.payment.subscriber_payment_id, 'devuelto', 'operator');
    expect(await stateOf(FIRST)).toMatchObject({ status: 'PENDING', paid_until: null });
    // The ledger kept all four rows; nothing was updated or deleted.
    expect(await count('subscriber_payment', FIRST)).toBe(4);
    expect(await count('subscriber_account_event', FIRST)).toBe(4);
  });

  it('does not reactivate a suspended or cancelled account, and records the days anyway', async () => {
    await openAccount('71000000-0000-4000-8000-000000000003', 'rosa@example.org', 'SUSPENDED');
    const result = await ledger.recordPayment(
      '71000000-0000-4000-8000-000000000003',
      payment({ reference: 'QR-0006' }),
      'operator',
    );
    expect(result?.accountNotReactivated).toBe(true);
    expect(result?.account.status).toBe('SUSPENDED');
    expect(result?.account.paid_until).not.toBeNull();
  });

  it('keeps a cancelled account cancelled by PATCH until a payment is recorded after the cancellation', async () => {
    await ledger.recordPayment(FIRST, payment({ reference: 'QR-0007' }), 'operator');
    await register.update(FIRST, { status: 'CANCELLED' }, 'operator');
    await expect(register.update(FIRST, { status: 'ACTIVE' }, 'operator')).rejects.toMatchObject({
      details: { reason: 'PAYMENT_REQUIRED' },
    });
    await ledger.recordPayment(FIRST, payment({ reference: 'QR-0008' }), 'operator');
    const back = await register.update(FIRST, { status: 'ACTIVE', reason: 'pagó' }, 'operator');
    expect(back?.status).toBe('ACTIVE');
  });

  it('leaves no payment and no history when the amount is refused', async () => {
    await expect(
      ledger.recordPayment(FIRST, payment({ amountBob: 0.01, reference: 'QR-0009' }), 'operator'),
    ).rejects.toMatchObject({ details: { reason: 'PAYMENT_AMOUNT_MISMATCH' } });
    expect(await count('subscriber_payment', FIRST)).toBe(0);
    expect(await count('subscriber_account_event', FIRST)).toBe(0);
    expect(await stateOf(FIRST)).toMatchObject({ status: 'PENDING', paid_until: null });
  });

  it('is enforced by the table itself, not only by the API', async () => {
    const insert = (kind: string, amount: string, reverses: string | null, reason: string | null) =>
      database.query(
        `INSERT INTO operations.subscriber_payment
           (subscriber_account_id, amount_bob, covers_until, reference, reference_key, recorded_by,
            kind, reverses_payment_id, reason)
         VALUES (:id, :amount, '2027-01-01', 'x', :key, 'sql', :kind, :reverses, :reason)`,
        {
          replacements: {
            id: FIRST,
            amount,
            kind,
            reverses,
            reason,
            key: `key-${Math.random()}`,
          },
        },
      );
    // A payment is positive, a reversal negative and linked, with a reason.
    await expect(insert('PAYMENT', '-5.00', null, null)).rejects.toThrow();
    await expect(insert('REVERSAL', '-5.00', null, 'sin enlace')).rejects.toThrow();
    // A payment without a reference key is refused (the rule is NOT VALID: new rows only).
    await expect(
      database.query(
        `INSERT INTO operations.subscriber_payment
           (subscriber_account_id, amount_bob, covers_until, recorded_by)
         VALUES (:id, 10, '2027-01-01', 'sql')`,
        { replacements: { id: FIRST } },
      ),
    ).rejects.toThrow();
  });
});
