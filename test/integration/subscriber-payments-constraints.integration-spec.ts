import { QueryTypes, type Sequelize } from 'sequelize';
import { SubscriberPaymentRepository } from '../../src/modules/admin/subscriber-payment.repository';
import { describeIntegration } from './database.harness';
import {
  FIRST,
  SECOND,
  connections,
  createWriterDatabase,
  emptyTheRegister,
  hasWriter,
  insertRow,
  openAccount,
  payment,
  violationOf,
} from './subscriber-ledger.harness';

/**
 * What the tables of the payment ledger refuse by themselves, whoever writes:
 * each case names the constraint that must fire, because a bare «it threw» also
 * passes when the wrong rule, or a typo, did the refusing. The permission
 * cases run as `backend_writer` and are skipped without a writer connection.
 */
const itAsWriter = hasWriter ? it : it.skip;

describeIntegration('the rules of the payment ledger, enforced by the tables', () => {
  let migrator: Sequelize;
  let database: Sequelize;
  let writerOnly: Sequelize | null;
  let ledger: SubscriberPaymentRepository;

  beforeAll(() => {
    const open = connections();
    migrator = open.migrator;
    database = open.writer;
    writerOnly = createWriterDatabase();
    ledger = new SubscriberPaymentRepository(database);
  });

  afterAll(async () => {
    await writerOnly?.close();
    await database.close();
    if (database !== migrator) await migrator.close();
  });

  beforeEach(async () => {
    await emptyTheRegister(migrator);
    await openAccount(migrator, FIRST, 'ana@example.org');
    await openAccount(migrator, SECOND, 'luis@example.org');
  });

  const refused = (work: Promise<unknown>) => violationOf(work);

  it('refuses a payment that is not positive', async () => {
    expect(await refused(insertRow(migrator, { account: FIRST, amount: '-5.00' }))).toEqual({
      code: '23514',
      constraint: 'ck_subscriber_payment_kind_amount',
    });
    expect(await refused(insertRow(migrator, { account: FIRST, amount: '0.00' }))).toEqual({
      code: '23514',
      constraint: 'ck_subscriber_payment_kind_amount',
    });
  });

  it('refuses a payment without a usable reference key, and an unknown method or plan', async () => {
    expect(await refused(insertRow(migrator, { account: FIRST, amount: '5', key: null }))).toEqual({
      code: '23514',
      constraint: 'ck_subscriber_payment_reference_required',
    });
    expect(await refused(insertRow(migrator, { account: FIRST, amount: '5', key: 'ab12' }))).toEqual({
      code: '23514',
      constraint: 'ck_subscriber_payment_reference_key_length',
    });
    expect(
      await refused(insertRow(migrator, { account: FIRST, amount: '5', method: 'TRANSFERENCIA' })),
    ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_method' });
    expect(
      await refused(insertRow(migrator, { account: FIRST, amount: '5', planCode: 'gratis' })),
    ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_plan_code' });
    // YAPE, and no method at all (a row from before the column), are both fine.
    await insertRow(migrator, { account: FIRST, amount: '5', method: 'YAPE' });
    await insertRow(migrator, { account: FIRST, amount: '5', method: null });
  });

  describe('a reversal', () => {
    async function recordedPayment(account = FIRST, reference = 'QR-000001') {
      const result = await ledger.recordPayment(account, payment({ reference }), 'operator');
      return result!.payment.subscriber_payment_id;
    }

    it('must name an existing payment', async () => {
      expect(
        await refused(
          insertRow(migrator, { account: FIRST, amount: '-5', kind: 'REVERSAL', reason: 'sin enlace', key: null }),
        ),
      ).toEqual({ code: '23503', constraint: 'ck_subscriber_payment_reversal_exists' });
    });

    it('cannot reverse another reversal', async () => {
      const paid = await recordedPayment();
      const voided = await ledger.voidPayment(FIRST, paid, 'monto mal', 'operator');
      if (voided.outcome !== 'VOIDED') throw new Error('the payment should have been reversed');
      expect(
        await refused(
          insertRow(migrator, {
            account: FIRST,
            amount: '150.00',
            kind: 'REVERSAL',
            reverses: voided.reversal.subscriber_payment_id,
            reason: 'deshacer',
            key: null,
          }),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_reversal_of_payment' });
    });

    it('cannot belong to another account than the payment it cancels', async () => {
      const paid = await recordedPayment();
      expect(
        await refused(
          insertRow(migrator, {
            account: SECOND,
            amount: '-150.00',
            kind: 'REVERSAL',
            reverses: paid,
            reason: 'cuenta ajena',
            key: null,
          }),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_reversal_same_account' });
    });

    it('must carry the opposite amount', async () => {
      const paid = await recordedPayment();
      for (const amount of ['-1.00', '-149.99', '-300.00']) {
        expect(
          await refused(
            insertRow(migrator, {
              account: FIRST,
              amount,
              kind: 'REVERSAL',
              reverses: paid,
              reason: 'otro monto',
              key: null,
            }),
          ),
        ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_reversal_amount' });
      }
    });

    it('needs a reason, and exists at most once per payment', async () => {
      const paid = await recordedPayment();
      expect(
        await refused(
          insertRow(migrator, { account: FIRST, amount: '-150.00', kind: 'REVERSAL', reverses: paid, key: null }),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_kind_amount' });
      await insertRow(migrator, {
        account: FIRST,
        amount: '-150.00',
        kind: 'REVERSAL',
        reverses: paid,
        reason: 'primera vez',
        key: null,
      });
      expect(
        await refused(
          insertRow(migrator, {
            account: FIRST,
            amount: '-150.00',
            kind: 'REVERSAL',
            reverses: paid,
            reason: 'segunda vez',
            key: null,
          }),
        ),
      ).toEqual({ code: '23505', constraint: 'uq_subscriber_payment_reverses_payment_id' });
    });
  });

  it('holds a reference once among the payments that stand, and refuses a key that is too short', async () => {
    await ledger.recordPayment(FIRST, payment({ reference: 'QR-000002' }), 'operator');
    // A payment that holds no claim yet, so only the key can collide.
    const unclaimed = await insertRow(migrator, { account: FIRST, amount: '5' });
    const claim = (key: string) =>
      migrator.query(
        `INSERT INTO operations.subscriber_reference_claim
           (reference_key, subscriber_payment_id, subscriber_account_id)
         VALUES (:key, :payment, :account)`,
        { replacements: { key, payment: unclaimed, account: FIRST } },
      );
    expect(await refused(claim('qr000002'))).toEqual({
      code: '23505',
      constraint: 'subscriber_reference_claim_pkey',
    });
    expect(await refused(claim('qr1'))).toEqual({
      code: '23514',
      constraint: 'ck_subscriber_reference_claim_key_length',
    });
  });

  it('refuses a history entry of a kind it does not know, and a negative usage counter', async () => {
    expect(
      await refused(
        migrator.query(
          `INSERT INTO operations.subscriber_account_event
             (subscriber_account_id, kind, new_value, actor)
           VALUES (:id, 'DELETED', '{}'::jsonb, 'sql')`,
          { replacements: { id: FIRST } },
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'ck_subscriber_account_event_kind' });
    expect(
      await refused(
        migrator.query(
          `INSERT INTO operations.subscriber_usage (subscriber_account_id, period_month, usage_kind, used)
           VALUES (:id, '2026-12-01', 'API', -1)`,
          { replacements: { id: FIRST } },
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'ck_subscriber_usage_used' });
  });

  it('takes the history timestamp from the clock, not from the start of the transaction', async () => {
    const [row] = await migrator.transaction(async (transaction) => {
      await migrator.query('SELECT pg_sleep(0.05)', { transaction });
      return migrator.query<{ later: boolean }>(
        `WITH inserted AS (
           INSERT INTO operations.subscriber_account_event
             (subscriber_account_id, kind, new_value, actor)
           VALUES (:id, 'STATUS_CHANGED', '{}'::jsonb, 'sql')
           RETURNING occurred_at)
         SELECT occurred_at > now() AS later FROM inserted`,
        { type: QueryTypes.SELECT, transaction, replacements: { id: FIRST } },
      );
    });
    expect(row?.later).toBe(true);
  });

  describe('the writer role', () => {
    it('is granted what the ledger needs and nothing that rewrites it', async () => {
      const privilege = async (table: string, kind: string): Promise<boolean> => {
        const [row] = await migrator.query<{ granted: boolean }>(
          `SELECT has_table_privilege('backend_writer', :table, :kind) AS granted`,
          { type: QueryTypes.SELECT, replacements: { table: `operations.${table}`, kind } },
        );
        return row!.granted;
      };
      for (const table of ['subscriber_payment', 'subscriber_account_event']) {
        expect(await privilege(table, 'SELECT')).toBe(true);
        expect(await privilege(table, 'INSERT')).toBe(true);
        for (const kind of ['UPDATE', 'DELETE', 'TRUNCATE']) {
          expect(await privilege(table, kind)).toBe(false);
        }
      }
      for (const kind of ['SELECT', 'INSERT', 'DELETE']) {
        expect(await privilege('subscriber_reference_claim', kind)).toBe(true);
      }
      for (const kind of ['UPDATE', 'TRUNCATE']) {
        expect(await privilege('subscriber_reference_claim', kind)).toBe(false);
      }
    });

    itAsWriter('gets permission denied when it tries to rewrite the ledger or the history', async () => {
      await ledger.recordPayment(FIRST, payment({ reference: 'QR-000003' }), 'operator');
      const attempts = [
        'UPDATE operations.subscriber_payment SET amount_bob = 1',
        'DELETE FROM operations.subscriber_payment',
        'TRUNCATE operations.subscriber_payment',
        "UPDATE operations.subscriber_account_event SET actor = 'x'",
        'DELETE FROM operations.subscriber_account_event',
        "UPDATE operations.subscriber_reference_claim SET reference_key = 'abcdefgh'",
      ];
      for (const sql of attempts) {
        expect(await refused(database.query(sql))).toMatchObject({ code: '42501' });
      }
      const [still] = await migrator.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM operations.subscriber_payment',
        { type: QueryTypes.SELECT },
      );
      expect(still?.total).toBe(1);
    });
  });
});
