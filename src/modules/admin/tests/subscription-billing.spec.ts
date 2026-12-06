import {
  LIST_PRICES_BOB,
  MONTHS_OF_ACCESS,
  addDays,
  addMonths,
  coversUntilOverrideError,
  isRealDay,
  judgeStatusTransition,
  laPazDay,
  listPriceBob,
  paymentActivates,
  planCoverage,
  recomputeEntitlement,
  referenceKey,
  sameAmount,
  type LedgerEntry,
} from '../subscription-billing';

const NOW = new Date('2026-12-06T15:00:00.000Z');
const LA_PAZ_END = (day: string) => new Date(`${day}T23:59:59.000-04:00`);

describe('list prices', () => {
  // The dashboard's `src/lib/plans.ts` holds the same numbers; changing one
  // without the other must fail a test, not reach a customer.
  it('pins what the plan document decided', () => {
    expect(LIST_PRICES_BOB).toEqual({
      analista: { MONTHLY: 350, ANNUAL: 3500 },
      profesional: { MONTHLY: 1400, ANNUAL: 14000 },
      institucional: { MONTHLY: null, ANNUAL: null },
    });
  });

  it('prices a year at ten months and grants twelve', () => {
    expect(MONTHS_OF_ACCESS).toEqual({ MONTHLY: 1, ANNUAL: 12 });
    for (const plan of ['analista', 'profesional'] as const) {
      expect(listPriceBob(plan, 'ANNUAL')).toBe(10 * listPriceBob(plan, 'MONTHLY')!);
    }
  });

  it('has no fixed price for institucional, so no amount is judged for it', () => {
    expect(listPriceBob('institucional', 'MONTHLY')).toBeNull();
    expect(listPriceBob('institucional', 'ANNUAL')).toBeNull();
  });

  it('compares amounts to the centavo', () => {
    expect(sameAmount(350, 350.0)).toBe(true);
    expect(sameAmount(350.01, 350)).toBe(false);
    expect(sameAmount(0.1 + 0.2, 0.3)).toBe(true);
  });
});

describe('calendar arithmetic in La Paz', () => {
  it('reads the day in UTC-4', () => {
    expect(laPazDay(new Date('2026-12-07T02:00:00Z'))).toBe('2026-12-06');
    expect(laPazDay(new Date('2026-12-07T04:00:00Z'))).toBe('2026-12-07');
  });

  it('adds months, clamping and keeping the last day of a month the last day', () => {
    expect(addMonths('2026-12-06', 1)).toBe('2027-01-06');
    expect(addMonths('2026-12-06', 12)).toBe('2027-12-06');
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-31');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-02-28', 1)).toBe('2027-03-31');
    expect(addMonths('2026-01-30', 1)).toBe('2026-02-28');
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
    expect(addMonths('2026-11-15', 2)).toBe('2027-01-15');
  });

  it('adds days across a month and refuses days that do not exist', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(isRealDay('2026-02-28')).toBe(true);
    expect(isRealDay('2026-02-30')).toBe(false);
    expect(isRealDay('2026-13-01')).toBe(false);
  });
});

describe('the period a payment buys', () => {
  it('counts from today when the plan lapsed, so the gap is not billed', () => {
    const coverage = planCoverage({
      paidUntil: LA_PAZ_END('2026-11-20'),
      now: NOW,
      billingPeriod: 'MONTHLY',
      override: null,
    });
    expect(coverage).toEqual({
      periodStart: '2026-12-06',
      coversUntil: '2027-01-06',
      overridden: false,
    });
  });

  it('counts from today for an account that never paid', () => {
    expect(
      planCoverage({ paidUntil: null, now: NOW, billingPeriod: 'ANNUAL', override: null }),
    ).toEqual({ periodStart: '2026-12-06', coversUntil: '2027-12-06', overridden: false });
  });

  it('adds to the days that remain, so none of what was paid is lost', () => {
    const coverage = planCoverage({
      paidUntil: LA_PAZ_END('2026-12-16'),
      now: NOW,
      billingPeriod: 'MONTHLY',
      override: null,
    });
    expect(coverage).toEqual({
      periodStart: '2026-12-17',
      coversUntil: '2027-01-16',
      overridden: false,
    });
  });

  it('renews a month-end plan to the next month-end', () => {
    const coverage = planCoverage({
      paidUntil: LA_PAZ_END('2026-12-31'),
      now: NOW,
      billingPeriod: 'MONTHLY',
      override: null,
    });
    expect(coverage.coversUntil).toBe('2027-01-31');
  });

  it('marks an operator-chosen day as overridden and uses it', () => {
    expect(
      planCoverage({ paidUntil: null, now: NOW, billingPeriod: 'MONTHLY', override: '2027-03-01' }),
    ).toMatchObject({ coversUntil: '2027-03-01', overridden: true });
  });
});

describe('an overridden covered day', () => {
  it('accepts today and up to 13 months ahead', () => {
    expect(coversUntilOverrideError('2026-12-06', NOW)).toBeNull();
    expect(coversUntilOverrideError('2028-01-06', NOW)).toBeNull();
  });

  it('refuses a past day, one beyond 13 months and one that does not exist', () => {
    expect(coversUntilOverrideError('2026-12-05', NOW)).toMatch(/past/u);
    expect(coversUntilOverrideError('2028-01-07', NOW)).toMatch(/13 months/u);
    expect(coversUntilOverrideError('2027-02-30', NOW)).toMatch(/calendar/u);
  });
});

