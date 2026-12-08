import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ACTOR_ROLES, type Actor } from '../../common/auth/actor';
import { CurrentActor, Roles } from '../../common/auth/auth.decorators';
import { NotFoundError } from '../../common/errors/application.error';
import { RequestId } from '../../common/http/request-id.decorator';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { paginate } from './admin-cursor';
import type { AdminEnvelope } from './admin.envelope';
import { DeploymentIdentity } from './deployment-identity';
import { PaymentClaimReadRepository } from './payment-claim-read.repository';
import { PaymentClaimResolutionService } from './payment-claim-resolution.service';
import { toAdminClaim } from './payment-claim-row';
import {
  claimListQuerySchema,
  claimParamsSchema,
  claimRejectionSchema,
  claimVerificationSchema,
  type ClaimListQuery,
  type ClaimParams,
  type ClaimRejection,
  type ClaimVerification,
} from './payment-claim.schemas';
import { paymentNotice, toPaymentItem } from './subscriber-payment-view';
import { toAccountSummary } from './subscription-account-row';
import { answer } from './subscription-envelope';

/**
 * The operator's queue of «ya pagué» claims («Pagos por verificar»).
 *
 * `SUBSCRIPTION_ADMIN` only, like the payments: a claim holds an account's
 * e-mail and what somebody says they paid. Verifying a claim records the payment
 * with the very rules of `POST /accounts/{id}/payments` and marks the claim in
 * the same transaction; rejecting it records nothing in the ledger. Nothing here
 * activates a plan by itself: only the operator, after checking their Yape app.
 */
@ApiTags('Subscriptions')
@ApiBearerAuth()
@Controller('admin/subscriptions')
export class AdminPaymentClaimsController {
  constructor(
    private readonly identity: DeploymentIdentity,
    private readonly reads: PaymentClaimReadRepository,
    private readonly resolution: PaymentClaimResolutionService,
  ) {}

  @Get('claims')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'listPaymentClaims',
    summary: 'Payment claims: the OPEN queue oldest first, with counts',
  })
  async list(
    @Query(new ZodValidationPipe(claimListQuerySchema)) query: ClaimListQuery,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const { rows, total, counts, newSince } = await this.reads.list(query);
    const page = paginate(rows, query.pageSize, (row) => ({
      occurredAt: row.claimed_at_key,
      identifier: row.subscriber_payment_claim_id,
    }));
    return answer(
      this.identity,
      {
        items: page.items.map(toAdminClaim),
        total,
        counts,
        newSince,
        nextCursor: page.nextCursor,
      },
      requestId,
    );
  }

  @Get('claims/:claimId')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({ operationId: 'getPaymentClaim', summary: 'One payment claim' })
  async get(
    @Param(new ZodValidationPipe(claimParamsSchema)) params: ClaimParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const row = await this.reads.findById(params.claimId);
    if (!row) throw new NotFoundError('Payment claim', params.claimId);
    return answer(this.identity, { claim: toAdminClaim(row) }, requestId);
  }

  @Post('claims/:claimId/verify')
  @HttpCode(HttpStatus.CREATED)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'verifyPaymentClaim',
    summary: 'Verify a claim: record the payment and mark the claim, in one transaction',
  })
  async verify(
    @Param(new ZodValidationPipe(claimParamsSchema)) params: ClaimParams,
    @Body(new ZodValidationPipe(claimVerificationSchema)) body: ClaimVerification,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const { claim, recorded } = await this.resolution.verify(params.claimId, body, actor.subject);
    return answer(
      this.identity,
      {
        claim: toAdminClaim(claim),
        payment: toPaymentItem(recorded.payment),
        account: toAccountSummary(recorded.account),
        notice: paymentNotice(recorded),
      },
      requestId,
    );
  }

  @Post('claims/:claimId/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'rejectPaymentClaim',
    summary: 'Reject a claim with a reason; nothing is recorded in the ledger',
  })
  async reject(
    @Param(new ZodValidationPipe(claimParamsSchema)) params: ClaimParams,
    @Body(new ZodValidationPipe(claimRejectionSchema)) body: ClaimRejection,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const claim = await this.resolution.reject(params.claimId, body, actor.subject);
    return answer(this.identity, { claim: toAdminClaim(claim) }, requestId);
  }
}
