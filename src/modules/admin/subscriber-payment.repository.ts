import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import {
  BusinessRuleError,
  ConflictError,
  RequestValidationError,
} from '../../common/errors/application.error';
import { WRITER_DATABASE } from '../../database/database.tokens';
import {
  ACCOUNT_EVENT_COLUMNS,
  recordAccountEvent,
  type AccountEventRow,
} from './subscriber-account-event';
import { reversePayment } from './subscriber-payment-void';
import {
  PAYMENT_COLUMNS,
  lockAccount,
  snapshot,
  type PaymentRow,
  type RecordedPayment,
  type VoidOutcome,
} from './subscriber-payment-row';
import { ACCOUNT_COLUMNS, endOfLaPazDay, type AccountRow } from './subscription-account-row';
import {
  coversUntilOverrideError,
  listPriceBob,
  paymentActivates,
  planCoverage,
  referenceKey,
  sameAmount,
} from './subscription-billing';
import type { Payment } from './subscription.schemas';

export type { PaymentRow } from './subscriber-payment-row';

/**
 * The ledger of what subscribers paid, and the plan each payment extends.
 *
 * The writer may insert and read `subscriber_payment`, never update or delete
 * it. Every method that changes it locks the account row first, so two
 * payments (or a payment and a reversal) on one account run one after the
 * other, and writes the account's history in the same transaction. Nothing
 * here logs.
 */
@Injectable()
export class SubscriberPaymentRepository {
  constructor(@Inject(WRITER_DATABASE) private readonly writer: Sequelize) {}

