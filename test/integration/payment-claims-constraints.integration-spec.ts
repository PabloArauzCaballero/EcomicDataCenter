import { QueryTypes, Sequelize } from 'sequelize';
import { describeIntegration } from './database.harness';
import {
  ORDER_ONE,
  ORDER_TWO,
  claimInput,
  claimServices,
  claimState,
  insertClaim,
  rejection,
  verification,
} from './payment-claims.harness';
import {
  FIRST,
  SECOND,
  connections,
  createWriterDatabase,
  emptyTheRegister,
  hasWriter,
  openAccount,
  payment,
  violationOf,
} from './subscriber-ledger.harness';

/**
 * What the table of payment claims refuses by itself, whoever writes, and what
 * the role the API runs as may and may not do to it. Each case names the
 * constraint that must fire (a bare «it threw» also passes for a typo). The
 * permission cases run as `backend_writer` and are skipped without a writer.
 */
const itAsWriter = hasWriter ? it : it.skip;

describeIntegration('the rules of the payment claims, enforced by the table', () => {
  let migrator: Sequelize;
  let database: Sequelize;
  let writerOnly: Sequelize | null;
  let services: ReturnType<typeof claimServices>;

  beforeAll(() => {
    const open = connections();
    migrator = open.migrator;
    database = open.writer;
    writerOnly = createWriterDatabase();
    services = claimServices(database);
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

  describe('what a row must look like', () => {
    it('refuses a code, plan, period, price, number or key that is not valid', async () => {
      const insert = (set: string) =>
        migrator.query(
          `INSERT INTO operations.subscriber_payment_claim
             (order_code, plan_code, billing_period, list_price_bob, operation_number, operation_key,
              origin_key)
           VALUES (${set}, '203.0.113.0/24')`,
        );
      const valid = ["'DB-7K2M-9QXA'", "'analista'", "'MONTHLY'", '150', "'1234 5678'", "'12345678'"];
      const withValue = (index: number, value: string) =>
        valid.map((part, at) => (at === index ? value : part)).join(', ');

      expect(await refused(insert(withValue(0, "'7K2M-9QXA'")))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_order_code',
      });
      expect(await refused(insert(withValue(1, "'gratis'")))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_plan_code',
      });
      expect(await refused(insert(withValue(2, "'WEEKLY'")))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_billing_period',
      });
      expect(await refused(insert(withValue(3, '0')))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_list_price',
      });
      expect(await refused(insert(withValue(4, "'12'")))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_operation_number',
      });
      expect(await refused(insert(withValue(5, "'AB12'")))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_operation_key',
      });
      expect(await refused(insert(withValue(5, "'ab-12-34-56'")))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_operation_key',
      });
      await insert(valid.join(', '));
    });

    it('refuses a claim that is not filed OPEN, even from SQL', async () => {
      expect(await refused(insertClaim(migrator, { status: 'VERIFIED' }))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_filed_open',
      });
      expect(await refused(insertClaim(migrator, { status: 'REJECTED' }))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_filed_open',
      });
      expect(await refused(insertClaim(migrator, { status: 'PAID' }))).toMatchObject({
        code: '23514',
      });
    });

    it('allows one OPEN claim per order and a second one once the first is resolved', async () => {
      const first = await insertClaim(migrator, { orderCode: ORDER_ONE });
      expect(await refused(insertClaim(migrator, { orderCode: ORDER_ONE }))).toEqual({
        code: '23505',
        constraint: 'uq_subscriber_payment_claim_open_order',
      });
      await insertClaim(migrator, { orderCode: ORDER_TWO });
      await migrator.query(
        `UPDATE operations.subscriber_payment_claim
            SET status = 'REJECTED', rejection_reason = 'no llegó el pago', resolved_at = now(),
                resolved_by = 'sql'
          WHERE subscriber_payment_claim_id = :first`,
        { replacements: { first } },
      );
      await insertClaim(migrator, { orderCode: ORDER_ONE });
    });
  });

  describe('how a claim is resolved', () => {
    it('ties the status to its resolution columns', async () => {
      const claim = await insertClaim(migrator);
      const resolve = (set: string) =>
        migrator.query(
          `UPDATE operations.subscriber_payment_claim SET ${set} WHERE subscriber_payment_claim_id = :claim`,
          { replacements: { claim } },
        );
      // Rejected without a reason, or with a reason that is too short.
      expect(
        await refused(resolve("status = 'REJECTED', resolved_at = now(), resolved_by = 'sql'")),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_claim_resolution' });
      expect(
        await refused(
          resolve(
            "status = 'REJECTED', rejection_reason = 'no', resolved_at = now(), resolved_by = 'sql'",
          ),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_claim_resolution' });
      // Verified with no payment: the trigger refuses it before the CHECK is looked at.
      expect(
        await refused(resolve("status = 'VERIFIED', resolved_at = now(), resolved_by = 'sql'")),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_claim_payment_of_account' });
      // A resolution column on a claim still OPEN.
      expect(await refused(resolve("resolved_by = 'sql'"))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_resolution',
      });
    });

    it('never changes a claim once it is resolved, not even its reason', async () => {
      const claim = await services.claims.create(claimInput());
      const id = claim.subscriber_payment_claim_id;
      await services.resolution.reject(id, rejection(), 'operator');
      for (const set of [
        "rejection_reason = 'otro motivo valido'",
        "status = 'OPEN', rejection_reason = NULL, resolved_at = NULL, resolved_by = NULL",
        "operator_note = 'tarde'",
      ]) {
        expect(
          await refused(
            migrator.query(
              `UPDATE operations.subscriber_payment_claim SET ${set} WHERE subscriber_payment_claim_id = :id`,
              { replacements: { id } },
            ),
          ),
        ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_claim_final' });
      }
      expect((await claimState(migrator, id)).status).toBe('REJECTED');
    });

    it('is verified only by a payment of the claim’s own account', async () => {
      const claim = await services.claims.create(claimInput({ subscriberAccountId: FIRST }));
      const elsewhere = await services.ledger.recordPayment(
        SECOND,
        payment({ reference: 'QR-000031' }),
        'operator',
      );
      const attempt = (paymentId: string | null) =>
        migrator.query(
          `UPDATE operations.subscriber_payment_claim
              SET status = 'VERIFIED', subscriber_payment_id = :paymentId, resolved_at = now(),
                  resolved_by = 'sql'
            WHERE subscriber_payment_claim_id = :id`,
          {
            replacements: { id: claim.subscriber_payment_claim_id, paymentId },
          },
        );
      expect(await refused(attempt(elsewhere!.payment.subscriber_payment_id))).toEqual({
        code: '23514',
        constraint: 'ck_subscriber_payment_claim_payment_of_account',
      });
    });

    it('cannot be verified by a reversal, and a payment verifies at most one claim', async () => {
      const first = await services.claims.create(claimInput({ subscriberAccountId: FIRST }));
      const verified = await services.resolution.verify(
        first.subscriber_payment_claim_id,
        verification(),
        'operator',
      );
      const paymentId = verified.recorded.payment.subscriber_payment_id;
      const second = await services.claims.create(
        claimInput({ orderCode: ORDER_TWO, operationNumber: '8765 4321', subscriberAccountId: FIRST }),
      );
      expect(
        await refused(
          migrator.query(
            `UPDATE operations.subscriber_payment_claim
                SET status = 'VERIFIED', subscriber_payment_id = :paymentId, resolved_at = now(),
                    resolved_by = 'sql'
              WHERE subscriber_payment_claim_id = :id`,
            { replacements: { id: second.subscriber_payment_claim_id, paymentId } },
          ),
        ),
      ).toEqual({ code: '23505', constraint: 'uq_subscriber_payment_claim_payment' });

      const voided = await services.ledger.voidPayment(FIRST, paymentId, 'monto mal tecleado', 'operator');
      if (voided.outcome !== 'VOIDED') throw new Error('the payment should have been reversed');
      expect(
        await refused(
          migrator.query(
            `UPDATE operations.subscriber_payment_claim
                SET status = 'VERIFIED', subscriber_payment_id = :reversal, resolved_at = now(),
                    resolved_by = 'sql'
              WHERE subscriber_payment_claim_id = :id`,
            {
              replacements: {
                id: second.subscriber_payment_claim_id,
                reversal: voided.reversal.subscriber_payment_id,
              },
            },
          ),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_claim_payment_of_account' });
    });

    it('cannot move to another account once it has one', async () => {
      const claim = await services.claims.create(claimInput({ subscriberAccountId: FIRST }));
      expect(
        await refused(
          migrator.query(
            `UPDATE operations.subscriber_payment_claim SET subscriber_account_id = :other
              WHERE subscriber_payment_claim_id = :id`,
            { replacements: { id: claim.subscriber_payment_claim_id, other: SECOND } },
          ),
        ),
      ).toEqual({ code: '23514', constraint: 'ck_subscriber_payment_claim_account_fixed' });
    });
  });

  describe('what the API’s role may do', () => {
    itAsWriter('may insert, read, and update only the columns that carry a resolution', async () => {
      const claim = await services.claims.create(claimInput());
      const id = claim.subscriber_payment_claim_id;
      const allowed = await writerOnly!.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM operations.subscriber_payment_claim',
        { type: QueryTypes.SELECT },
      );
      expect(allowed[0]?.total).toBe(1);

      const forbidden = [
        "UPDATE operations.subscriber_payment_claim SET order_code = 'DB-4HJN-PRT2'",
        'UPDATE operations.subscriber_payment_claim SET list_price_bob = 1',
        "UPDATE operations.subscriber_payment_claim SET plan_code = 'institucional'",
        "UPDATE operations.subscriber_payment_claim SET operation_key = 'abcdefgh'",
        "UPDATE operations.subscriber_payment_claim SET operation_number = 'abcdefgh'",
        'UPDATE operations.subscriber_payment_claim SET claimed_at = now()',
        'UPDATE operations.subscriber_payment_claim SET paid_at = now()',
        'UPDATE operations.subscriber_payment_claim SET duplicate_of_payment_id = NULL',
        'UPDATE operations.subscriber_payment_claim SET duplicate_of_claim_id = NULL',
        'UPDATE operations.subscriber_payment_claim SET service_inquiry_id = NULL',
        'DELETE FROM operations.subscriber_payment_claim',
        'TRUNCATE operations.subscriber_payment_claim',
      ];
      for (const sql of forbidden) {
        expect(await refused(writerOnly!.query(sql))).toMatchObject({ code: '42501' });
      }
      const stored = await claimState(migrator, id);
      expect(stored.status).toBe('OPEN');
      const [intact] = await migrator.query<{ order_code: string; list_price_bob: string }>(
        `SELECT order_code, list_price_bob::text AS list_price_bob
           FROM operations.subscriber_payment_claim`,
        { type: QueryTypes.SELECT },
      );
      expect(intact).toEqual({ order_code: ORDER_ONE, list_price_bob: '150.00' });
    });

    itAsWriter('still resolves a claim: its resolution columns are the ones it may update', async () => {
      const claim = await services.claims.create(claimInput());
      const id = claim.subscriber_payment_claim_id;
      await writerOnly!.query(
        `UPDATE operations.subscriber_payment_claim
            SET status = 'REJECTED', rejection_reason = 'no llegó el pago', resolved_at = now(),
                resolved_by = 'writer'
          WHERE subscriber_payment_claim_id = :id`,
        { replacements: { id } },
      );
      expect(await claimState(migrator, id)).toMatchObject({
        status: 'REJECTED',
        resolved_by: 'writer',
      });
    });

    it('lets the reader role see which inquiry an account belongs to and nothing else of it', async () => {
      const readerUrl = process.env.DATABASE_READER_URL;
      const [grants] = await migrator.query<{ ids: boolean; email: boolean; hash: boolean }>(
        `SELECT has_column_privilege('backend_reader', 'operations.subscriber_account', 'subscriber_account_id', 'SELECT') AS ids,
                has_column_privilege('backend_reader', 'operations.subscriber_account', 'email', 'SELECT') AS email,
                has_column_privilege('backend_reader', 'operations.subscriber_account', 'password_hash', 'SELECT') AS hash`,
        { type: QueryTypes.SELECT },
      );
      expect(grants).toEqual({ ids: true, email: false, hash: false });
      const [inquiry] = await migrator.query<{ granted: boolean }>(
        `SELECT has_column_privilege('backend_reader', 'operations.subscriber_account', 'service_inquiry_id', 'SELECT') AS granted`,
        { type: QueryTypes.SELECT },
      );
      expect(inquiry?.granted).toBe(true);
      if (readerUrl && new URL(readerUrl).pathname === new URL(process.env.INTEGRATION_DATABASE_URL ?? 'x:///').pathname) {
        const reader = new Sequelize(readerUrl, { dialect: 'postgres', logging: false });
        try {
          await reader.query('SELECT subscriber_account_id, service_inquiry_id FROM operations.subscriber_account');
          for (const column of ['email', 'password_hash', 'full_name', 'plan_code']) {
            expect(
              await refused(reader.query(`SELECT ${column} FROM operations.subscriber_account`)),
            ).toMatchObject({ code: '42501' });
          }
          expect(
            await refused(reader.query('SELECT * FROM operations.subscriber_account')),
          ).toMatchObject({ code: '42501' });
          expect(
            await refused(reader.query('SELECT 1 FROM operations.subscriber_payment_claim')),
          ).toMatchObject({ code: '42501' });
        } finally {
          await reader.close();
        }
      }
    });

    itAsWriter('has no right over the claims it does not write: the reader role has none either', async () => {
      const [grants] = await migrator.query<{ reader: boolean; backup: boolean }>(
        `SELECT has_table_privilege('backend_reader', 'operations.subscriber_payment_claim', 'SELECT') AS reader,
                has_table_privilege('backup_operator', 'operations.subscriber_payment_claim', 'SELECT') AS backup`,
        { type: QueryTypes.SELECT },
      );
      expect(grants).toEqual({ reader: false, backup: true });
    });
  });
});
