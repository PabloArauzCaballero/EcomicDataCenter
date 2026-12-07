import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ACTOR_ROLES, type Actor } from '../../common/auth/actor';
import { CurrentActor, Roles } from '../../common/auth/auth.decorators';
import { ConflictError, NotFoundError } from '../../common/errors/application.error';
import { RequestId } from '../../common/http/request-id.decorator';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { paginate } from './admin-cursor';
import type { AdminEnvelope } from './admin.envelope';
import { DeploymentIdentity } from './deployment-identity';
import { answer } from './subscription-envelope';
import { SubscriberAdminRepository } from './subscriber-admin.repository';
import { SubscriberMemberRepository } from './subscriber-member.repository';
import { assertVoided, paymentNotice, toEventItem, toPaymentItem } from './subscriber-payment-view';
import { SubscriberPaymentRepository } from './subscriber-payment.repository';
import { SubscriberSessionRepository } from './subscriber-session.repository';
import { toAccountSummary } from './subscription-account-row';
import { toMemberSummary } from './subscription-member-row';
import { issueToken, storedForm } from './subscription-secrets';
import {
  accountCreationSchema,
  accountListQuerySchema,
  accountParamsSchema,
  accountUpdateSchema,
  paymentParamsSchema,
  paymentSchema,
  paymentVoidSchema,
  tokenRequestSchema,
  USAGE_KINDS,
  type AccountCreation,
  type AccountListQuery,
  type AccountUpdate,
  type Payment,
  type PaymentVoid,
  type TokenRequest,
} from './subscription.schemas';

type AccountParams = { subscriberAccountId: string };
type PaymentParams = { subscriberAccountId: string; subscriberPaymentId: string };
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The operator's console over paying subscribers.
 *
 * Every route takes `SUBSCRIPTION_ADMIN` and nothing else: these rows hold a
 * person's e-mail and the money they paid, and no analyst, steward or site
 * identity has a reason to read or change them. Activation and reset tokens are
 * returned once, here, for the operator to hand to the customer; only their
 * SHA-256 is stored.
 */
@ApiTags('Subscriptions')
@ApiBearerAuth()
@Controller('admin/subscriptions')
export class AdminSubscriptionsController {
  constructor(
    private readonly identity: DeploymentIdentity,
    private readonly register: SubscriberAdminRepository,
    private readonly ledger: SubscriberPaymentRepository,
    private readonly sessions: SubscriberSessionRepository,
    private readonly members: SubscriberMemberRepository,
  ) {}

  @Get('accounts')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({ operationId: 'listSubscriberAccounts', summary: 'Subscribers, newest first' })
  async list(
    @Query(new ZodValidationPipe(accountListQuerySchema)) query: AccountListQuery,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const rows = await this.register.list(query);
    const page = paginate(rows, query.pageSize, (row) => ({
      occurredAt: row.created_at_key,
      identifier: row.subscriber_account_id,
    }));
    const usage = await this.register.currentUsage(
      page.items.map((row) => row.subscriber_account_id),
    );
    const items = page.items.map((row) => {
      const counts = usage.get(row.subscriber_account_id);
      return {
        account: toAccountSummary(row),
        usage: USAGE_KINDS.map((usageKind) => ({ usageKind, used: counts?.get(usageKind) ?? 0 })),
      };
    });
    return answer(this.identity, { items, nextCursor: page.nextCursor }, requestId);
  }

  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({ operationId: 'createSubscriberAccount', summary: 'Open an account' })
  async create(
    @Body(new ZodValidationPipe(accountCreationSchema)) body: AccountCreation,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const now = new Date();
    const trial = body.trialDays > 0;
    const paidUntil = trial ? new Date(now.getTime() + body.trialDays * DAY_MS) : null;
    const token = issueToken(now);
    const account = await this.register.create(
      body,
      trial ? 'TRIAL' : 'PENDING',
      paidUntil,
      storedForm(token),
    );
    if (!account) {
      throw new ConflictError('This e-mail already belongs to an account or a member');
    }
    return answer(
      this.identity,
      {
        account: toAccountSummary(account),
        activationToken: token.token,
        activationExpiresAt: token.expiresAt.toISOString(),
      },
      requestId,
    );
  }

