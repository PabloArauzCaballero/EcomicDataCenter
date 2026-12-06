import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Actor, ActorRole } from './actor';

export const PUBLIC_ROUTE = 'public-route';
export const REQUIRED_ROLES = 'required-roles';
export const COLLECTOR_KEY_ROUTE = 'collector-key-route';

export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const Roles = (...roles: ActorRole[]) => SetMetadata(REQUIRED_ROLES, roles);

/**
 * Marks a route the hosted collector (ADR 0016) writes through, so that the
 * shared `AGENT_INGESTION_KEY` is accepted there even when `AUTH_MODE=jwks`.
 *
 * It widens nothing else: the key still yields the single ingestion-agent
 * identity, the roles guard still applies, and every route without this mark
 * (accounts, payments, review, governance) accepts only a verified JWT. Put it
 * on the handful of ingestion handlers the daily collector calls and nowhere else.
 */
export const AcceptsCollectorKey = () => SetMetadata(COLLECTOR_KEY_ROUTE, true);

export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Actor => {
    const request = context.switchToHttp().getRequest<FastifyRequest & { actor: Actor }>();
    return request.actor;
  },
);
