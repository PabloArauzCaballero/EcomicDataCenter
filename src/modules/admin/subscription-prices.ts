import type { BillingPeriod, PlanCode } from './subscription.schemas';

/**
 * What each plan costs, in bolivianos: the one table of list prices of the core.
 *
 * The figures are the ones decided on 2026-12-06 (monthly cap Bs 1.500): Analista
 * 150 a month, Profesional 500, Institucional 1.500 fixed, and the annual price
 * is ten months (two are free). The dashboard's `src/lib/plans.ts` holds the same
 * numbers for display; they are copied here because the operator records a
 * payment against the core, which must be able to say whether the amount fits
 * the plan instead of trusting what was typed. Change a price in both places.
 *
 * Every plan has a price, Institucional included: an amount that differs from it
 * is refused (422 PAYMENT_AMOUNT_MISMATCH) unless the operator confirms it.
 */
export const LIST_PRICES_BOB: Readonly<Record<PlanCode, Readonly<Record<BillingPeriod, number>>>> =
  {
    analista: { MONTHLY: 150, ANNUAL: 1500 },
    profesional: { MONTHLY: 500, ANNUAL: 5000 },
    institucional: { MONTHLY: 1500, ANNUAL: 15000 },
  };

export function listPriceBob(planCode: PlanCode, billingPeriod: BillingPeriod): number {
  return LIST_PRICES_BOB[planCode][billingPeriod];
}
