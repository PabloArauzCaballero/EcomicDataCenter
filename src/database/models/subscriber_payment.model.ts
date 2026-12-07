import { CreationOptional, InferAttributes, InferCreationAttributes } from 'sequelize';
import { Column, DataType, Model, Table } from 'sequelize-typescript';

@Table({
  tableName: 'subscriber_payment',
  schema: 'operations',
  timestamps: false,
  underscored: true,
})
export class SubscriberPaymentModel extends Model<
  InferAttributes<SubscriberPaymentModel>,
  InferCreationAttributes<SubscriberPaymentModel>
> {
  @Column({
    field: 'subscriber_payment_id',
    type: DataType.UUID,
    allowNull: false,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  declare subscriberPaymentId: CreationOptional<string>;

  @Column({ field: 'subscriber_account_id', type: DataType.UUID, allowNull: false })
  declare subscriberAccountId: string;

  @Column({ field: 'amount_bob', type: DataType.DECIMAL(12, 2), allowNull: false })
  declare amountBob: string;

  @Column({ field: 'covers_until', type: DataType.DATEONLY, allowNull: false })
  declare coversUntil: string;

  @Column({ field: 'reference', type: DataType.TEXT, allowNull: true })
  declare reference: string | null;

  @Column({ field: 'recorded_by', type: DataType.TEXT, allowNull: false })
  declare recordedBy: string;

  @Column({ field: 'recorded_at', type: DataType.DATE, allowNull: false })
  declare recordedAt: Date;

  @Column({ field: 'kind', type: DataType.TEXT, allowNull: false })
  declare kind: string;

  @Column({ field: 'reverses_payment_id', type: DataType.UUID, allowNull: true })
  declare reversesPaymentId: string | null;

  @Column({ field: 'reason', type: DataType.TEXT, allowNull: true })
  declare reason: string | null;

  @Column({ field: 'reference_key', type: DataType.TEXT, allowNull: true })
  declare referenceKey: string | null;

  @Column({ field: 'payment_method', type: DataType.TEXT, allowNull: true })
  declare paymentMethod: string | null;

  @Column({ field: 'plan_code', type: DataType.TEXT, allowNull: true })
  declare planCode: string | null;

  @Column({ field: 'billing_period', type: DataType.TEXT, allowNull: true })
  declare billingPeriod: string | null;

  @Column({ field: 'period_start', type: DataType.DATEONLY, allowNull: true })
  declare periodStart: string | null;

  @Column({ field: 'list_price_bob', type: DataType.DECIMAL, allowNull: true })
  declare listPriceBob: string | null;

  @Column({ field: 'coverage_overridden', type: DataType.BOOLEAN, allowNull: false })
  declare coverageOverridden: boolean;

  @Column({ field: 'amount_mismatch_confirmed', type: DataType.BOOLEAN, allowNull: false })
  declare amountMismatchConfirmed: boolean;

  @Column({ field: 'previous_paid_until', type: DataType.DATE, allowNull: true })
  declare previousPaidUntil: Date | null;

  @Column({ field: 'previous_status', type: DataType.TEXT, allowNull: true })
  declare previousStatus: string | null;
}
