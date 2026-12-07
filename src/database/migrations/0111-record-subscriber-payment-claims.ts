import { QueryTypes } from 'sequelize';
import { missingRoleStatement } from '../migration-guards';
import type { MigrationContext } from '../migration.types';

/**
 * Opens `subscriber_payment_claim`: the customer's «ya pagué», kept apart from
 * the payment ledger until a person has checked it.
 *
 * Yape does not tell the site that somebody paid. The customer pays the QR with
 * the order code (`DB-XXXX-XXXX`) as the message, then says so on the site. That
 * statement is a claim, not a payment: nothing in this table touches
 * `subscriber_account` or `paid_until`, and no plan is activated because of it.
 * The operator compares the claim with the transfer in the Yape app and then
 * either verifies it (the API records the payment in the ledger, with the same
 * rules as every payment, and links it here) or rejects it with a reason.
 *
 * What a row says:
 *
 * - `order_code`: the code the customer typed on the transfer, normalised as
 *   `DB-XXXX-XXXX`. The core does not derive or check it against an order: the
 *   site owns the code. A claim may arrive before the account exists, so
 *   `subscriber_account_id` is nullable; it must be set (by the claim or by the
 *   operator when verifying) before a claim can be VERIFIED.
 * - `plan_code`, `billing_period`, `list_price_bob`: what the order is for and
 *   the list price the core holds for it, never a price the browser sent.
 * - `operation_number` as typed and `operation_key` normalised with the ledger's
 *   own function (NFKC, lowercase, ASCII letters and digits only), so the key of
 *   a claim and the `reference_key` of a payment are comparable. Proof of
 *   payment (an image) is deliberately not kept: the number is the proof, and the
 *   operator checks it in their own app.
 * - `status`: OPEN, then VERIFIED or REJECTED, and nothing after those (a
 *   trigger refuses any change to a resolved claim). The columns that say how it
 *   was resolved (`resolved_at`, `resolved_by`, `subscriber_payment_id` or
 *   `rejection_reason`) are tied to the status by a CHECK.
 * - `origin_key`: the canonical network prefix (IPv4 /24, IPv6 /64) the site's
 *   server computes from the client address it trusts, to bound the claims that
 *   have no account (their own bucket, see `CLAIM_LIMITS`). A claim has an
 *   account or an origin (a CHECK): without either it would fall in no bucket,
 *   because a NULL equals nothing. It is not an identity and is never shown back.
 * - `duplicate_of_payment_id` / `duplicate_of_claim_id`: set when the claim is
 *   filed if its operation key was already held by a payment that stands or by
 *   another OPEN or VERIFIED claim. The claim is accepted all the same so the
 *   operator sees it; the flags are never changed afterwards.
 *
 * Invariants the API depends on:
 *
 * 1. One OPEN claim per order code: a partial unique index, so two filings that
 *    race are decided by the database.
 * 2. A claim is filed OPEN and a resolved one never changes (the trigger).
 * 3. A VERIFIED claim names a PAYMENT of the claim's own account (the trigger).
 * 4. A payment verifies at most one claim (partial unique index).
 * 5. The writer may SELECT and INSERT, and UPDATE only the columns that carry a
 *    resolution; it cannot UPDATE what the customer said (code, plan, price,
 *    operation, instant) and cannot DELETE.
 *
 * The site reads, with `backend_reader`, which account an order's inquiry
 * belongs to before it files or reads a claim, so the reader also gets
 * `SELECT (subscriber_account_id, service_inquiry_id)` on `subscriber_account`
 * and on no other column: not the e-mail, the name, the password hash or the
 * billing data. Nothing grants the reader the claims themselves.
 *
 * Roles. The grants need `backend_writer` and `backend_reader`; a missing role stops the migration in
 * production and test (see `migration-guards`), exactly as in 0110.
 *
 * `down()` is guarded: dropping the table loses every claim, so it refuses on a
 * database that holds any unless `SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED=yes`
 * is set after a backup. An empty table rolls back with no guard.
 *
 * The SQL is written here because the physical-model gate parses the migration
 * files themselves, and the whole of `up` is one statement string so a failure
 * leaves nothing half applied.
 */
