import { QueryTypes, type Sequelize } from 'sequelize';
import { down, up } from '../../src/database/migrations/0110-trace-and-reverse-subscriber-payments';
import { SubscriberPaymentRepository } from '../../src/modules/admin/subscriber-payment.repository';
import { describeIntegration } from './database.harness';
import {
  FIRST,
  connections,
  emptyTheRegister,
  openAccount,
  payment,
  violationOf,
} from './subscriber-ledger.harness';

/**
 * Migration 0110 against a real PostgreSQL: rolling it back with and without
 * the guard, and what applying it does to a payment recorded before it existed.
 *
 * It takes 0110 off the disposable database and puts it back, so it runs
 * `down()` and `up()` itself; every test ends with the migration applied. As
 * everywhere in these suites the connection is the migrator, and `up()` needs
 * the runtime roles (it refuses to run without `backend_writer` under
 * NODE_ENV=test).
 */
describeIntegration('migration 0110: rolling back and applying over earlier rows', () => {
  let migrator: Sequelize;
  let database: Sequelize;
  let ledger: SubscriberPaymentRepository;
  const migration = () => ({ context: { sequelize: migrator } });
  const saved = process.env.SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED;

  beforeAll(() => {
    const open = connections();
    migrator = open.migrator;
    database = open.writer;
    ledger = new SubscriberPaymentRepository(database);
  });

  afterAll(async () => {
    await database.close();
    if (database !== migrator) await migrator.close();
  });

  async function isApplied(): Promise<boolean> {
    const [row] = await migrator.query<{ applied: boolean }>(
      `SELECT to_regclass('operations.subscriber_reference_claim') IS NOT NULL AS applied`,
      { type: QueryTypes.SELECT },
    );
    return row!.applied;
  }

  async function columns(): Promise<string[]> {
    const rows = await migrator.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'operations' AND table_name = 'subscriber_payment'`,
      { type: QueryTypes.SELECT },
    );
    return rows.map((row) => row.column_name);
  }

  beforeEach(async () => {
    delete process.env.SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED;
    if (!(await isApplied())) await up(migration());
    await emptyTheRegister(migrator);
    await openAccount(migrator, FIRST, 'ana@example.org', 'ACTIVE');
  });

  afterEach(async () => {
    if (saved === undefined) delete process.env.SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED;
    else process.env.SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED = saved;
    if (!(await isApplied())) await up(migration());
  });

  it('rolls back with no guard when nothing was recorded under its rules, and applies again', async () => {
    await down(migration());
    expect(await isApplied()).toBe(false);
    for (const column of ['kind', 'reference_key', 'payment_method', 'previous_status']) {
      expect(await columns()).not.toContain(column);
    }
    await up(migration());
    expect(await isApplied()).toBe(true);
    expect(await columns()).toEqual(
      expect.arrayContaining(['kind', 'reference_key', 'payment_method', 'previous_status']),
    );
  });

  it('refuses to roll back over a payment, a reversal or a history entry unless the guard says yes', async () => {
    const paid = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000001' }), 'operator');
    const paidId = paid!.payment.subscriber_payment_id;
    await expect(down(migration())).rejects.toThrow(/Refusing to roll back 0110/u);
    expect(await isApplied()).toBe(true);

    await ledger.voidPayment(FIRST, paidId, 'monto mal tecleado', 'operator');
    await expect(down(migration())).rejects.toThrow(/1 payment reversal\(s\)/u);
    expect(await isApplied()).toBe(true);
    expect(await columns()).toContain('kind');
  });

  it('rolls back over traced rows once confirmed, deleting the reversals and keeping the payments', async () => {
    const paid = await ledger.recordPayment(FIRST, payment({ reference: 'QR-000002' }), 'operator');
    await ledger.voidPayment(FIRST, paid!.payment.subscriber_payment_id, 'monto mal', 'operator');
    process.env.SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED = 'yes';
    await down(migration());
    expect(await isApplied()).toBe(false);
    const [row] = await migrator.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM operations.subscriber_payment',
      { type: QueryTypes.SELECT },
    );
    expect(row?.total).toBe(1);
    // The check of the old shape is back: a negative amount is refused again.
    expect(
      await violationOf(
        migrator.query(
          `INSERT INTO operations.subscriber_payment (subscriber_account_id, amount_bob, covers_until, recorded_by)
           VALUES (:id, -5, '2027-01-01', 'sql')`,
          { replacements: { id: FIRST } },
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_amount' });
  });

  describe('over a payment recorded before 0110', () => {
    async function legacyPayment(): Promise<void> {
      await down(migration());
      await migrator.query(
        `INSERT INTO operations.subscriber_payment
           (subscriber_account_id, amount_bob, covers_until, reference, recorded_by)
         VALUES (:id, 350, '2027-01-31', NULL, 'operator-viejo')`,
        { replacements: { id: FIRST } },
      );
      await migrator.query(
        `UPDATE operations.subscriber_account SET paid_until = '2027-02-01T03:59:59Z' WHERE subscriber_account_id = :id`,
        { replacements: { id: FIRST } },
      );
    }

    it('applies without rewriting it: it has no reference, plan, method or snapshot', async () => {
      await legacyPayment();
      await up(migration());
      const [row] = await migrator.query<Record<string, unknown>>(
        `SELECT kind, reference, reference_key, payment_method, plan_code, previous_status,
                coverage_overridden, reverses_payment_id
           FROM operations.subscriber_payment`,
        { type: QueryTypes.SELECT },
      );
      expect(row).toEqual({
        kind: 'PAYMENT',
        reference: null,
        reference_key: null,
        payment_method: null,
        plan_code: null,
        previous_status: null,
        coverage_overridden: false,
        reverses_payment_id: null,
      });
      // The «reference required» rule applies to new rows only.
      expect(
        await violationOf(
          migrator.query(
            `INSERT INTO operations.subscriber_payment (subscriber_account_id, amount_bob, covers_until, recorded_by)
             VALUES (:id, 5, '2027-01-01', 'sql')`,
            { replacements: { id: FIRST } },
          ),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_reference_required' });
    });

    it('is not reversed by guessing the state it replaced: nothing changes', async () => {
      await legacyPayment();
      await up(migration());
      const [legacy] = await migrator.query<{ id: string }>(
        'SELECT subscriber_payment_id::text AS id FROM operations.subscriber_payment',
        { type: QueryTypes.SELECT },
      );
      await expect(
        ledger.voidPayment(FIRST, legacy!.id, 'monto mal tecleado', 'operator'),
      ).resolves.toEqual({ outcome: 'PREDATES_SNAPSHOT' });
      const [after] = await migrator.query<{ status: string; paid_until: Date | null }>(
        `SELECT status, paid_until FROM operations.subscriber_account WHERE subscriber_account_id = :id`,
        { type: QueryTypes.SELECT, replacements: { id: FIRST } },
      );
      expect(after).toMatchObject({ status: 'ACTIVE' });
      expect(after?.paid_until?.toISOString()).toBe('2027-02-01T03:59:59.000Z');
    });

    it('rolls back again with no guard, because it holds nothing the old shape cannot', async () => {
      await legacyPayment();
      await up(migration());
      await down(migration());
      expect(await isApplied()).toBe(false);
      const [row] = await migrator.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM operations.subscriber_payment',
        { type: QueryTypes.SELECT },
      );
      expect(row?.total).toBe(1);
    });
  });
});
