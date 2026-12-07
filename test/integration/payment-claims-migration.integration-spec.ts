import { QueryTypes, type Sequelize } from 'sequelize';
import {
  down,
  up,
} from '../../src/database/migrations/0111-record-subscriber-payment-claims';
import { describeIntegration } from './database.harness';
import { claimInput, claimServices, countClaimsWhere } from './payment-claims.harness';
import { FIRST, connections, emptyTheRegister, openAccount } from './subscriber-ledger.harness';

/**
 * Migration 0111 against a real PostgreSQL: rolling it back with and without the
 * guard, and applying it again. It takes 0111 off the disposable database and
 * puts it back, so every test ends with the migration applied. `up()` needs the
 * runtime roles (it refuses to run without `backend_writer` under NODE_ENV=test).
 */
describeIntegration('migration 0111: rolling back and applying again', () => {
  let migrator: Sequelize;
  let database: Sequelize;
  let services: ReturnType<typeof claimServices>;
  const migration = () => ({ context: { sequelize: migrator } });
  const saved = process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED;

  beforeAll(() => {
    const open = connections();
    migrator = open.migrator;
    database = open.writer;
    services = claimServices(database);
  });

  afterAll(async () => {
    await database.close();
    if (database !== migrator) await migrator.close();
  });

  async function isApplied(): Promise<boolean> {
    const [row] = await migrator.query<{ applied: boolean }>(
      `SELECT to_regclass('operations.subscriber_payment_claim') IS NOT NULL AS applied`,
      { type: QueryTypes.SELECT },
    );
    return row!.applied;
  }

  beforeEach(async () => {
    delete process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED;
    if (!(await isApplied())) await up(migration());
    await emptyTheRegister(migrator);
    await openAccount(migrator, FIRST, 'ana@example.org');
  });

  afterEach(async () => {
    if (saved === undefined) delete process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED;
    else process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED = saved;
    if (!(await isApplied())) await up(migration());
  });

  it('rolls back with no guard when no claim was filed, leaves the payment tables alone, and applies again', async () => {
    await down(migration());
    expect(await isApplied()).toBe(false);
    const [still] = await migrator.query<{ present: boolean }>(
      `SELECT to_regclass('operations.subscriber_payment') IS NOT NULL
          AND to_regclass('operations.subscriber_reference_claim') IS NOT NULL AS present`,
      { type: QueryTypes.SELECT },
    );
    expect(still?.present).toBe(true);
    const [trigger] = await migrator.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM pg_proc WHERE proname = 'enforce_subscriber_payment_claim'`,
      { type: QueryTypes.SELECT },
    );
    expect(trigger?.total).toBe(0);
    await up(migration());
    expect(await isApplied()).toBe(true);
  });

  it('revokes, when rolled back, the reader’s access to the two columns it was given, and grants it again', async () => {
    const readerCan = async () => {
      const [row] = await migrator.query<{ ids: boolean; inquiry: boolean; email: boolean }>(
        `SELECT has_column_privilege('backend_reader', 'operations.subscriber_account', 'subscriber_account_id', 'SELECT') AS ids,
                has_column_privilege('backend_reader', 'operations.subscriber_account', 'service_inquiry_id', 'SELECT') AS inquiry,
                has_column_privilege('backend_reader', 'operations.subscriber_account', 'email', 'SELECT') AS email`,
        { type: QueryTypes.SELECT },
      );
      return row;
    };
    expect(await readerCan()).toEqual({ ids: true, inquiry: true, email: false });
    await down(migration());
    expect(await readerCan()).toEqual({ ids: false, inquiry: false, email: false });
    await up(migration());
    expect(await readerCan()).toEqual({ ids: true, inquiry: true, email: false });
  });

  it('refuses to roll back over a claim unless the guard says yes, and then drops it', async () => {
    await services.claims.create(claimInput({ subscriberAccountId: FIRST }));
    await expect(down(migration())).rejects.toThrow(/Refusing to roll back 0111.*1 payment claim/su);
    expect(await isApplied()).toBe(true);
    expect(await countClaimsWhere(migrator)).toBe(1);

    process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED = 'yes';
    await down(migration());
    expect(await isApplied()).toBe(false);
    await up(migration());
    expect(await countClaimsWhere(migrator)).toBe(0);
  });

  it('is not rolled back by a guard value that is not exactly yes', async () => {
    await services.claims.create(claimInput({ subscriberAccountId: FIRST }));
    process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED = 'true';
    await expect(down(migration())).rejects.toThrow(/Refusing to roll back 0111/u);
    expect(await isApplied()).toBe(true);
  });

  it('leaves the payments a claim verified in the ledger when it is rolled back', async () => {
    const claim = await services.claims.create(claimInput({ subscriberAccountId: FIRST }));
    await services.resolution.verify(
      claim.subscriber_payment_claim_id,
      { method: 'YAPE', confirmAmountMismatch: false },
      'operator',
    );
    process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED = 'yes';
    await down(migration());
    const [ledger] = await migrator.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM operations.subscriber_payment',
      { type: QueryTypes.SELECT },
    );
    expect(ledger?.total).toBe(1);
  });

  it('does not stop at a database that never had the table: rolling back twice is quiet', async () => {
    await down(migration());
    await expect(down(migration())).resolves.toBeUndefined();
  });
});
