import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ACTOR_ROLES } from '../../common/auth/actor';
import { Roles } from '../../common/auth/auth.decorators';
import {
  AccountNotEntitledError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
} from '../../common/errors/application.error';
import { RequestId } from '../../common/http/request-id.decorator';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import type { AdminEnvelope } from './admin.envelope';
import { DeploymentIdentity } from './deployment-identity';
import { INVITE_WINDOW_HOURS } from './subscriber-invite-limit';
import { holdUntilFloor } from './subscriber-invite-timing';
import { SubscriberMemberRepository } from './subscriber-member.repository';
import { SubscriberSignInService } from './subscriber-sign-in.service';
import { answer } from './subscription-envelope';
import { toMemberSummary } from './subscription-member-row';
import { hashPassword, issueToken, storedForm } from './subscription-secrets';
import {
  accountParamsSchema,
  memberCreationSchema,
  memberParamsSchema,
  passwordChangeSchema,
  type MemberCreation,
  type PasswordChange,
} from './subscription.schemas';

type AccountParams = { subscriberAccountId: string };
type MemberParams = { subscriberAccountId: string; memberId: string };

/**
 * The owner's team, as the customer area manages it.
 *
 * Every route takes `SITE_SUBSCRIPTIONS`. The seats come from the account's own
 * plan, held by the core (a `maxMembers` in the body is ignored); the core
 * counts ACTIVE members under the account's row lock and answers 409 at the
 * limit. An e-mail may name an owner or a member, never both.
 *
 * Inviting answers 202 with the same body whether or not the address already
 * belongs to a customer (SEG-07): `{ accepted, inviteToken, inviteExpiresAt }`.
 * The token is real when a member was created and a random decoy, never stored,
 * when the address is taken; the site mails it either way. This REDUCES address
 * enumeration, it does not remove it: the HTTP answer is identical, but a
 * signed-in owner can still infer the state from the member list and the seats
 * (a created member shows up and takes a seat; a decoy does not). The residual
 * risk is accepted and bounded by the per-account limit of ten invitations in
 * 24 hours. Passwords, tokens and e-mails are never logged.
 */
@ApiTags('Subscriptions')
@ApiBearerAuth()
@Controller('site/subscriptions')
export class SiteSubscriberMembersController {
  constructor(
    private readonly identity: DeploymentIdentity,
    private readonly members: SubscriberMemberRepository,
    private readonly signIns: SubscriberSignInService,
  ) {}

  @Get('accounts/:subscriberAccountId/members')
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({ operationId: 'listSubscriberMembers', summary: 'Members of an account' })
  async list(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const rows = await this.members.list(params.subscriberAccountId);
    if (!rows) throw new NotFoundError('Subscriber account', params.subscriberAccountId);
    return answer(this.identity, { items: rows.map(toMemberSummary) }, requestId);
  }

  @Post('accounts/:subscriberAccountId/members')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({ operationId: 'addSubscriberMember', summary: 'Invite a member' })
  async add(
    @Param(new ZodValidationPipe(accountParamsSchema)) params: AccountParams,
    @Body(new ZodValidationPipe(memberCreationSchema)) body: MemberCreation,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const id = params.subscriberAccountId;
    const startedAt = Date.now();
    const token = issueToken();
    const result = await this.members.add(id, body, storedForm(token));
    if (result.outcome === 'NO_ACCOUNT') throw new NotFoundError('Subscriber account', id);
    if (result.outcome === 'NOT_ENTITLED') {
      throw new AccountNotEntitledError(
        'The account has no active plan, so it cannot invite members',
      );
    }
    if (result.outcome === 'LIMIT_REACHED') {
      throw new ConflictError('The plan has no seat left for another member', {
        reason: 'LIMIT_REACHED',
        active: result.active,
        maxMembers: result.maxMembers,
      });
    }
    if (result.outcome === 'RATE_LIMITED') {
      // Distinguishable from the 202 on purpose, and safe to be: the count is
      // taken before the e-mail is looked at, so it says nothing about it.
      throw new TooManyRequestsError('Too many invitations in the last 24 hours', {
        reason: 'INVITE_RATE_LIMIT',
        limit: result.limit,
        windowHours: INVITE_WINDOW_HOURS,
      });
    }
    // The two outcomes that depend on the address leave only after the same
    // floor, so their different database work cannot be timed.
    await holdUntilFloor(startedAt);
    // CREATED and EMAIL_IN_USE answer alike over HTTP, so the response itself
    // does not say whether the address is already a customer's; when it is,
    // `token` is a decoy that was never stored. The member list still shows the
    // difference to the owner (accepted residual risk, see the class comment).
    return answer(
      this.identity,
      {
        accepted: true,
        inviteToken: token.token,
        inviteExpiresAt: token.expiresAt.toISOString(),
      },
      requestId,
    );
  }

  @Get('accounts/:subscriberAccountId/members/:memberId')
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({ operationId: 'getSubscriberMember', summary: 'One member, with its version' })
  async member(
    @Param(new ZodValidationPipe(memberParamsSchema)) params: MemberParams,
    @RequestId() requestId: string,
  ): Promise<AdminEnvelope<unknown>> {
    const row = await this.members.find(params.subscriberAccountId, params.memberId);
    if (!row) throw new NotFoundError('Subscriber member', params.memberId);
    return answer(this.identity, { member: toMemberSummary(row) }, requestId);
  }

  @Post('accounts/:subscriberAccountId/members/:memberId/remove')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({ operationId: 'removeSubscriberMember', summary: 'Remove a member' })
  async remove(
    @Param(new ZodValidationPipe(memberParamsSchema)) params: MemberParams,
  ): Promise<void> {
    const removed = await this.members.remove(params.subscriberAccountId, params.memberId);
    if (!removed) throw new NotFoundError('Subscriber member', params.memberId);
  }

  @Post('accounts/:subscriberAccountId/members/:memberId/password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(ACTOR_ROLES.SITE_SUBSCRIPTIONS)
  @ApiOperation({
    operationId: 'changeSubscriberMemberPassword',
    summary: "Change a member's password",
  })
  async changePassword(
    @Param(new ZodValidationPipe(memberParamsSchema)) params: MemberParams,
    @Body(new ZodValidationPipe(passwordChangeSchema)) body: PasswordChange,
  ): Promise<void> {
    const { subscriberAccountId, memberId } = params;
    const target = { kind: 'MEMBER', subscriberAccountId, memberId } as const;
    const found = await this.signIns.confirmPassword(target, body.currentPassword);
    if (!found) throw new NotFoundError('Subscriber member', memberId);
    await this.members.setPassword(
      subscriberAccountId,
      memberId,
      await hashPassword(body.newPassword),
    );
  }
}
