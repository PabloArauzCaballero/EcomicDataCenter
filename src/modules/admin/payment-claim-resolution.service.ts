import { Inject, Injectable } from '@nestjs/common';
import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../common/errors/application.error';
import { WRITER_DATABASE } from '../../database/database.tokens';
import { PaymentClaimReadRepository } from './payment-claim-read.repository';
import { CLAIM_SELECT, type ClaimRow } from './payment-claim-row';
import { canTransition } from './payment-claim-rules';
import type { ClaimRejection, ClaimVerification } from './payment-claim.schemas';
import { lockAccount, type RecordedPayment } from './subscriber-payment-row';
import { SubscriberPaymentRepository } from './subscriber-payment.repository';
import type { Payment } from './subscription.schemas';

export interface VerifiedClaim {
  readonly claim: ClaimRow;
  readonly recorded: RecordedPayment;
}

/**
 * Closes a claim: the operator checked the transfer in their Yape app and either
 * verifies it or rejects it. A claim leaves OPEN once and never changes after.
 *
 * Verifying records the payment with `SubscriberPaymentRepository.recordPayment`
 * (the same rules as every payment: period computed by the core, the 409 for a
 * reference that a payment that stands already holds, the 422 for an amount that
 * is not the list price) inside the transaction that also marks the claim
 * VERIFIED and links the payment. They commit together or not at all: a refusal
 * of the payment leaves the claim OPEN and nothing in the ledger. The claim row
 * is locked first, so two operators verifying the same claim are decided one
 * after the other and the second finds it resolved.
 */
@Injectable()
export class PaymentClaimResolutionService {
  constructor(
    @Inject(WRITER_DATABASE) private readonly writer: Sequelize,
    private readonly ledger: SubscriberPaymentRepository,
    private readonly reads: PaymentClaimReadRepository,
  ) {}