describe('the bank reference', () => {
  it('compares without case or spaces', () => {
    expect(referenceKey(' AB 12\t34 ')).toBe('ab1234');
    expect(referenceKey('ab1234')).toBe(referenceKey('AB 1234'));
  });
});

describe('who a payment activates', () => {
  it('moves PENDING, TRIAL and ACTIVE, and leaves a decision of the operator alone', () => {
    expect(paymentActivates('PENDING')).toBe(true);
    expect(paymentActivates('TRIAL')).toBe(true);
    expect(paymentActivates('ACTIVE')).toBe(true);
    expect(paymentActivates('SUSPENDED')).toBe(false);
    expect(paymentActivates('CANCELLED')).toBe(false);
  });
});

describe('the entitlement recomputed from the ledger', () => {
  const payment = (
    id: string,
    coversUntil: string,
    over: Partial<LedgerEntry> = {},
  ): LedgerEntry => ({
    kind: 'PAYMENT',
    paymentId: id,
    reversesPaymentId: null,
    coversUntil,
    previousPaidUntil: null,
    previousStatus: 'PENDING',
    ...over,
  });
  const reversal = (id: string, of: string, coversUntil: string): LedgerEntry => ({
    kind: 'REVERSAL',
    paymentId: id,
    reversesPaymentId: of,
    coversUntil,
    previousPaidUntil: null,
    previousStatus: null,
  });

  it('falls back to the latest payment that still stands', () => {
    const entries = [
      payment('a', '2026-11-30'),
      payment('b', '2027-11-30'),
      reversal('r', 'b', '2027-11-30'),
    ];
    expect(recomputeEntitlement('ACTIVE', entries)).toEqual({
      paidUntil: LA_PAZ_END('2026-11-30'),
      status: 'ACTIVE',
    });
  });

  it('keeps the later payment when the earlier one is reversed', () => {
    const entries = [
      payment('a', '2026-11-30'),
      payment('b', '2026-12-31'),
      reversal('r', 'a', '2026-11-30'),
    ];
    expect(recomputeEntitlement('ACTIVE', entries).paidUntil).toEqual(LA_PAZ_END('2026-12-31'));
  });

  it('sends an account whose only payment is reversed back to PENDING without days', () => {
    const entries = [payment('a', '2026-12-31'), reversal('r', 'a', '2026-12-31')];
    expect(recomputeEntitlement('ACTIVE', entries)).toEqual({ paidUntil: null, status: 'PENDING' });
  });

  it('restores the trial it found', () => {
    const trialEnd = new Date('2026-12-10T10:00:00Z');
    const entries = [
      payment('a', '2027-01-10', { previousPaidUntil: trialEnd, previousStatus: 'TRIAL' }),
      reversal('r', 'a', '2027-01-10'),
    ];
    expect(recomputeEntitlement('ACTIVE', entries)).toEqual({
      paidUntil: trialEnd,
      status: 'TRIAL',
    });
  });

  it('never touches a suspended or cancelled account status', () => {
    const entries = [payment('a', '2026-12-31'), reversal('r', 'a', '2026-12-31')];
    expect(recomputeEntitlement('SUSPENDED', entries).status).toBe('SUSPENDED');
    expect(recomputeEntitlement('CANCELLED', entries).status).toBe('CANCELLED');
  });
});

describe('status changes an operator may make by hand', () => {
  const judge = (
    from: Parameters<typeof judgeStatusTransition>[0]['from'],
    to: Parameters<typeof judgeStatusTransition>[0]['to'],
    over: { hasPaidUntil?: boolean; paidSinceCancellation?: boolean } = {},
  ) =>
    judgeStatusTransition({
      from,
      to,
      hasPaidUntil: over.hasPaidUntil ?? true,
      paidSinceCancellation: over.paidSinceCancellation ?? false,
    });

  it('lets suspend, cancel and lift a suspension through', () => {
    expect(judge('ACTIVE', 'SUSPENDED')).toBe('ALLOWED');
    expect(judge('ACTIVE', 'CANCELLED')).toBe('ALLOWED');
    expect(judge('SUSPENDED', 'ACTIVE')).toBe('ALLOWED');
    expect(judge('PENDING', 'CANCELLED')).toBe('ALLOWED');
  });

  it('treats a repeat as no change', () => {
    expect(judge('ACTIVE', 'ACTIVE')).toBe('UNCHANGED');
  });

  it('never goes back to TRIAL or PENDING', () => {
    expect(judge('ACTIVE', 'TRIAL')).toBe('NOT_ALLOWED');
    expect(judge('SUSPENDED', 'PENDING')).toBe('NOT_ALLOWED');
    expect(judge('CANCELLED', 'SUSPENDED')).toBe('NOT_ALLOWED');
  });

  it('will not activate an account with no paid time', () => {
    expect(judge('PENDING', 'ACTIVE', { hasPaidUntil: false })).toBe('PAYMENT_REQUIRED');
    expect(judge('PENDING', 'ACTIVE')).toBe('ALLOWED');
  });

  it('brings a cancelled account back only after a payment since the cancellation', () => {
    expect(judge('CANCELLED', 'ACTIVE')).toBe('PAYMENT_REQUIRED');
    expect(judge('CANCELLED', 'ACTIVE', { paidSinceCancellation: true })).toBe('ALLOWED');
  });
});