export async function up({ context }: MigrationContext): Promise<void> {
  await context.sequelize.query(`
CREATE TABLE operations.subscriber_payment_claim (
  subscriber_payment_claim_id uuid NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  order_code text NOT NULL,
  subscriber_account_id uuid REFERENCES operations.subscriber_account (subscriber_account_id),
  service_inquiry_id uuid REFERENCES operations.service_inquiry (service_inquiry_id),
  plan_code text NOT NULL,
  billing_period text NOT NULL,
  list_price_bob numeric(12,2) NOT NULL,
  operation_number text NOT NULL,
  operation_key text NOT NULL,
  paid_at timestamptz,
  origin_key text,
  status text NOT NULL DEFAULT 'OPEN',
  rejection_reason text,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  resolved_by text,
  subscriber_payment_id uuid REFERENCES operations.subscriber_payment (subscriber_payment_id),
  duplicate_of_payment_id uuid REFERENCES operations.subscriber_payment (subscriber_payment_id),
  duplicate_of_claim_id uuid REFERENCES operations.subscriber_payment_claim (subscriber_payment_claim_id),
  operator_note text,
  CONSTRAINT ck_subscriber_payment_claim_order_code
    CHECK (order_code ~ '^DB-[A-Z0-9]{4}-[A-Z0-9]{4}$'),
  CONSTRAINT ck_subscriber_payment_claim_plan_code
    CHECK (plan_code IN ('analista', 'profesional', 'institucional')),
  CONSTRAINT ck_subscriber_payment_claim_billing_period
    CHECK (billing_period IN ('MONTHLY', 'ANNUAL')),
  CONSTRAINT ck_subscriber_payment_claim_list_price CHECK (list_price_bob > 0),
  CONSTRAINT ck_subscriber_payment_claim_operation_number
    CHECK (char_length(operation_number) BETWEEN 6 AND 64),
  CONSTRAINT ck_subscriber_payment_claim_operation_key
    CHECK (char_length(operation_key) BETWEEN 6 AND 32 AND operation_key ~ '^[a-z0-9]+$'),
  CONSTRAINT ck_subscriber_payment_claim_origin_key
    CHECK (origin_key IS NULL OR char_length(origin_key) BETWEEN 1 AND 64),
  CONSTRAINT ck_subscriber_payment_claim_bucket
    CHECK (subscriber_account_id IS NOT NULL OR origin_key IS NOT NULL),
  CONSTRAINT ck_subscriber_payment_claim_status
    CHECK (status IN ('OPEN', 'VERIFIED', 'REJECTED')),
  CONSTRAINT ck_subscriber_payment_claim_resolution CHECK (
    (status = 'OPEN'
      AND resolved_at IS NULL AND resolved_by IS NULL
      AND subscriber_payment_id IS NULL AND rejection_reason IS NULL)
    OR (status = 'VERIFIED'
      AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL
      AND subscriber_payment_id IS NOT NULL AND subscriber_account_id IS NOT NULL
      AND rejection_reason IS NULL)
    OR (status = 'REJECTED'
      AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL
      AND subscriber_payment_id IS NULL
      AND rejection_reason IS NOT NULL AND char_length(rejection_reason) >= 5)
  )
);

CREATE UNIQUE INDEX uq_subscriber_payment_claim_open_order
  ON operations.subscriber_payment_claim (order_code) WHERE status = 'OPEN';
CREATE UNIQUE INDEX uq_subscriber_payment_claim_payment
  ON operations.subscriber_payment_claim (subscriber_payment_id) WHERE subscriber_payment_id IS NOT NULL;
CREATE INDEX ix_subscriber_payment_claim_queue
  ON operations.subscriber_payment_claim (status, claimed_at, subscriber_payment_claim_id);
CREATE INDEX ix_subscriber_payment_claim_order_code
  ON operations.subscriber_payment_claim (order_code, claimed_at DESC);
CREATE INDEX ix_subscriber_payment_claim_operation_key
  ON operations.subscriber_payment_claim (operation_key);
CREATE INDEX ix_subscriber_payment_claim_open_without_account
  ON operations.subscriber_payment_claim (origin_key, service_inquiry_id)
  WHERE status = 'OPEN' AND subscriber_account_id IS NULL;
CREATE INDEX ix_subscriber_payment_claim_subscriber_account_id
  ON operations.subscriber_payment_claim (subscriber_account_id) WHERE subscriber_account_id IS NOT NULL;

CREATE OR REPLACE FUNCTION operations.enforce_subscriber_payment_claim()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  paid operations.subscriber_payment;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' THEN
      RAISE EXCEPTION 'a payment claim is filed OPEN'
        USING ERRCODE = '23514', CONSTRAINT = 'ck_subscriber_payment_claim_filed_open';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'OPEN' THEN
    RAISE EXCEPTION 'a resolved payment claim cannot change'
      USING ERRCODE = '23514', CONSTRAINT = 'ck_subscriber_payment_claim_final';
  END IF;
  IF OLD.subscriber_account_id IS NOT NULL
     AND NEW.subscriber_account_id IS DISTINCT FROM OLD.subscriber_account_id THEN
    RAISE EXCEPTION 'the account of a payment claim cannot be replaced'
      USING ERRCODE = '23514', CONSTRAINT = 'ck_subscriber_payment_claim_account_fixed';
  END IF;
  IF NEW.status = 'VERIFIED' THEN
    SELECT * INTO paid FROM operations.subscriber_payment
      WHERE subscriber_payment_id = NEW.subscriber_payment_id;
    IF NOT FOUND OR paid.kind <> 'PAYMENT'
       OR paid.subscriber_account_id IS DISTINCT FROM NEW.subscriber_account_id THEN
      RAISE EXCEPTION 'a claim is verified by a payment of its own account'
        USING ERRCODE = '23514', CONSTRAINT = 'ck_subscriber_payment_claim_payment_of_account';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_subscriber_payment_claim
BEFORE INSERT OR UPDATE ON operations.subscriber_payment_claim
FOR EACH ROW EXECUTE FUNCTION operations.enforce_subscriber_payment_claim();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backend_writer') THEN
    GRANT SELECT, INSERT ON operations.subscriber_payment_claim TO backend_writer;
    GRANT UPDATE (
      status, rejection_reason, resolved_at, resolved_by, subscriber_payment_id,
      subscriber_account_id, operator_note
    ) ON operations.subscriber_payment_claim TO backend_writer;
  ELSE
    ${missingRoleStatement('backend_writer')}
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backend_reader') THEN
    GRANT SELECT (subscriber_account_id, service_inquiry_id)
      ON operations.subscriber_account TO backend_reader;
  ELSE
    ${missingRoleStatement('backend_reader')}
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_operator') THEN
    GRANT SELECT ON operations.subscriber_payment_claim TO backup_operator;
  END IF;
END
$$;
  `);
}

