import { CreationOptional, InferAttributes, InferCreationAttributes } from 'sequelize';
import { Column, DataType, Model, Table } from 'sequelize-typescript';

@Table({
  tableName: 'subscriber_reference_claim',
  schema: 'operations',
  timestamps: false,
  underscored: true,
})
export class SubscriberReferenceClaimModel extends Model<
  InferAttributes<SubscriberReferenceClaimModel>,
  InferCreationAttributes<SubscriberReferenceClaimModel>
> {
  @Column({ field: 'reference_key', type: DataType.TEXT, allowNull: false, primaryKey: true })
  declare referenceKey: string;

  @Column({ field: 'subscriber_payment_id', type: DataType.UUID, allowNull: false, unique: true })
  declare subscriberPaymentId: string;

  @Column({ field: 'subscriber_account_id', type: DataType.UUID, allowNull: false })
  declare subscriberAccountId: string;

  @Column({ field: 'claimed_at', type: DataType.DATE, allowNull: false })
  declare claimedAt: CreationOptional<Date>;
}
