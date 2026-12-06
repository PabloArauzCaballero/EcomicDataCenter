import { QueryTypes } from 'sequelize';
import type { MigrationContext } from '../migration.types';

/**
 * Makes the payment ledger correctable, idempotent and traceable, and opens the
 * history of changes to a subscriber account.
 *
 * Until now a mistaken payment could not be undone from the application (the
 * ledger only accepted `amount_bob > 0` and `paid_until` never moved back), the
 * same bank transfer could be recorded twice, and a plan or state change left no
 * trace of what it replaced. This migration adds, to `subscriber_payment`:
 *
 * - `kind` and `reverses_payment_id`. A correction is a second row of kind
 *   `REVERSAL`: a negative amount, a mandatory `reason`, and a link to the
 *   payment it cancels. The ledger stays append-only (the writer still has
 *   SELECT and INSERT only), so the history of what was received stays whole and
 *   `paid_until` is recomputed from the rows that have not been reversed.
 * - `reference_key`, the normalised bank reference, unique when present. A
 *   second attempt to record the same transfer hits the unique index instead of
 *   adding a second row. The key is a separate column — and the «reference
 *   required» rule a NOT VALID check — so rows recorded before this migration,
 *   which may have no reference or a repeated one, are tolerated untouched: no
 *   existing money row is rewritten.
 * - `plan_code`, `billing_period`, `period_start`, `list_price_bob`, the two
 *   `coverage_overridden` / `amount_mismatch_confirmed` marks and the
 *   `previous_*` snapshot, so each payment says what it bought, at which list
 *   price, whether the operator overrode the computed period or confirmed an
 *   amount that differs from the list, and the state of the account it found.
 *   They are NULL on rows recorded earlier.
 *
 * It also opens `subscriber_account_event`, an append-only history of plan,
 * state and payment changes (old and new values as JSONB, actor, reason),
 * written by the API in the same transaction as the change it describes, and
 * adds `CHECK (used >= 0)` to the usage counters.
 *
 * Invariants the API depends on:
 *
 * 1. A `PAYMENT` row has `amount_bob > 0` and no `reverses_payment_id`; a
 *    `REVERSAL` row has `amount_bob < 0`, a `reverses_payment_id` and a reason.
 * 2. A payment is reversed at most once (unique `reverses_payment_id`).
 * 3. A bank reference is spent once: `reference_key` is unique among the rows
 *    that carry one, whether or not the payment was later reversed. A corrected
 *    payment is recorded with a new reference.
 * 4. Neither table gets UPDATE or DELETE for the writer.
 *
 * `down()` is guarded. Reverting drops information the old shape cannot hold
 * (reversal rows would violate the old `amount_bob > 0` check, the history and
 * the traced columns have nowhere to go), so it refuses to run on a database
 * that has any of it unless `SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED=yes` is set
 * after a backup. It never drops the payment table itself: that is 0108's.
 *
 * The SQL is written here rather than in a `migration-sql` module because the
 * physical-model gate parses the migration files themselves; each added column
 * is its own ALTER TABLE because that is the form the gate reads, and the whole
 * of `up` is one statement string so a failure leaves nothing half applied.
 */
export async function up({ context }: MigrationContext): Promise<void> {
  await context.sequelize.query(`
ALTER TABLE operations.subscriber_payment ADD COLUMN kind text NOT NULL DEFAULT 'PAYMENT';
ALTER TABLE operations.subscriber_payment ADD COLUMN reverses_payment_id uuid REFERENCES operations.subscriber_payment (subscriber_payment_id);
ALTER TABLE operations.subscriber_payment ADD COLUMN reason text;
ALTER TABLE operations.subscriber_payment ADD COLUMN reference_key text;
ALTER TABLE operations.subscriber_payment ADD COLUMN plan_code text;
ALTER TABLE operations.subscriber_payment ADD COLUMN billing_period text;
ALTER TABLE operations.subscriber_payment ADD COLUMN period_start date;
ALTER TABLE operations.subscriber_payment ADD COLUMN list_price_bob numeric(12,2);
ALTER TABLE operations.subscriber_payment ADD COLUMN coverage_overridden boolean NOT NULL DEFAULT false;
ALTER TABLE operations.subscriber_payment ADD COLUMN amount_mismatch_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE operations.subscriber_payment ADD COLUMN previous_paid_until timestamptz;
ALTER TABLE operations.subscriber_payment ADD COLUMN previous_status text;

ALTER TABLE operations.subscriber_payment DROP CONSTRAINT ck_subscriber_payment_amount;
ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_kind_amount CHECK (
    (kind = 'PAYMENT' AND amount_bob > 0 AND reverses_payment_id IS NULL)
    OR (kind = 'REVERSAL' AND amount_bob < 0 AND reverses_payment_id IS NOT NULL AND reason IS NOT NULL)
  );
ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_reference_required
  CHECK (kind <> 'PAYMENT' OR reference_key IS NOT NULL) NOT VALID;
ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_plan_code
  CHECK (plan_code IS NULL OR plan_code IN ('analista', 'profesional', 'institucional'));
ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_billing_period
  CHECK (billing_period IS NULL OR billing_period IN ('MONTHLY', 'ANNUAL'));
ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_previous_status
  CHECK (previous_status IS NULL OR previous_status IN ('PENDING', 'TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED'));
ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_list_price CHECK (list_price_bob IS NULL OR list_price_bob > 0);

CREATE UNIQUE INDEX uq_subscriber_payment_reference_key
  ON operations.subscriber_payment (reference_key) WHERE reference_key IS NOT NULL;
CREATE UNIQUE INDEX uq_subscriber_payment_reverses_payment_id
  ON operations.subscriber_payment (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;

ALTER TABLE operations.subscriber_usage
  ADD CONSTRAINT ck_subscriber_usage_used CHECK (used >= 0);

CREATE TABLE operations.subscriber_account_event (
  subscriber_account_event_id uuid NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  subscriber_account_id uuid NOT NULL REFERENCES operations.subscriber_account (subscriber_account_id),
  subscriber_payment_id uuid REFERENCES operations.subscriber_payment (subscriber_payment_id),
  kind text NOT NULL,
  old_value jsonb,
  new_value jsonb NOT NULL,
  actor text NOT NULL,
  reason text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_subscriber_account_event_kind CHECK (kind IN ('PLAN_CHANGED', 'STATUS_CHANGED', 'PAYMENT_RECORDED', 'PAYMENT_REVERSED'))
);

CREATE INDEX ix_subscriber_account_event_subscriber_account_id
  ON operations.subscriber_account_event (subscriber_account_id, occurred_at DESC);
CREATE INDEX ix_subscriber_account_event_subscriber_payment_id
  ON operations.subscriber_account_event (subscriber_payment_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backend_writer') THEN
    GRANT SELECT, INSERT ON operations.subscriber_account_event TO backend_writer;
  ELSE
    RAISE WARNING 'role backend_writer does not exist: operations.subscriber_account_event was not granted';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_operator') THEN
    GRANT SELECT ON operations.subscriber_account_event TO backup_operator;
  END IF;
END
$$;
  `);
}