  /**
   * Records a payment and moves the account forward, together or not at all.
   *
   * The core, not the caller, decides the period: `planCoverage` adds one or
   * twelve months to the later of `paid_until` and today in La Paz. The
   * operator's `coversUntil`, when sent, replaces that day if it is neither past
   * nor more than 13 months ahead, and the row says so. An amount that differs
   * from the plan's list price is refused unless the operator confirms it.
   *
   * `paid_until` only moves forward: GREATEST keeps the later of what is stored
   * and what this payment covers, so a late-recorded payment for an earlier
   * period cannot shorten a plan another payment already extended. (GREATEST
   * ignores a NULL, so the first payment simply sets it.) Only PENDING, TRIAL
   * and ACTIVE accounts become ACTIVE; a SUSPENDED or CANCELLED one keeps its
   * status and the caller is told.
   *
   * The ledger row is inserted, never updated. The bank reference is unique:
   * the same transfer recorded again — in a double click, a retry or from two
   * browsers at once — finds the first row through the unique index and is
   * answered with 409 instead of becoming a second row. A mistaken payment is
   * corrected with `voidPayment`, so the history of what was received stays
   * whole.
   *
   * Returns null when the account does not exist.
   */
  async recordPayment(
    subscriberAccountId: string,
    payment: Payment,
    recordedBy: string,
    now: Date = new Date(),
  ): Promise<RecordedPayment | null> {
    return this.writer.transaction(async (transaction) => {
      const account = await lockAccount(this.writer, subscriberAccountId, transaction);
      if (!account) return null;

      const price = listPriceBob(account.plan_code, account.billing_period);
      const mismatch = price !== null && !sameAmount(payment.amountBob, price);
      if (mismatch && !payment.confirmAmountMismatch) {
        throw new BusinessRuleError('The amount differs from the plan list price', {
          reason: 'PAYMENT_AMOUNT_MISMATCH',
          amountBob: payment.amountBob,
          listPriceBob: price,
          planCode: account.plan_code,
          billingPeriod: account.billing_period,
        });
      }
      const override = payment.coversUntil ?? null;
      const refusal = override === null ? null : coversUntilOverrideError(override, now);
      if (refusal !== null) throw new RequestValidationError({ coversUntil: refusal });

      const coverage = planCoverage({
        paidUntil: account.paid_until,
        now,
        billingPeriod: account.billing_period,
        override,
      });
      const inserted = await this.writer.query<PaymentRow>(
        `INSERT INTO operations.subscriber_payment (
           subscriber_account_id, amount_bob, covers_until, reference, reference_key, recorded_by,
           recorded_at, kind, plan_code, billing_period, period_start, list_price_bob,
           coverage_overridden, amount_mismatch_confirmed, previous_paid_until, previous_status,
           reason
         ) VALUES (
           CAST(:subscriberAccountId AS uuid), CAST(:amountBob AS numeric(12,2)),
           CAST(:coversUntil AS date), :reference, :referenceKey, :recordedBy, clock_timestamp(),
           'PAYMENT', :planCode, :billingPeriod, CAST(:periodStart AS date),
           CAST(:listPriceBob AS numeric(12,2)), :overridden, :mismatchConfirmed,
           CAST(:previousPaidUntil AS timestamptz), :previousStatus, CAST(:reason AS text)
         )
         ON CONFLICT (reference_key) WHERE reference_key IS NOT NULL DO NOTHING
         RETURNING ${PAYMENT_COLUMNS}`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            subscriberAccountId,
            amountBob: payment.amountBob.toFixed(2),
            coversUntil: coverage.coversUntil,
            reference: payment.reference,
            referenceKey: referenceKey(payment.reference),
            recordedBy: recordedBy.slice(0, 200),
            planCode: account.plan_code,
            billingPeriod: account.billing_period,
            periodStart: coverage.periodStart,
            listPriceBob: price === null ? null : price.toFixed(2),
            overridden: coverage.overridden,
            mismatchConfirmed: mismatch,
            previousPaidUntil: account.paid_until ? account.paid_until.toISOString() : null,
            previousStatus: account.status,
            reason: payment.reason ?? null,
          },
        },
      );
      const row = inserted[0];
      if (!row) throw await this.duplicateReference(payment.reference, transaction);

      const updated = await this.writer.query<AccountRow>(
        `UPDATE operations.subscriber_account
            SET paid_until = GREATEST(paid_until, CAST(:paidUntil AS timestamptz)),
                status = CASE WHEN status IN ('PENDING', 'TRIAL', 'ACTIVE') THEN 'ACTIVE'
                              ELSE status END,
                updated_at = now()
          WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
          RETURNING ${ACCOUNT_COLUMNS}`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            subscriberAccountId,
            paidUntil: endOfLaPazDay(coverage.coversUntil).toISOString(),
          },
        },
      );
      const after = updated[0]!;
      await recordAccountEvent(this.writer, transaction, {
        subscriberAccountId,
        subscriberPaymentId: row.subscriber_payment_id,
        kind: 'PAYMENT_RECORDED',
        oldValue: snapshot(account),
        newValue: snapshot(after),
        actor: recordedBy,
        reason: payment.reason ?? null,
      });
      return {
        payment: row,
        account: after,
        accountNotReactivated: !paymentActivates(account.status),
      };
    });
  }

  /**
   * Reverses a payment (see `reversePayment`) and recomputes the account from
   * the ledger, under the account's row lock.
   */
  async voidPayment(
    subscriberAccountId: string,
    subscriberPaymentId: string,
    reason: string,
    recordedBy: string,
  ): Promise<VoidOutcome> {
    return this.writer.transaction(async (transaction): Promise<VoidOutcome> => {
      const account = await lockAccount(this.writer, subscriberAccountId, transaction);
      if (!account) return { outcome: 'NO_ACCOUNT' };
      return reversePayment(
        this.writer,
        transaction,
        account,
        subscriberPaymentId,
        reason,
        recordedBy,
      );
    });
  }

  /** The ledger of one account, newest first, each payment naming the reversal that cancelled it. */
  async listPayments(subscriberAccountId: string): Promise<PaymentRow[]> {
    return this.writer.query<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS},
              (SELECT r.subscriber_payment_id::text FROM operations.subscriber_payment r
                WHERE r.reverses_payment_id = subscriber_payment.subscriber_payment_id)
                AS reversed_by_payment_id
         FROM operations.subscriber_payment
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
        ORDER BY recorded_at DESC, subscriber_payment_id DESC`,
      { type: QueryTypes.SELECT, replacements: { subscriberAccountId } },
    );
  }

  /** The history of plan, state and payment changes of one account, newest first. */
  async listEvents(subscriberAccountId: string): Promise<AccountEventRow[] | null> {
    const accounts = await this.writer.query<{ found: number }>(
      `SELECT 1 AS found FROM operations.subscriber_account
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)`,
      { type: QueryTypes.SELECT, replacements: { subscriberAccountId } },
    );
    if (accounts.length === 0) return null;
    return this.writer.query<AccountEventRow>(
      `SELECT ${ACCOUNT_EVENT_COLUMNS} FROM operations.subscriber_account_event
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
        ORDER BY occurred_at DESC, subscriber_account_event_id DESC`,
      { type: QueryTypes.SELECT, replacements: { subscriberAccountId } },
    );
  }

  /** The 409 for a reference already recorded, naming the payment that holds it. */
  private async duplicateReference(
    reference: string,
    transaction: Transaction,
  ): Promise<ConflictError> {
    const rows = await this.writer.query<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS} FROM operations.subscriber_payment
        WHERE reference_key = :referenceKey`,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: { referenceKey: referenceKey(reference) },
      },
    );
    const existing = rows[0];
    return new ConflictError('This payment reference was already recorded', {
      reason: 'PAYMENT_REFERENCE_DUPLICATE',
      existingPaymentId: existing?.subscriber_payment_id ?? null,
      existingSubscriberAccountId: existing?.subscriber_account_id ?? null,
      recordedAt: existing?.recorded_at.toISOString() ?? null,
    });
  }
}
