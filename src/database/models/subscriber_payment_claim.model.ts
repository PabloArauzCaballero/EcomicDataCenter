import { CreationOptional, InferAttributes, InferCreationAttributes } from 'sequelize';
import { Column, DataType, Model, Table } from 'sequelize-typescript';

@Table({
  tableName: 'subscriber_payment_claim',
  schema: 'operations',
  timestamps: false,
  underscored: true,
})
export class SubscriberPaymentClaimModel extends Model<
  InferAttributes<SubscriberPaymentClaimModel>,
  InferCreationAttributes<SubscriberPaymentClaimModel>
> {
  @Column({
    field: 'subscriber_payment_claim_id',
    type: DataType.UUID,
    allowNull: false,
    primaryKey: true,
    defaultValue: DataType.UUIDV4,
  })
  declare subscriberPaymentClaimId: CreationOptional<string>;

  @Column({ field: 'order_code', type: DataType.TEXT, allowNull: false })
  declare orderCode: string;

  @Column({ field: 'subscriber_account_id', type: DataType.UUID, allowNull: true })
  declare subscriberAccountId: string | null;

  @Column({ field: 'service_inquiry_id', type: DataType.UUID, allowNull: true })
  declare serviceInquiryId: string | null;

  @Column({ field: 'plan_code', type: DataType.TEXT, allowNull: false })
  declare planCode: string;

  @Column({ field: 'billing_period', type: DataType.TEXT, allowNull: false })
  declare billingPeriod: string;

  @Column({ field: 'list_price_bob', type: DataType.DECIMAL(12, 2), allowNull: false })
  declare listPriceBob: string;

  @Column({ field: 'operation_number', type: DataType.TEXT, allowNull: false })
  declare operationNumber: string;

  @Column({ field: 'operation_key', type: DataType.TEXT, allowNull: false })
  declare operationKey: string;

  @Column({ field: 'paid_at', type: DataType.DATE, allowNull: true })
  declare paidAt: Date | null;

  @Column({ field: 'origin_key', type: DataType.TEXT, allowNull: true })
  declare originKey: string | null;

  @Column({ field: 'status', type: DataType.TEXT, allowNull: false, defaultValue: 'OPEN' })
  declare status: CreationOptional<string>;

  @Column({ field: 'rejection_reason', type: DataType.TEXT, allowNull: true })
  declare rejectionReason: string | null;

  @Column({ field: 'claimed_at', type: DataType.DATE, allowNull: false })
  declare claimedAt: CreationOptional<Date>;

  @Column({ field: 'resolved_at', type: DataType.DATE, allowNull: true })
  declare resolvedAt: Date | null;

  @Column({ field: 'resolved_by', type: DataType.TEXT, allowNull: true })
  declare resolvedBy: string | null;

  @Column({ field: 'subscriber_payment_id', type: DataType.UUID, allowNull: true })
  declare subscriberPaymentId: string | null;

  @Column({ field: 'duplicate_of_payment_id', type: DataType.UUID, allowNull: true })
  declare duplicateOfPaymentId: string | null;

  @Column({ field: 'duplicate_of_claim_id', type: DataType.UUID, allowNull: true })
  declare duplicateOfClaimId: string | null;

  @Column({ field: 'operator_note', type: DataType.TEXT, allowNull: true })
  declare operatorNote: string | null;
}
