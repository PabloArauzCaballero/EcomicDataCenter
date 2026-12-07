import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Environment } from '../../../config/environment';
import { ACTOR_ROLES, type Actor } from '../actor';
import {
  HOSTED_COLLECTOR_ORGANIZATION_ID,
  HOSTED_COLLECTOR_SUBJECT,
} from '../hosted-collector.actor';
import { COLLECTOR_KEY_ROUTE } from '../auth.decorators';
import { JwtAuthGuard } from '../jwt-auth.guard';

const COLLECTOR_KEY = 'BiHDBaxsivqe4nT1UmWmL4qJgTArzPZAr6iN7WWs';

interface GuardedRequest {
  headers: Record<string, string | undefined>;
  actor?: Actor;
}

function createReflector(collectorKeyRoute = false): Reflector {
  return {
    getAllAndOverride: (key: string): boolean | undefined =>
      key === COLLECTOR_KEY_ROUTE && collectorKeyRoute ? true : undefined,
  } as unknown as Reflector;
}

const reflector = createReflector();

function createContext(request: GuardedRequest): ExecutionContext {
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function createGuard(
  mode: Environment['AUTH_MODE'],
  key?: string,
  allowInsecureLocal = mode === 'disabled',
  routeReflector: Reflector = reflector,
): JwtAuthGuard {
  return new JwtAuthGuard(routeReflector, {
    AUTH_MODE: mode,
    AGENT_INGESTION_KEY: key,
    ALLOW_INSECURE_AUTH_FOR_LOCAL: allowInsecureLocal,
  } as unknown as Environment);
}

function requestWith(authorization?: string): GuardedRequest {
  return { headers: authorization === undefined ? {} : { authorization } };
}

describe('JwtAuthGuard', () => {
  describe('shared-key collector mode', () => {
    it('admits the collector that presents the configured key', async () => {
      const request = requestWith(`Bearer ${COLLECTOR_KEY}`);

      await expect(
        createGuard('agent_key', COLLECTOR_KEY).canActivate(createContext(request)),
      ).resolves.toBe(true);

      expect(request.actor).toEqual({
        subject: HOSTED_COLLECTOR_SUBJECT,
        roles: [ACTOR_ROLES.INGESTION_AGENT],
        organizationId: HOSTED_COLLECTOR_ORGANIZATION_ID,
      });
    });

    it('rejects a caller that sends no credential at all', async () => {
      await expect(
        createGuard('agent_key', COLLECTOR_KEY).canActivate(createContext(requestWith())),
      ).rejects.toThrow('A valid collector key is required');
    });

    it('rejects a wrong key of the very same length', async () => {
      const forged = `Bearer ${'x'.repeat(COLLECTOR_KEY.length)}`;

      await expect(
        createGuard('agent_key', COLLECTOR_KEY).canActivate(createContext(requestWith(forged))),
      ).rejects.toThrow('A valid collector key is required');
    });

    it('rejects a key sent outside the bearer scheme', async () => {
      await expect(
        createGuard('agent_key', COLLECTOR_KEY).canActivate(
          createContext(requestWith(COLLECTOR_KEY)),
        ),
      ).rejects.toThrow('A valid collector key is required');
    });

    it('refuses every caller when no key is configured', async () => {
      const request = requestWith(`Bearer ${COLLECTOR_KEY}`);

      await expect(createGuard('agent_key').canActivate(createContext(request))).rejects.toThrow(
        'A valid collector key is required',
      );
    });
  });

  it('still impersonates every role only in the local development mode', async () => {
    const request = requestWith();

    await createGuard('disabled').canActivate(createContext(request));

    expect(request.actor?.roles).toEqual(Object.values(ACTOR_ROLES));
  });

  it('refuses to be built in the impersonating mode without the explicit local opt-in', () => {
    expect(() => createGuard('disabled', undefined, false)).toThrow(
      'ALLOW_INSECURE_AUTH_FOR_LOCAL',
    );
  });

  it('never gives the collector key the roles that record payments or read customers', async () => {
    const request = requestWith(`Bearer ${COLLECTOR_KEY}`);

    await createGuard('agent_key', COLLECTOR_KEY).canActivate(createContext(request));

    expect(request.actor?.roles).not.toContain(ACTOR_ROLES.SUBSCRIPTION_ADMIN);
    expect(request.actor?.roles).not.toContain(ACTOR_ROLES.SITE_SUBSCRIPTIONS);
  });

  it('rejects an anonymous caller when a real identity provider is configured', async () => {
    await expect(createGuard('jwks').canActivate(createContext(requestWith()))).rejects.toThrow(
      'A valid bearer token is required',
    );
  });

  describe('shared collector key next to an identity provider (ADR 0016)', () => {
    const ingestionRoute = createReflector(true);
    const guardFor = (route: Reflector, key: string | null = COLLECTOR_KEY): JwtAuthGuard =>
      createGuard('jwks', key ?? undefined, false, route);

    it('admits the collector key on a route marked for ingestion, with the narrow identity', async () => {
      const request = requestWith(`Bearer ${COLLECTOR_KEY}`);

      await expect(guardFor(ingestionRoute).canActivate(createContext(request))).resolves.toBe(
        true,
      );

      expect(request.actor).toEqual({
        subject: HOSTED_COLLECTOR_SUBJECT,
        roles: [ACTOR_ROLES.INGESTION_AGENT],
        organizationId: HOSTED_COLLECTOR_ORGANIZATION_ID,
      });
    });

    it('refuses the same key on every route that is not marked (accounts, payments, review)', async () => {
      const request = requestWith(`Bearer ${COLLECTOR_KEY}`);

      await expect(
        guardFor(createReflector(false)).canActivate(createContext(request)),
      ).rejects.toThrow('Authentication provider is not configured');
      expect(request.actor).toBeUndefined();
    });

    it('does nothing for the key when none is configured', async () => {
      const request = requestWith(`Bearer ${COLLECTOR_KEY}`);

      await expect(
        guardFor(ingestionRoute, null).canActivate(createContext(request)),
      ).rejects.toThrow('Authentication provider is not configured');
    });

    it('rejects a wrong key of the same length on a marked route', async () => {
      const forged = `Bearer ${'x'.repeat(COLLECTOR_KEY.length)}`;

      await expect(
        guardFor(ingestionRoute).canActivate(createContext(requestWith(forged))),
      ).rejects.toThrow('Authentication provider is not configured');
    });

    it('still demands a bearer on a marked route when nothing is sent', async () => {
      await expect(
        guardFor(ingestionRoute).canActivate(createContext(requestWith())),
      ).rejects.toThrow('A valid bearer token is required');
    });
  });
});
