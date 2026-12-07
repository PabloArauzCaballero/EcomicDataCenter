import { QueryTypes, Sequelize } from 'sequelize';
import { LIST_PRICES_BOB } from '../../src/modules/admin/subscription-prices';
import type { Payment } from '../../src/modules/admin/subscription.schemas';
import { INTEGRATION_DATABASE_URL, createIntegrationDatabase } from './database.harness';

/**
 * Shared pieces of the subscriber-ledger integration specs.
 *
 * Two connections, because the point is to run the API's code as the role the
 * API really has. `migrator` (INTEGRATION_DATABASE_URL, the owner of the tables)
 * prepares and inspects: it truncates, opens accounts and reads state. `writer`
 * is `backend_writer` and runs the repositories, so a statement the writer may
 * not run fails here as it would in production. The writer URL is taken from
 * `INTEGRATION_WRITER_DATABASE_URL`, or from `DATABASE_WRITER_URL` only when it
 * names the same server and database as the integration URL; without either,
 * `writer` is null and the specs that need the role are skipped.
 */
export const ANALISTA_MONTHLY = LIST_PRICES_BOB.analista.MONTHLY;

export const FIRST = '71000000-0000-4000-8000-000000000001';
export const SECOND = '71000000-0000-4000-8000-000000000002';

export function writerUrl(): string | null {
  const explicit = process.env.INTEGRATION_WRITER_DATABASE_URL;
  if (explicit) return explicit;
  const ambient = process.env.DATABASE_WRITER_URL;
  if (!ambient || !INTEGRATION_DATABASE_URL) return null;
  const left = new URL(ambient);
  const right = new URL(INTEGRATION_DATABASE_URL);
  return left.host === right.host && left.pathname === right.pathname ? ambient : null;
}

export const hasWriter = writerUrl() !== null;

export function createWriterDatabase(): Sequelize | null {
  const url = writerUrl();
  if (!url) return null;
  return new Sequelize(url, {
    dialect: 'postgres',
    logging: false,
    pool: { max: 5, min: 0, idle: 1_000, acquire: 10_000 },
  });
}

/** The connection the repositories run on: the writer, or the migrator when there is none. */
export function connections(): { migrator: Sequelize; writer: Sequelize; asWriter: boolean } {
  const migrator = createIntegrationDatabase();
  const writer = createWriterDatabase();
  return { migrator, writer: writer ?? migrator, asWriter: writer !== null };
}

export const payment = (over: Partial<Payment> = {}): Payment => ({
  amountBob: ANALISTA_MONTHLY,
  reference: 'QR-000001',
  method: 'YAPE',
  confirmAmountMismatch: false,
  ...over,
});

export interface AccountState {
  readonly status: string;
  readonly paid_until: Date | null;
}

export async function openAccount(
  database: Sequelize,
  id: string,
  email: string,
  status = 'PENDING',
  plan = 'analista',
): Promise<void> {
  await database.query(
    `INSERT INTO operations.subscriber_account
       (subscriber_account_id, email, full_name, plan_code, billing_period, status)
     VALUES (:id, :email, 'Ana Quispe', :plan, 'MONTHLY', :status)`,
    { replacements: { id, email, status, plan } },
  );
}

export async function stateOf(database: Sequelize, id: string): Promise<AccountState> {
  const [row] = await database.query<AccountState>(
    `SELECT status, paid_until FROM operations.subscriber_account WHERE subscriber_account_id = :id`,
    { type: QueryTypes.SELECT, replacements: { id } },
  );
  return row!;
}

export async function count(database: Sequelize, table: string, id: string): Promise<number> {
  const [row] = await database.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM operations.${table} WHERE subscriber_account_id = :id`,
    { type: QueryTypes.SELECT, replacements: { id } },
  );
  return row!.total;
}

export async function countClaims(database: Sequelize): Promise<number> {
  const [row] = await database.query<{ total: number }>(
    'SELECT count(*)::int AS total FROM operations.subscriber_reference_claim',
    { type: QueryTypes.SELECT },
  );
  return row!.total;
}

export async function emptyTheRegister(database: Sequelize): Promise<void> {
  await database.query(`
    TRUNCATE TABLE operations.subscriber_reference_claim, operations.subscriber_account_event,
                   operations.subscriber_payment, operations.subscriber_account CASCADE`);
}

export interface PgViolation {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
}

/**
 * Runs a statement that must be refused and returns what PostgreSQL said: the
 * SQLSTATE and the name of the constraint, so a test asserts which rule fired
 * and not merely that something threw.
 */
export async function violationOf(work: Promise<unknown>): Promise<PgViolation> {
  try {
    await work;
  } catch (error) {
    const carrier = error as { parent?: unknown; original?: unknown };
    const pg = (carrier.parent ?? carrier.original ?? {}) as { code?: string; constraint?: string };
    return { code: pg.code, constraint: pg.constraint };
  }
  throw new Error('Expected the statement to be refused');
}

/** Inserts a ledger row as the table owner, bypassing the API; returns its id. */
export async function insertRow(
  database: Sequelize,
  row: {
    readonly account: string;
    readonly amount: string;
    readonly kind?: 'PAYMENT' | 'REVERSAL';
    readonly reverses?: string | null;
    readonly key?: string | null;
    readonly reason?: string | null;
    readonly method?: string | null;
    readonly planCode?: string | null;
  },
): Promise<string> {
  const [inserted] = await database.query<{ id: string }>(
    `INSERT INTO operations.subscriber_payment
       (subscriber_account_id, amount_bob, covers_until, reference, reference_key, recorded_by,
        kind, reverses_payment_id, reason, payment_method, plan_code)
     VALUES (:account, :amount, '2027-01-01', 'raw', :key, 'sql', :kind, :reverses, :reason,
             :method, :planCode)
     RETURNING subscriber_payment_id::text AS id`,
    {
      type: QueryTypes.SELECT,
      replacements: {
        account: row.account,
        amount: row.amount,
        kind: row.kind ?? 'PAYMENT',
        reverses: row.reverses ?? null,
        key: row.key === undefined ? `raw${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}` : row.key,
        reason: row.reason ?? null,
        method: row.method ?? null,
        planCode: row.planCode ?? null,
      },
    },
  );
  return inserted!.id;
}