  async verify(
    claimId: string,
    body: ClaimVerification,
    resolvedBy: string,
    now: Date = new Date(),
  ): Promise<VerifiedClaim> {
    const recorded = await this.writer.transaction(async (transaction) => {
      const claim = await this.lockOpenClaim(transaction, claimId, 'VERIFIED');
      const accountId = this.accountOf(claim, body.subscriberAccountId);
      const account = await lockAccount(this.writer, accountId, transaction);
      if (!account) throw new NotFoundError('Subscriber account', accountId);
      if (
        account.plan_code !== claim.plan_code ||
        account.billing_period !== claim.billing_period
      ) {
        throw new ConflictError(
          'The claim is for a different plan or period than the account has: change the account first',
          {
            reason: 'CLAIM_PLAN_MISMATCH',
            claimPlanCode: claim.plan_code,
            claimBillingPeriod: claim.billing_period,
            accountPlanCode: account.plan_code,
            accountBillingPeriod: account.billing_period,
          },
        );
      }
      const result = await this.ledger.recordPayment(
        accountId,
        this.paymentOf(claim, body),
        resolvedBy,
        now,
        transaction,
      );
      if (!result) throw new NotFoundError('Subscriber account', accountId);
      const updated = await this.writer.query<{ id: string }>(
        `UPDATE operations.subscriber_payment_claim
            SET status = 'VERIFIED', subscriber_account_id = CAST(:accountId AS uuid),
                subscriber_payment_id = CAST(:paymentId AS uuid), resolved_at = clock_timestamp(),
                resolved_by = :resolvedBy, operator_note = CAST(:note AS text)
          WHERE subscriber_payment_claim_id = CAST(:claimId AS uuid) AND status = 'OPEN'
          RETURNING subscriber_payment_claim_id::text AS id`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            claimId,
            accountId,
            paymentId: result.payment.subscriber_payment_id,
            resolvedBy: resolvedBy.slice(0, 200),
            note: body.note ?? null,
          },
        },
      );
      if (updated.length === 0) throw this.notOpen(claim);
      return result;
    });
    return { claim: await this.read(claimId), recorded };
  }

  async reject(claimId: string, body: ClaimRejection, resolvedBy: string): Promise<ClaimRow> {
    await this.writer.transaction(async (transaction) => {
      const claim = await this.lockOpenClaim(transaction, claimId, 'REJECTED');
      const updated = await this.writer.query<{ id: string }>(
        `UPDATE operations.subscriber_payment_claim
            SET status = 'REJECTED', rejection_reason = :reason, resolved_at = clock_timestamp(),
                resolved_by = :resolvedBy
          WHERE subscriber_payment_claim_id = CAST(:claimId AS uuid) AND status = 'OPEN'
          RETURNING subscriber_payment_claim_id::text AS id`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: { claimId, reason: body.reason, resolvedBy: resolvedBy.slice(0, 200) },
        },
      );
      if (updated.length === 0) throw this.notOpen(claim);
    });
    return this.read(claimId);
  }

  private async read(claimId: string): Promise<ClaimRow> {
    const row = await this.reads.findById(claimId);
    if (!row) throw new NotFoundError('Payment claim', claimId);
    return row;
  }

  /** Locks the claim and refuses one that is missing or no longer allowed to become `to`. */
  private async lockOpenClaim(
    transaction: Transaction,
    claimId: string,
    to: 'VERIFIED' | 'REJECTED',
  ): Promise<ClaimRow> {
    const rows = await this.writer.query<ClaimRow>(
      `${CLAIM_SELECT} WHERE c.subscriber_payment_claim_id = CAST(:claimId AS uuid)
        FOR UPDATE OF c`,
      { type: QueryTypes.SELECT, transaction, replacements: { claimId } },
    );
    const claim = rows[0];
    if (!claim) throw new NotFoundError('Payment claim', claimId);
    if (!canTransition(claim.status, to)) throw this.notOpen(claim);
    return claim;
  }

  private notOpen(claim: ClaimRow): ConflictError {
    return new ConflictError('This payment claim was already resolved', {
      reason: 'CLAIM_NOT_OPEN',
      status: claim.status,
      resolvedAt: claim.resolved_at ? claim.resolved_at.toISOString() : null,
      subscriberPaymentId: claim.subscriber_payment_id,
    });
  }

  /** The account a claim is verified against: its own, or the one the operator names for an unlinked claim. */
  private accountOf(claim: ClaimRow, named: string | undefined): string {
    if (claim.subscriber_account_id !== null) {
      if (named !== undefined && named !== claim.subscriber_account_id) {
        throw new ConflictError('The claim already belongs to another account', {
          reason: 'CLAIM_ACCOUNT_MISMATCH',
          subscriberAccountId: claim.subscriber_account_id,
        });
      }
      return claim.subscriber_account_id;
    }
    if (named === undefined) {
      throw new BusinessRuleError(
        'The claim names no account yet: open the account and verify again naming it',
        { reason: 'CLAIM_ACCOUNT_REQUIRED', orderCode: claim.order_code },
      );
    }
    return named;
  }

  /**
   * The payment the operator records for the claim: the reference defaults to the
   * operation number the customer gave and the amount to the list price. Without
   * an override of `coversUntil` a reason that names the claim is added, so the
   * ledger row and the account's history say where the payment came from; with
   * one, the operator's own reason is what the rules require and nothing is
   * filled in.
   */
  private paymentOf(claim: ClaimRow, body: ClaimVerification): Payment {
    const reason =
      body.reason ??
      (body.coversUntil === undefined
        ? `Pago reclamado por el cliente (reclamo ${claim.subscriber_payment_claim_id})`
        : undefined);
    return {
      amountBob: body.amountBob ?? Number(claim.list_price_bob),
      reference: body.reference ?? claim.operation_number,
      method: body.method,
      confirmAmountMismatch: body.confirmAmountMismatch,
      ...(body.coversUntil === undefined ? {} : { coversUntil: body.coversUntil }),
      ...(reason === undefined ? {} : { reason }),
    };
  }
}