interface RollbackExposure {
  readonly reversals: number;
  readonly traced_payments: number;
  readonly events: number;
}

/**
 * Counts what a rollback would lose. A count of zero everywhere is the state of
 * a database where nothing was recorded under the 0110 rules, which is the only
 * one where reverting is lossless.
 */
async function rollbackExposure({ context }: MigrationContext): Promise<RollbackExposure> {
  const rows = await context.sequelize.query<RollbackExposure>(
    `
SELECT
  (SELECT count(*) FROM operations.subscriber_payment WHERE kind <> 'PAYMENT')::int AS reversals,
  (SELECT count(*) FROM operations.subscriber_payment
    WHERE kind = 'PAYMENT' AND (reference_key IS NOT NULL OR plan_code IS NOT NULL))::int AS traced_payments,
  (SELECT count(*) FROM operations.subscriber_account_event)::int AS events
  `,
    { type: QueryTypes.SELECT },
  );
  return rows[0] ?? { reversals: 0, traced_payments: 0, events: 0 };
}

export async function down(migration: MigrationContext): Promise<void> {
  const exposure = await rollbackExposure(migration);
  const loses = exposure.reversals + exposure.traced_payments + exposure.events;
  if (loses > 0 && process.env.SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED !== 'yes') {
    throw new Error(
      `Refusing to roll back 0110: it would discard ${exposure.reversals} payment reversal(s), ` +
        `the trace columns of ${exposure.traced_payments} payment(s) and ` +
        `${exposure.events} account event(s). Take a backup, then rerun with ` +
        'SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED=yes. Reversal rows are deleted and paid_until ' +
        'is not recomputed.',
    );
  }

  await migration.context.sequelize.query(`
DROP TABLE IF EXISTS operations.subscriber_account_event;

ALTER TABLE operations.subscriber_usage DROP CONSTRAINT IF EXISTS ck_subscriber_usage_used;

DROP INDEX IF EXISTS operations.uq_subscriber_payment_reverses_payment_id;
DROP INDEX IF EXISTS operations.uq_subscriber_payment_reference_key;

DELETE FROM operations.subscriber_payment WHERE kind <> 'PAYMENT';

ALTER TABLE operations.subscriber_payment DROP CONSTRAINT IF EXISTS ck_subscriber_payment_list_price;
ALTER TABLE operations.subscriber_payment DROP CONSTRAINT IF EXISTS ck_subscriber_payment_previous_status;
ALTER TABLE operations.subscriber_payment DROP CONSTRAINT IF EXISTS ck_subscriber_payment_billing_period;
ALTER TABLE operations.subscriber_payment DROP CONSTRAINT IF EXISTS ck_subscriber_payment_plan_code;
ALTER TABLE operations.subscriber_payment DROP CONSTRAINT IF EXISTS ck_subscriber_payment_reference_required;
ALTER TABLE operations.subscriber_payment DROP CONSTRAINT IF EXISTS ck_subscriber_payment_kind_amount;

ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS previous_status;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS previous_paid_until;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS amount_mismatch_confirmed;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS coverage_overridden;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS list_price_bob;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS period_start;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS billing_period;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS plan_code;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS reference_key;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS reason;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS reverses_payment_id;
ALTER TABLE operations.subscriber_payment DROP COLUMN IF EXISTS kind;

ALTER TABLE operations.subscriber_payment
  ADD CONSTRAINT ck_subscriber_payment_amount CHECK (amount_bob > 0);
  `);
}