  @Patch('accounts/:subscriberAccountId')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'updateSubscriberAccount',
    summary: 'Change plan, state, data, lock',
  })
  async update(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @Body(new ZodValidationPipe(accountUpdateSchema)) change: AccountUpdate,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const account = await this.register.update(params.subscriberAccountId, change, actor.subject);
    if (!account) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(this.identity, { account: toAccountSummary(account) }, requestId);
  }

  @Post('accounts/:subscriberAccountId/payments')
  @HttpCode(HttpStatus.CREATED)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'recordSubscriberPayment',
    summary: 'Record a payment; the core computes the period it buys',
  })
  async recordPayment(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @Body(new ZodValidationPipe(paymentSchema)) payment: Payment,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const result = await this.ledger.recordPayment(
      params.subscriberAccountId,
      payment,
      actor.subject,
    );
    if (!result) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(
      this.identity,
      {
        payment: toPaymentItem(result.payment),
        account: toAccountSummary(result.account),
        notice: paymentNotice(result),
      },
      requestId,
    );
  }

  @Post('accounts/:subscriberAccountId/payments/:subscriberPaymentId/void')
  @HttpCode(HttpStatus.CREATED)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'voidSubscriberPayment',
    summary: 'Reverse a payment and recompute paid_until from the ledger',
  })
  async voidPayment(
    @Param(new ZodValidationPipe(paymentParamsSchema)) params: PaymentParams,
    @Body(new ZodValidationPipe(paymentVoidSchema)) body: PaymentVoid,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const result = await this.ledger.voidPayment(
      params.subscriberAccountId,
      params.subscriberPaymentId,
      body.reason,
      actor.subject,
    );
    assertVoided(result, params.subscriberAccountId, params.subscriberPaymentId);
    return answer(
      this.identity,
      { reversal: toPaymentItem(result.reversal), account: toAccountSummary(result.account) },
      requestId,
    );
  }

  @Get('accounts/:subscriberAccountId/payments')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({ operationId: 'listSubscriberPayments', summary: 'Payments of one account' })
  async payments(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const rows = await this.ledger.listPayments(params.subscriberAccountId);
    return answer(
      this.identity,
      { items: rows.map(toPaymentItem) },
      requestId,
      rows[0]?.recorded_at ?? null,
    );
  }

  @Get('accounts/:subscriberAccountId/events')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'listSubscriberAccountEvents',
    summary: 'History of plan, state and payment changes of one account',
  })
  async events(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const rows = await this.ledger.listEvents(params.subscriberAccountId);
    if (!rows) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(
      this.identity,
      { items: rows.map(toEventItem) },
      requestId,
      rows[0]?.occurred_at ?? null,
    );
  }

  @Post('accounts/:subscriberAccountId/tokens')
  @HttpCode(HttpStatus.CREATED)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'issueSubscriberToken',
    summary: 'Issue an activation or reset token',
  })
  async issueToken(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @Body(new ZodValidationPipe(tokenRequestSchema)) body: TokenRequest,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const token = issueToken(new Date(), body.purpose);
    const stored = await this.register.issueToken(
      params.subscriberAccountId,
      body.purpose,
      storedForm(token),
    );
    if (!stored) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(
      this.identity,
      { token: token.token, expiresAt: token.expiresAt.toISOString() },
      requestId,
    );
  }

  @Post('accounts/:subscriberAccountId/sessions/revoke')
  @HttpCode(HttpStatus.OK)
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({
    operationId: 'revokeSubscriberAccountSessions',
    summary: 'End the sessions of the owner and every member',
  })
  async revokeSessions(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const account = await this.sessions.revoke(params.subscriberAccountId, true);
    if (!account) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(this.identity, { account: toAccountSummary(account) }, requestId);
  }

  @Get('accounts/:subscriberAccountId/members')
  @Roles(ACTOR_ROLES.SUBSCRIPTION_ADMIN)
  @ApiOperation({ operationId: 'listSubscriberAccountMembers', summary: 'Members of one account' })
  async listMembers(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const rows = await this.members.list(params.subscriberAccountId);
    if (!rows) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(this.identity, { items: rows.map(toMemberSummary) }, requestId);
  }
}
