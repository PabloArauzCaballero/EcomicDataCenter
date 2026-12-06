import { CreationOptional, InferAttributes, InferCreationAttributes } from 'sequelize';
import { Column, DataType, Model, Table } from 'sequelize-typescript';

@Table({
  tableName: 'subscriber_account_event',
  schema: 'operations',
  timestamps: false,
  underscored: true,
})
export class SubscriberAccountEventModel extends Model<
  InferAttributes<SubscriberAccountEventModel>,
  InferCreationAttributes<SubscriberAccountEventModel>
> {
  @Column({
    field: 'subscriber_account_event_id',
    type: DataType.UUID,
    allowNull: false,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  declare subscriberAccountEventId: CreationOptional<string>;

  @Column({ field: 'subscriber_account_id', type: DataType.UUID, allowNull: false })
  declare subscriberAccountId: string;

  @Column({ field: 'subscriber_payment_id', type: DataType.UUID, allowNull: true })
  declare subscriberPaymentId: string | null;

  @Column({ field: 'kind', type: DataType.TEXT, allowNull: false })
  declare kind: string;

  @Column({ field: 'old_value', type: DataType.JSONB, allowNull: true })
  declare oldValue: Record<string, unknown> | null;

  @Column({ field: 'new_value', type: DataType.JSONB, allowNull: false })
  declare newValue: Record<string, unknown>;

  @Column({ field: 'actor', type: DataType.TEXT, allowNull: false })
  declare actor: string;

  @Column({ field: 'reason', type: DataType.TEXT, allowNull: true })
  declare reason: string | null;

  @Column({ field: 'occurred_at', type: DataType.DATE, allowNull: false })
  declare occurredAt: Date;
}
