import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { BusinessRuleError, RequestValidationError } from '../../common/errors/application.error';
import { WRITER_DATABASE } from '../../database/database.tokens';
import {
  ACCOUNT_EVENT_COLUMNS,
  recordAccountEvent,
  type AccountEventRow,
} from './subscriber-account-event';
import { claimReference } from './subscriber-reference-claim';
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
  MIN_REASON_LENGTH,
  listPriceBob,
  paymentActivates,
  planCoverage,
  referenceKey,
  referenceProblem,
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
   * nor more than 13 months ahead and a `reason` comes with it, and the row says
   * so. An amount that differs from the plan's list price (every plan has one) is
   * refused unless the operator confirms it.
   *
   * `paid_until` only moves forward: GREATEST keeps the later of what is stored
   * and what this payment covers, so a late-recorded payment for an earlier
   * period cannot shorten a plan another payment already extended. (GREATEST
   * ignores a NULL, so the first payment simply sets it.) Only PENDING, TRIAL
   * and ACTIVE accounts become ACTIVE; a SUSPENDED or CANCELLED one keeps its
   * status and the caller is told.
   *
   * The ledger row is inserted, never updated. The reference is claimed in the
   * same transaction (`claimReference`): the same transfer recorded again — in a
   * double click, a retry or from two browsers at once — finds the claim of the
   * first and is answered with 409, and the transaction, payment row included,
   * is rolled back. A reversed payment frees its reference. A mistaken payment
   * is corrected with `voidPayment`, so the history of what was received stays
   * whole.
   *
   * `inTransaction` lets a caller that must do something else atomically with the
   * payment (verifying a payment claim) run this very logic, refusals included,
   * inside its own transaction instead of a copy of it: the caller owns the
   * commit and a refusal throws, rolling back whatever the caller had written.
   *
   * Returns null when the account does not exist.
   */
  async recordPayment(
    subscriberAccountId: string,
    payment: Payment,
    recordedBy: string,
    now: Date = new Date(),
    inTransaction?: Transaction,
  ): Promise<RecordedPayment | null> {
    const record = async (transaction: Transaction): Promise<RecordedPayment | null> => {
      const account = await lockAccount(this.writer, subscriberAccountId, transaction);
      if (!account) return null;

      const price = listPriceBob(account.plan_code, account.billing_period);
      const mismatch = !sameAmount(payment.amountBob, price);
      if (mismatch && !payment.confirmAmountMismatch) {
        throw new BusinessRuleError('The amount differs from the plan list price', {
          reason: 'PAYMENT_AMOUNT_MISMATCH',
          amountBob: payment.amountBob,
          listPriceBob: price,
          planCode: account.plan_code,
          billingPeriod: account.billing_period,
        });
      }
      const weakReference = referenceProblem(payment.reference);
      if (weakReference !== null) {
        throw new RequestValidationError({
          reference: weakReference.message,
          reason: weakReference.code,
        });
      }
      const override = payment.coversUntil ?? null;
      const refusal = override === null ? null : coversUntilOverrideError(override, now);
      if (refusal !== null) throw new RequestValidationError({ coversUntil: refusal });
      if (override !== null && (payment.reason ?? '').trim().length < MIN_REASON_LENGTH) {
        throw new RequestValidationError({
          reason: `A reason of at least ${MIN_REASON_LENGTH} characters is required to override coversUntil`,
        });
      }

      const coverage = planCoverage({
        paidUntil: account.paid_until,
        now,
        billingPeriod: account.billing_period,
        override,
      });
      const inserted = await this.writer.query<PaymentRow>(
        `INSERT INTO operations.subscriber_payment (
           subscriber_account_id, amount_bob, covers_until, reference, reference_key, recorded_by,
           recorded_at, kind, payment_method, plan_code, billing_period, period_start, list_price_bob,
           coverage_overridden, amount_mismatch_confirmed, previous_paid_until, previous_status,
           reason
         ) VALUES (
           CAST(:subscriberAccountId AS uuid), CAST(:amountBob AS numeric(12,2)),
           CAST(:coversUntil AS date), :reference, :referenceKey, :recordedBy, clock_timestamp(),
           'PAYMENT', :method, :planCode, :billingPeriod, CAST(:periodStart AS date),
           CAST(:listPriceBob AS numeric(12,2)), :overridden, :mismatchConfirmed,
           CAST(:previousPaidUntil AS timestamptz), :previousStatus, CAST(:reason AS text)
         )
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
            method: payment.method,
            planCode: account.plan_code,
            billingPeriod: account.billing_period,
            periodStart: coverage.periodStart,
            listPriceBob: price.toFixed(2),
            overridden: coverage.overridden,
            mismatchConfirmed: mismatch,
            previousPaidUntil: account.paid_until ? account.paid_until.toISOString() : null,
            previousStatus: account.status,
            reason: payment.reason ?? null,
          },
        },
      );
      const row = inserted[0]!;
      await claimReference(this.writer, transaction, {
        reference: payment.reference,
        subscriberPaymentId: row.subscriber_payment_id,
        subscriberAccountId,
      });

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
    };
    return inTransaction ? record(inTransaction) : this.writer.transaction(record);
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
}
