import {
  CLAIM_LIMITS,
  CLAIM_STATUSES,
  canTransition,
  claimAmountMatches,
  claimHasBucket,
  claimIsAnchored,
  claimBucketLevel,
  claimLimitReason,
  claimListPrice,
  normalizeOrderCode,
  normalizeOrigin,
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

  it('refuses letters outside ASCII (look-alikes) instead of dropping them from the key', () => {
    // A Cyrillic a would be dropped from the key and a repeated number would pass for new.
    expect(operationNumberError('ééééééé')).toMatch(/may only hold the letters a-z/u);
    expect(operationNumberError('аb123456')).toMatch(/may only hold the letters a-z/u);
    expect(operationNumberError('аb123456')).toMatch(/^The operation number/u);
  });

  it('refuses a word with no digit: a Yape operation number is numeric', () => {
    expect(operationNumberError('efectivo')).toMatch(/at least one digit/u);
    expect(operationNumberError('transferencia')).toMatch(/at least one digit/u);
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

describe('the bucket without an account', () => {
  it('warns from 70 % of the cap, counting the claim being filed, and is full at the cap', () => {
    expect(claimBucketLevel(0, 100)).toBe('ok');
    expect(claimBucketLevel(68, 100)).toBe('ok');
    expect(claimBucketLevel(69, 100)).toBe('warning');
    expect(claimBucketLevel(99, 100)).toBe('warning');
    expect(claimBucketLevel(100, 100)).toBe('full');
    expect(claimBucketLevel(500, 100)).toBe('full');
    expect(claimBucketLevel(13, 20)).toBe('warning');
    expect(claimBucketLevel(12, 20)).toBe('ok');
  });

  it('takes its cap as a parameter, defaulting to the shipped 100', () => {
    const counts = {
      filedForOrderInDay: 0,
      openForAccount: 0,
      openForInquiry: 0,
      openForOrigin: 0,
      openWithoutAccount: 150,
    };
    expect(claimLimitReason(counts, false)).toBe('NO_ACCOUNT_BUCKET_FULL');
    expect(claimLimitReason(counts, false, 200)).toBeNull();
    expect(claimLimitReason({ ...counts, openWithoutAccount: 200 }, false, 200)).toBe(
      'NO_ACCOUNT_BUCKET_FULL',
    );
  });
});

describe('limits', () => {
  const calm = {
    filedForOrderInDay: 0,
    openForAccount: 0,
    openForInquiry: 0,
    openForOrigin: 0,
    openWithoutAccount: 0,
  };

  it('lets a claim through under every limit, with and without an account', () => {
    expect(claimLimitReason(calm, true)).toBeNull();
    expect(claimLimitReason(calm, false)).toBeNull();
    expect(
      claimLimitReason(
        {
          filedForOrderInDay: CLAIM_LIMITS.perOrderPerDay - 1,
          openForAccount: CLAIM_LIMITS.openPerAccount - 1,
          openForInquiry: CLAIM_LIMITS.openPerInquiry - 1,
          openForOrigin: CLAIM_LIMITS.openPerOrigin - 1,
          openWithoutAccount: CLAIM_LIMITS.openWithoutAccount - 1,
        },
        false,
      ),
    ).toBeNull();
  });

  it('names the limit that is reached', () => {
    expect(claimLimitReason({ ...calm, openForAccount: CLAIM_LIMITS.openPerAccount }, true)).toBe(
      'ACCOUNT_OPEN_LIMIT',
    );
    expect(
      claimLimitReason({ ...calm, filedForOrderInDay: CLAIM_LIMITS.perOrderPerDay }, true),
    ).toBe('ORDER_DAILY_LIMIT');
    expect(claimLimitReason({ ...calm, openForInquiry: CLAIM_LIMITS.openPerInquiry }, false)).toBe(
      'INQUIRY_OPEN_LIMIT',
    );
    expect(claimLimitReason({ ...calm, openForOrigin: CLAIM_LIMITS.openPerOrigin }, false)).toBe(
      'ORIGIN_OPEN_LIMIT',
    );
    expect(
      claimLimitReason({ ...calm, openWithoutAccount: CLAIM_LIMITS.openWithoutAccount }, false),
    ).toBe('NO_ACCOUNT_BUCKET_FULL');
  });

  it('keeps the buckets apart: a full bucket without an account never blocks a customer with one', () => {
    const flooded = {
      ...calm,
      openWithoutAccount: CLAIM_LIMITS.openWithoutAccount * 10,
      openForOrigin: 999,
      openForInquiry: 999,
    };
    expect(claimLimitReason(flooded, false)).toBe('NO_ACCOUNT_BUCKET_FULL');
    expect(claimLimitReason(flooded, true)).toBeNull();
  });

  it('does not apply the per-account limit to a claim without an account, nor the origin limit to one with', () => {
    expect(claimLimitReason({ ...calm, openForAccount: 99 }, false)).toBeNull();
    expect(claimLimitReason({ ...calm, openForOrigin: 99, openForInquiry: 99 }, true)).toBeNull();
  });

  it('reports the order’s daily limit first in either bucket', () => {
    const over = { ...calm, filedForOrderInDay: 99, openForAccount: 99, openWithoutAccount: 999 };
    expect(claimLimitReason(over, true)).toBe('ORDER_DAILY_LIMIT');
    expect(claimLimitReason(over, false)).toBe('ORDER_DAILY_LIMIT');
  });
});

describe('anchor and origin', () => {
  const id = '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f';

  it('needs an account or an inquiry', () => {
    expect(claimIsAnchored({ subscriberAccountId: id, serviceInquiryId: null })).toBe(true);
    expect(claimIsAnchored({ subscriberAccountId: null, serviceInquiryId: id })).toBe(true);
    expect(claimIsAnchored({ subscriberAccountId: null, serviceInquiryId: null })).toBe(false);
  });

  it('accepts only the canonical prefix of a network: IPv4 /24 or IPv6 /64', () => {
    expect(normalizeOrigin(' 203.0.113.0/24 ')).toBe('203.0.113.0/24');
    expect(normalizeOrigin('2001:DB8:0:1::/64')).toBe('2001:db8:0:1::/64');
    expect(normalizeOrigin('2001:db8::/64')).toBe('2001:db8:0:0::/64');
    expect(normalizeOrigin('2001:0db8:0000:0001:0:0:0:0/64')).toBe('2001:db8:0:1::/64');
  });

  it('refuses what is not a prefix, so a free browser field cannot become an origin', () => {
    for (const text of [
      '',
      '  ',
      'x',
      'localhost',
      '203.0.113.7/24',
      '203.0.113.0/16',
      '203.0.113.0',
      '256.0.113.0/24',
      '203.0.113/24',
      '2001:db8:0:1:1::/64',
      '2001:db8::1/64',
      '2001:db8::/48',
      '2001:::db8::/64',
      '12345::/64',
      '1.2.3.0/24; DROP TABLE x',
    ]) {
      expect(normalizeOrigin(text)).toBeNull();
    }
    expect(normalizeOrigin(null)).toBeNull();
  });

  it('puts a claim without an account in no bucket unless it has an origin', () => {
    const id = '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f';
    expect(claimHasBucket({ subscriberAccountId: id, origin: null })).toBe(true);
    expect(claimHasBucket({ subscriberAccountId: null, origin: '203.0.113.0/24' })).toBe(true);
    expect(claimHasBucket({ subscriberAccountId: null, origin: null })).toBe(false);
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
