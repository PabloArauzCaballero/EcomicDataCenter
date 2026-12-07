import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ACTOR_ROLES } from '../../common/auth/actor';
import { Roles } from '../../common/auth/auth.decorators';
import { RequestId } from '../../common/http/request-id.decorator';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import type { AdminEnvelope } from './admin.envelope';
import { DeploymentIdentity } from './deployment-identity';
import { PaymentClaimReadRepository } from './payment-claim-read.repository';
import { toSiteClaim } from './payment-claim-row';
import { PaymentClaimRepository } from './payment-claim.repository';
import {
  claimCreationSchema,
  claimStatusQuerySchema,
  type ClaimCreation,
  type ClaimStatusQuery,
} from './payment-claim.schemas';
import { answer } from './subscription-envelope';

/**
 * «Ya pagué», as the public site files it.
 *
 * The customer pays the Yape QR with the order code as the message and then says
 * so; Yape does not notify anybody. What arrives here is a claim, never a
 * payment: it creates a row for the operator and changes no account, no
 * `paid_until` and no plan. The site limits claims per IP and per account at its
 * own edge; the core adds its own backstops (`CLAIM_LIMITS`). Only the site's
 * machine role, `SITE_SUBSCRIPTIONS`, may call these, and what it reads back is
 * the state of the claim it asks about, never another customer's.
 */
@ApiTags('Subscriptions')
@ApiBearerAuth()
@Controller('site/subscriptions')
export class SitePaymentClaimsController {
  constructor(
    private readonly identity: DeploymentIdentity,
    private readonly claims: PaymentClaimRepository,
    private readonly reads: PaymentClaimReadRepository,
  ) {}

  @Post('claims')
  @HttpCode(HttpStatus.CREATED)
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({
    operationId: 'filePaymentClaim',
    summary: 'File a «ya pagué» claim for an order; it never activates anything',
  })
  async file(
    @Body(new ZodValidationPipe(claimCreationSchema)) body: ClaimCreation,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const row = await this.claims.create(body);
    return answer(this.identity, { claim: toSiteClaim(row) }, requestId);
  }

  @Get('claims')
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({
    operationId: 'getPaymentClaimStatus',
    summary: 'State of the caller’s own claim of an order, or null',
  })
  async status(
    @Query(new ZodValidationPipe(claimStatusQuerySchema)) query: ClaimStatusQuery,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const row = await this.reads.latestForOrder(query.orderCode, {
      subscriberAccountId: query.subscriberAccountId,
      serviceInquiryId: query.serviceInquiryId,
    });
    return answer(this.identity, { claim: row ? toSiteClaim(row) : null }, requestId);
  }
}