/** How many claims a rollback would lose; zero is the only state where reverting is lossless. */
async function claimsHeld({ context }: MigrationContext): Promise<number> {
  const rows = await context.sequelize.query<{ total: number }>(
    'SELECT count(*)::int AS total FROM operations.subscriber_payment_claim',
    { type: QueryTypes.SELECT },
  );
  return rows[0]?.total ?? 0;
}

export async function down(migration: MigrationContext): Promise<void> {
  const exists = await migration.context.sequelize.query<{ present: boolean }>(
    `SELECT to_regclass('operations.subscriber_payment_claim') IS NOT NULL AS present`,
    { type: QueryTypes.SELECT },
  );
  if (exists[0]?.present) {
    const held = await claimsHeld(migration);
    if (held > 0 && process.env.SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED !== 'yes') {
      throw new Error(
        `Refusing to roll back 0111: it would discard ${held} payment claim(s), open or resolved. ` +
          'Take a backup, then rerun with SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED=yes. ' +
          'The payments the claims verified stay in the ledger.',
      );
    }
  }

  await migration.context.sequelize.query(`
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backend_reader') THEN
    REVOKE SELECT (subscriber_account_id, service_inquiry_id)
      ON operations.subscriber_account FROM backend_reader;
  END IF;
END
$$;
DROP TRIGGER IF EXISTS trg_subscriber_payment_claim ON operations.subscriber_payment_claim;
DROP FUNCTION IF EXISTS operations.enforce_subscriber_payment_claim();
DROP TABLE IF EXISTS operations.subscriber_payment_claim;
  `);
}
