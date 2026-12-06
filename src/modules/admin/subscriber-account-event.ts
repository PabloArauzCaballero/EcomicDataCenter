import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';

export const ACCOUNT_EVENT_KINDS = [
  'PLAN_CHANGED',
  'STATUS_CHANGED',
  'PAYMENT_RECORDED',
  'PAYMENT_REVERSED',
] as const;

export type AccountEventKind = (typeof ACCOUNT_EVENT_KINDS)[number];

export interface AccountEventInput {
  readonly subscriberAccountId: string;
  /** The ledger row a payment event is about; null for plan and state changes. */
  readonly subscriberPaymentId: string | null;
  readonly kind: AccountEventKind;
  /** The values the change replaced, or null when there was nothing before. */
  readonly oldValue: Readonly<Record<string, unknown>> | null;
  readonly newValue: Readonly<Record<string, unknown>>;
  readonly actor: string;
  readonly reason: string | null;
}

export interface AccountEventRow {
  readonly subscriber_account_event_id: string;
  readonly subscriber_account_id: string;
  readonly subscriber_payment_id: string | null;
  readonly kind: AccountEventKind;
  readonly old_value: Record<string, unknown> | null;
  readonly new_value: Record<string, unknown>;
  readonly actor: string;
  readonly reason: string | null;
  readonly occurred_at: Date;
}

export const ACCOUNT_EVENT_COLUMNS = `
  subscriber_account_event_id::text AS subscriber_account_event_id,
  subscriber_account_id::text AS subscriber_account_id,
  subscriber_payment_id::text AS subscriber_payment_id,
  kind, old_value, new_value, actor, reason, occurred_at`;

/**
 * Writes one entry of an account's history, inside the transaction that makes
 * the change it describes, so the two succeed or fail together: there is no
 * change without its trace and no trace of a change that was rolled back.
 *
 * The writer may insert and read `subscriber_account_event`, never update or
 * delete it. Values are stored as the API reports them (`planCode`, `status`,
 * `paidUntil` as ISO), not as raw columns.
 */
export async function recordAccountEvent(
  writer: Sequelize,
  transaction: Transaction,
  event: AccountEventInput,
): Promise<void> {
  await writer.query(
    `INSERT INTO operations.subscriber_account_event (
       subscriber_account_id, subscriber_payment_id, kind, old_value, new_value, actor, reason
     ) VALUES (
       CAST(:subscriberAccountId AS uuid), CAST(:subscriberPaymentId AS uuid), :kind,
       CAST(:oldValue AS jsonb), CAST(:newValue AS jsonb), :actor, CAST(:reason AS text)
     )`,
    {
      type: QueryTypes.INSERT,
      transaction,
      replacements: {
        subscriberAccountId: event.subscriberAccountId,
        subscriberPaymentId: event.subscriberPaymentId,
        kind: event.kind,
        oldValue: event.oldValue === null ? null : JSON.stringify(event.oldValue),
        newValue: JSON.stringify(event.newValue),
        actor: event.actor.slice(0, 200),
        reason: event.reason,
      },
    },
  );
}
