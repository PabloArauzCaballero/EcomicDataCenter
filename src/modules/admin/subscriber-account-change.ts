import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { ConflictError, RequestValidationError } from '../../common/errors/application.error';
import { recordAccountEvent } from './subscriber-account-event';
import { ACCOUNT_COLUMNS, type AccountRow } from './subscription-account-row';
import { MIN_REASON_LENGTH, judgeStatusTransition } from './subscription-billing';
import type { AccountUpdate } from './subscription.schemas';

/**
 * Applies an operator's change; absent fields keep their stored value.
 * `unlock` clears the owner's sign-in lock and failure count.
 *
 * The account row is locked, its previous values read, the change checked and
 * applied, and the history written, in one transaction. A plan or billing period
 * change and a status change each leave an event with the old and new values,
 * the actor and the reason. Status moves must be ones an operator may make by
 * hand (`judgeStatusTransition`) and say why (400 without a reason of 5
 * characters): a CANCELLED account does not come back by PATCH alone, and
 * nothing becomes ACTIVE without paid time on it.
 * Returns null when the account does not exist.
 */
export async function changeAccount(
  writer: Sequelize,
  subscriberAccountId: string,
  change: AccountUpdate,
  actor: string,
): Promise<AccountRow | null> {
  return writer.transaction(async (transaction) => {
    const found = await writer.query<AccountRow>(
      `SELECT ${ACCOUNT_COLUMNS} FROM operations.subscriber_account
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
        FOR UPDATE`,
      { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId } },
    );
    const before = found[0];
    if (!before) return null;

    const toStatus = change.status ?? before.status;
    const verdict = judgeStatusTransition({
      from: before.status,
      to: toStatus,
      hasPaidUntil: before.paid_until !== null,
      paidSinceCancellation:
        before.status === 'CANCELLED' && toStatus === 'ACTIVE'
          ? await paidSinceCancellation(writer, subscriberAccountId, transaction)
          : false,
      reason: change.reason ?? null,
    });
    if (verdict === 'REASON_REQUIRED') {
      throw new RequestValidationError({
        reason: `A reason of at least ${MIN_REASON_LENGTH} characters is required to change the status`,
      });
    }
    if (verdict === 'NOT_ALLOWED' || verdict === 'PAYMENT_REQUIRED') {
      throw new ConflictError(
        verdict === 'PAYMENT_REQUIRED'
          ? 'The account needs a recorded payment before it can be ACTIVE'
          : 'This status change is not allowed',
        {
          reason: verdict === 'PAYMENT_REQUIRED' ? 'PAYMENT_REQUIRED' : 'INVALID_STATUS_TRANSITION',
          from: before.status,
          to: toStatus,
        },
      );
    }

    const rows = await writer.query<AccountRow>(
      `UPDATE operations.subscriber_account
          SET plan_code = COALESCE(CAST(:planCode AS text), plan_code),
              billing_period = COALESCE(CAST(:billingPeriod AS text), billing_period),
              status = COALESCE(CAST(:status AS text), status),
              legal_name = CASE WHEN :keepLegalName THEN legal_name ELSE CAST(:legalName AS text) END,
              tax_id = CASE WHEN :keepTaxId THEN tax_id ELSE CAST(:taxId AS text) END,
              organization = CASE WHEN :keepOrganization THEN organization
                                  ELSE CAST(:organization AS text) END,
              failed_login_count = CASE WHEN :unlock THEN 0 ELSE failed_login_count END,
              locked_until = CASE WHEN :unlock THEN NULL ELSE locked_until END,
              updated_at = now()
        WHERE subscriber_account_id = CAST(:subscriberAccountId AS uuid)
        RETURNING ${ACCOUNT_COLUMNS}`,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: {
          subscriberAccountId,
          planCode: change.planCode ?? null,
          billingPeriod: change.billingPeriod ?? null,
          status: change.status ?? null,
          keepLegalName: change.legalName === undefined,
          legalName: change.legalName ?? null,
          keepTaxId: change.taxId === undefined,
          taxId: change.taxId ?? null,
          keepOrganization: change.organization === undefined,
          organization: change.organization ?? null,
          unlock: change.unlock === true,
        },
      },
    );
    const after = rows[0]!;
    const reason = change.reason ?? null;
    if (after.plan_code !== before.plan_code || after.billing_period !== before.billing_period) {
      await recordAccountEvent(writer, transaction, {
        subscriberAccountId,
        subscriberPaymentId: null,
        kind: 'PLAN_CHANGED',
        oldValue: { planCode: before.plan_code, billingPeriod: before.billing_period },
        newValue: { planCode: after.plan_code, billingPeriod: after.billing_period },
        actor,
        reason,
      });
    }
    if (after.status !== before.status) {
      await recordAccountEvent(writer, transaction, {
        subscriberAccountId,
        subscriberPaymentId: null,
        kind: 'STATUS_CHANGED',
        oldValue: { status: before.status },
        newValue: { status: after.status },
        actor,
        reason,
      });
    }
    return after;
  });
}

/**
 * Whether a payment that still stands was recorded after the account was last
 * cancelled by an operator (or at all, for an account whose cancellation left
 * no event). That is the only way out of CANCELLED.
 */
async function paidSinceCancellation(
  writer: Sequelize,
  subscriberAccountId: string,
  transaction: Transaction,
): Promise<boolean> {
  const rows = await writer.query<{ found: number }>(
    `SELECT 1 AS found FROM operations.subscriber_payment payment
      WHERE payment.subscriber_account_id = CAST(:subscriberAccountId AS uuid)
        AND payment.kind = 'PAYMENT'
        AND NOT EXISTS (
          SELECT 1 FROM operations.subscriber_payment reversal
           WHERE reversal.reverses_payment_id = payment.subscriber_payment_id
        )
        AND payment.recorded_at > COALESCE(
          (SELECT max(event.occurred_at) FROM operations.subscriber_account_event event
            WHERE event.subscriber_account_id = payment.subscriber_account_id
              AND event.kind = 'STATUS_CHANGED' AND event.new_value ->> 'status' = 'CANCELLED'),
          '-infinity'::timestamptz
        )
      LIMIT 1`,
    { type: QueryTypes.SELECT, transaction, replacements: { subscriberAccountId } },
  );
  return rows.length > 0;
}
