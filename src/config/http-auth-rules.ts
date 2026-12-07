import type { RawEnvironment, RuleContext } from './environment';
import { insecureAuthRefusal, isLoopbackHost } from './insecure-auth-gate';

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/**
 * Rules for a process that answers HTTP requests: how a caller proves who it
 * is. Batch commands (migrate, seeds, refresh-*) never authenticate anyone and
 * so do not run these, which is what lets `migrate` boot on a host where the
 * identity provider variables are not injected.
 */
export function applyHttpAuthRules(environment: RawEnvironment, context: RuleContext): void {
  if (environment.AUTH_MODE === 'disabled') {
    if (environment.NODE_ENV === 'production') {
      context.addIssue({
        code: 'custom',
        path: ['AUTH_MODE'],
        message: 'AUTH_MODE=disabled is forbidden in production',
      });
    } else if (!environment.ALLOW_INSECURE_AUTH_FOR_LOCAL) {
      // The subscription module is always mounted, and `disabled` hands every
      // caller the roles that record payments and read customers.
      context.addIssue({
        code: 'custom',
        path: ['AUTH_MODE'],
        message:
          'AUTH_MODE=disabled leaves the subscription and payment routes open to any caller; ' +
          'use AUTH_MODE=jwks (AUTH_JWKS_URI, AUTH_ISSUER, AUTH_AUDIENCE), or on a local ' +
          'workstation set ALLOW_INSECURE_AUTH_FOR_LOCAL=true',
      });
    } else {
      const refusal = insecureAuthRefusal(environment, process.env);
      if (refusal) {
        context.addIssue({
          code: 'custom',
          path: ['ALLOW_INSECURE_AUTH_FOR_LOCAL'],
          message: `ALLOW_INSECURE_AUTH_FOR_LOCAL is not honoured here: ${refusal}`,
        });
      }
    }
  }
  if (environment.AUTH_MODE === 'agent_key' && !environment.AGENT_INGESTION_KEY) {
    context.addIssue({
      code: 'custom',
      path: ['AGENT_INGESTION_KEY'],
      message: 'AUTH_MODE=agent_key requires a shared key of at least 32 characters',
    });
  }
  if (environment.AUTH_MODE === 'jwks') {
    for (const key of ['AUTH_JWKS_URI', 'AUTH_ISSUER', 'AUTH_AUDIENCE'] as const) {
      if (!environment[key]) {
        context.addIssue({ code: 'custom', path: [key], message: `${key} is required` });
      }
    }
    if (environment.AUTH_JWKS_URI) {
      const jwksUrl = parseUrl(environment.AUTH_JWKS_URI);
      // The signing keys travel over this connection: whoever can rewrite it
      // chooses which tokens the core trusts. Plain http is for the machine
      // itself, or for a non-production network the operator controls.
      if (
        jwksUrl?.protocol === 'http:' &&
        environment.NODE_ENV === 'production' &&
        !isLoopbackHost(jwksUrl.hostname)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['AUTH_JWKS_URI'],
          message: 'AUTH_JWKS_URI must be https:// in production (http:// is for loopback only)',
        });
      }
    }
  }
}
