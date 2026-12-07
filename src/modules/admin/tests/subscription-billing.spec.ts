import {
  LIST_PRICES_BOB,
  MONTHS_OF_ACCESS,
  addDays,
  addMonths,
  coversUntilOverrideError,
  isRealDay,
  laPazDay,
  listPriceBob,
  paymentActivates,
  planCoverage,
  referenceError,
  referenceKey,
  referenceProblem,
  sameAmount,
} from '../subscription-billing';

const NOW = new Date('2026-12-06T15:00:00.000Z');
const LA_PAZ_END = (day: string) => new Date(`${day}T23:59:59.000-04:00`);

describe('list prices', () => {
  // The only test that spells the prices out: the dashboard's `src/lib/plans.ts`
  // holds the same numbers, and changing one without the other must fail a test,
  // not reach a customer. Every other test reads `LIST_PRICES_BOB`.
  it('pins what the price table of 2026-12-06 decided', () => {
    expect(LIST_PRICES_BOB).toEqual({
      analista: { MONTHLY: 150, ANNUAL: 1500 },
      profesional: { MONTHLY: 500, ANNUAL: 5000 },
      institucional: { MONTHLY: 1500, ANNUAL: 15000 },
    });
  });

  it('prices a year at ten months and grants twelve', () => {
    expect(MONTHS_OF_ACCESS).toEqual({ MONTHLY: 1, ANNUAL: 12 });
    for (const plan of ['analista', 'profesional', 'institucional'] as const) {
      expect(listPriceBob(plan, 'ANNUAL')).toBe(10 * listPriceBob(plan, 'MONTHLY'));
    }
  });

  it('has a fixed price for every plan, rising with the plan and under the monthly cap of Bs 1.500', () => {
    const monthly = (plan: 'analista' | 'profesional' | 'institucional') =>
      listPriceBob(plan, 'MONTHLY');
    expect(monthly('analista')).toBeLessThan(monthly('profesional'));
    expect(monthly('profesional')).toBeLessThan(monthly('institucional'));
    expect(monthly('institucional')).toBeLessThanOrEqual(1500);
    expect(monthly('institucional')).toBe(3 * monthly('profesional'));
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

describe('the payment reference', () => {
  it('compares without case, spaces, hyphens or punctuation', () => {
    expect(referenceKey(' AB 12\t34 ')).toBe('ab1234');
    expect(referenceKey('ab1234')).toBe(referenceKey('AB 1234'));
    expect(referenceKey('AB-12')).toBe(referenceKey('AB12'));
    expect(referenceKey('A.B/1_2#34')).toBe('ab1234');
  });

  it('collapses zero-width and full-width spellings of one ASCII reference into one key', () => {
    expect(referenceKey('ab\u200b12\u200d34')).toBe('ab1234');
    expect(referenceKey('\uff21\uff22\uff11\uff12\uff13\uff14')).toBe('ab1234');
    expect(referenceKey('ab12\ufeff34')).toBe('ab1234');
    expect(referenceError('ab\u200b12\u200d34')).toBeNull();
    expect(referenceError('\uff21\uff22\uff11\uff12\uff13\uff14')).toBeNull();
  });

  it('refuses a look-alike letter or digit instead of letting the key drop it', () => {
    // The key alone does NOT resist: a Cyrillic a is dropped, so it compares as 'b1234'.
    // That is why such a reference is refused (400) and never compared.
    expect(referenceKey('\u0430b1234')).toBe('b1234');
    for (const lookAlike of [
      '\u0430b1234', // Cyrillic a
      'ab12\u04173', // Cyrillic Ze
      'ab1234\u00e9', // accented Latin e
      '\uff41b1234\u03bf', // full-width a (fine) and a Greek omicron
      'ab12\u0663456', // Arabic-Indic digit three
      'ab12\u0301345', // a combining mark
    ]) {
      expect(referenceProblem(lookAlike)?.code).toBe('REFERENCE_INVALID');
      expect(referenceError(lookAlike)).toMatch(/may only hold the letters a-z/u);
    }
  });

  it('refuses symbols and controls instead of letting the key drop them', () => {
    for (const odd of [
      'ab1234\u20ac', // euro sign
      'ab1234\u{1f600}', // emoji
      'ab1234\u0007', // bell
      'ab12\t34', // a tab is a control, not a separator
      'ab12\u2060\u00a034', // word joiner, no-break space
      'ab1234;', // semicolon
      'ab1234\u2044', // fraction slash
    ]) {
      expect(referenceProblem(odd)?.code).toBe('REFERENCE_INVALID');
    }
  });

  it('gives one key to the spellings that differ only by an allowed separator', () => {
    const keys = ['ABC-123', 'abc 123', 'abc.123', 'abc/123', 'abc_123', 'abc#123', 'ABC\u200b123'];
    for (const spelling of keys) {
      expect(referenceError(spelling)).toBeNull();
      expect(referenceKey(spelling)).toBe('abc123');
    }
  });

  it('needs six letters or digits once normalised', () => {
    expect(referenceError('12-34-56')).toBeNull();
    expect(referenceError('QR-1')).toMatch(/at least 6/u);
    expect(referenceError('- - - - - - - - -')).toMatch(/at least 6/u);
    expect(referenceError('\u200b\u200b\u200b\u200b\u200b\u200b\u200b')).toMatch(/at least 6/u);
    expect(referenceProblem('QR-1')?.code).toBe('PAYMENT_REFERENCE_TOO_SHORT');
    expect(referenceProblem('')?.code).toBe('PAYMENT_REFERENCE_TOO_SHORT');
    expect(referenceProblem('. - /')?.code).toBe('PAYMENT_REFERENCE_TOO_SHORT');
  });

  it('refuses a reference with too little entropy to be an operation number', () => {
    expect(referenceProblem('000000')?.code).toBe('PAYMENT_REFERENCE_LOW_ENTROPY');
    expect(referenceProblem('1212-1212')?.code).toBe('PAYMENT_REFERENCE_LOW_ENTROPY');
    // A word is not a receipt, and it would be the one key every cash payment collides on.
    expect(referenceProblem('efectivo')?.code).toBe('PAYMENT_REFERENCE_NO_DIGIT');
    expect(referenceError('transferencia')).toMatch(/at least one digit/u);
    expect(referenceError('QR-000123')).toBeNull();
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
