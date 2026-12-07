import type { PlanCode } from './subscription.schemas';

/**
 * What each plan allows, held by the core and not by whoever calls it.
 *
 * Until 2026-12-06 the site sent `maxActiveKeys` and `maxMembers` in the body
 * and the core enforced whatever it was told, so a compromised or buggy site
 * identity could mint any number of keys. The core now derives both limits from
 * the plan stored on the account and ignores those fields if they still arrive.
 *
 * Pending product sign-off: these are the figures the public plan page promises (key
 * `llaves` and `usuarios` in the dashboard's `src/lib/plans.ts`). Confirm them
 * with product before charging anyone, and keep the two tables in step: the
 * dashboard shows its own numbers, this one enforces them.
 */
export interface PlanLimits {
  /** API keys that may be active at once. */
  readonly maxActiveKeys: number;
  /** People who may sign in to the plan, the owner included. */
  readonly seats: number;
}

export const PLAN_LIMITS: Readonly<Record<PlanCode, PlanLimits>> = {
  analista: { maxActiveKeys: 1, seats: 1 },
  profesional: { maxActiveKeys: 3, seats: 3 },
  institucional: { maxActiveKeys: 10, seats: 10 },
};

export function maxActiveKeysFor(plan: PlanCode): number {
  return PLAN_LIMITS[plan].maxActiveKeys;
}

/** Members besides the owner, who takes the first seat. */
export function maxMembersFor(plan: PlanCode): number {
  return Math.max(0, PLAN_LIMITS[plan].seats - 1);
}
