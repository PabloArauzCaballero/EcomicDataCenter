import {
  CLAIM_LIMITS,
  CLAIM_STATUSES,
  canTransition,
  claimAmountMatches,
  claimLimitReason,
  claimListPrice,
  normalizeOrderCode,
  operationKey,
  operationNumberError,
  paidAtError,
} from '../payment-claim-rules';
import { LIST_PRICES_BOB } from '../subscription-prices';
import { referenceKey } from '../subscription-reference';

describe('order code', () => {
  it('normalises to DB-XXXX-XXXX in capitals, forgiving how it was typed', () => {
    for (const typed of [
      'DB-7K2M-9QXA',
      'db-7k2m-9qxa',
      ' db 7k2m 9qxa ',
      'DB7K2M9QXA',
      'DB--7K2M--9QXA',
      'ＤＢ－７Ｋ２Ｍ－９ＱＸＡ',
    ]) {
      expect(normalizeOrderCode(typed)).toBe('DB-7K2M-9QXA');
    }
  });

  it('refuses what is not a code of the site alphabet', () => {
    for (const typed of [
      '',
      'DB-7K2M',
      'DB-7K2M-9QXAA',
      'XX-7K2M-9QXA',
      'DB-0K2M-9QXA',
      'DB-1K2M-9QXA',
      'DB-IK2M-9QXA',
      'DB-LK2M-9QXA',
      'DB-OK2M-9QXA',
      'DB-UK2M-9QXA',
      '<b>DB-7K2M-9QXA',
    ]) {
      expect(normalizeOrderCode(typed)).toBeNull();
    }
  });
});

describe('operation number', () => {
  it('accepts the numbers Yape gives and the references the ledger already holds', () => {
    for (const number of ['12345678', '0098 7654 32', 'QR-000001', 'A1B2C3D4E5', '8473-9921']) {
      expect(operationNumberError(number)).toBeNull();
    }
  });

  it('shares its key with the ledger reference, so a claim and its payment compare', () => {
    for (const number of ['QR-000001', '1234 5678', 'ab\u200b1234', '１２３４５６７８']) {
      expect(operationKey(number)).toBe(referenceKey(number));
    }
    expect(operationKey('QR-000001')).toBe('qr000001');
  });

  it('refuses a number that is empty, too short, too long or made of markup', () => {
    expect(operationNumberError('')).toMatch(/required/u);
    expect(operationNumberError('   ')).toMatch(/required/u);
    expect(operationNumberError('12-34')).toMatch(/at least 6/u);
    expect(operationNumberError('12345678'.repeat(5))).toMatch(/more than 32/u);
    expect(operationNumberError('x'.repeat(65))).toMatch(/longer than 64/u);
    expect(operationNumberError('<script>alert(1)</script>')).toMatch(/may only hold/u);
    expect(operationNumberError('12345678; DROP TABLE x')).toMatch(/may only hold/u);
    expect(operationNumberError('-1234567')).toMatch(/may only hold/u);
  });

  it('refuses a number that repeats one or two characters: it is not an operation number', () => {
    for (const number of ['000000', '111111', 'aaaaaaaa', '121212', 'abababab']) {
      expect(operationNumberError(number)).toMatch(/too few different/u);
    }
    expect(operationNumberError('123456')).toBeNull();
  });

  it('refuses letters that normalise away (look-alikes outside ASCII)', () => {
    expect(operationNumberError('ééééééé')).toMatch(/at least 6/u);
  });
});

describe('approximate payment time', () => {
  const now = new Date('2026-12-06T15:00:00.000Z');

  it('accepts a time between 45 days ago and now', () => {
    expect(paidAtError(new Date('2026-12-06T14:00:00.000Z'), now)).toBeNull();
    expect(paidAtError(new Date('2026-10-23T15:00:00.000Z'), now)).toBeNull();
    expect(paidAtError(new Date('2026-12-06T15:05:00.000Z'), now)).toBeNull();
  });

  it('refuses the future and what is older than 45 days', () => {
    expect(paidAtError(new Date('2026-12-06T16:00:00.000Z'), now)).toMatch(/future/u);
    expect(paidAtError(new Date('2026-10-22T14:59:00.000Z'), now)).toMatch(/45 days/u);
    expect(paidAtError(new Date('nonsense'), now)).toMatch(/Not a date/u);
  });
});

describe('list price', () => {
  it('is the core table, to the centavo', () => {
    expect(claimListPrice('analista', 'MONTHLY')).toBe(LIST_PRICES_BOB.analista.MONTHLY);
    expect(claimListPrice('institucional', 'ANNUAL')).toBe(LIST_PRICES_BOB.institucional.ANNUAL);
    expect(claimAmountMatches(150, 'analista', 'MONTHLY')).toBe(true);
    expect(claimAmountMatches(150.0, 'analista', 'MONTHLY')).toBe(true);
    expect(claimAmountMatches(149.99, 'analista', 'MONTHLY')).toBe(false);
    expect(claimAmountMatches(1500, 'analista', 'MONTHLY')).toBe(false);
  });
});

describe('limits', () => {
  const calm = { openForAccount: 0, filedForOrderInDay: 0, openInQueue: 0 };

  it('lets a claim through under every limit', () => {
    expect(claimLimitReason(calm)).toBeNull();
    expect(
      claimLimitReason({
        openForAccount: CLAIM_LIMITS.openPerAccount - 1,
        filedForOrderInDay: CLAIM_LIMITS.perOrderPerDay - 1,
        openInQueue: CLAIM_LIMITS.openInQueue - 1,
      }),
    ).toBeNull();
  });

  it('names the limit that is reached', () => {
    expect(claimLimitReason({ ...calm, openForAccount: CLAIM_LIMITS.openPerAccount })).toBe(
      'ACCOUNT_OPEN_LIMIT',
    );
    expect(claimLimitReason({ ...calm, filedForOrderInDay: CLAIM_LIMITS.perOrderPerDay })).toBe(
      'ORDER_DAILY_LIMIT',
    );
    expect(claimLimitReason({ ...calm, openInQueue: CLAIM_LIMITS.openInQueue })).toBe('QUEUE_FULL');
  });

  it('reports the whole queue first, then the order, then the account', () => {
    const everything = {
      openForAccount: 99,
      filedForOrderInDay: 99,
      openInQueue: CLAIM_LIMITS.openInQueue,
    };
    expect(claimLimitReason(everything)).toBe('QUEUE_FULL');
    expect(claimLimitReason({ ...everything, openInQueue: 0 })).toBe('ORDER_DAILY_LIMIT');
    expect(claimLimitReason({ ...everything, openInQueue: 0, filedForOrderInDay: 0 })).toBe(
      'ACCOUNT_OPEN_LIMIT',
    );
  });
});

describe('transitions', () => {
  it('moves from OPEN to VERIFIED or REJECTED and no further', () => {
    expect(canTransition('OPEN', 'VERIFIED')).toBe(true);
    expect(canTransition('OPEN', 'REJECTED')).toBe(true);
    for (const from of ['VERIFIED', 'REJECTED'] as const) {
      for (const to of CLAIM_STATUSES) expect(canTransition(from, to)).toBe(false);
    }
    expect(canTransition('OPEN', 'OPEN')).toBe(false);
  });
});
