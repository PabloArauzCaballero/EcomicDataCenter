import {
  effectiveStatus,
  endOfLaPazDay,
  isEntitled,
  toAccountSummary,
  type AccountRow,
} from '../subscription-account-row';
import { LIST_PRICES_BOB } from '../subscription-prices';
import {
  API_KEY_PREFIX,
  hashPassword,
  issueApiKey,
  issueToken,
  sha256Hex,
  verifyPassword,
} from '../subscription-secrets';
import {
  accountCreationSchema,
  accountUpdateSchema,
  apiKeyCreationSchema,
  passwordChangeSchema,
  paymentSchema,
  sessionSchema,
  usageIncrementSchema,
} from '../subscription.schemas';

const NOW = new Date('2026-10-27T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

describe('subscriber passwords', () => {
  it('hashes as scrypt$N$r$p$salt$hash and verifies the same password', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(stored).toMatch(/^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/u);
    await expect(verifyPassword('correct horse battery', stored)).resolves.toBe(true);
  });

  it('refuses a wrong password', async () => {
    const stored = await hashPassword('correct horse battery');
    await expect(verifyPassword('correct horse batterz', stored)).resolves.toBe(false);
  });

  it('salts every hash, so the same password never hashes twice alike', async () => {
    const [first, second] = await Promise.all([
      hashPassword('same-password'),
      hashPassword('same-password'),
    ]);
    expect(first).not.toEqual(second);
  });

  it('answers false, without throwing, for a missing or malformed hash', async () => {
    await expect(verifyPassword('anything-at-all', null)).resolves.toBe(false);
    await expect(verifyPassword('anything-at-all', 'scrypt$1$1$1$x$y')).resolves.toBe(false);
    await expect(verifyPassword('anything-at-all', 'plain-text')).resolves.toBe(false);
  });

  it('asks a new password for at least ten characters and lowercases the sign-in e-mail', () => {
    const change = { currentPassword: 'x', newPassword: '123456789' };
    expect(passwordChangeSchema.safeParse(change).success).toBe(false);
    expect(passwordChangeSchema.safeParse({ ...change, newPassword: '1234567890' }).success).toBe(
      true,
    );
    expect(sessionSchema.parse({ email: ' Ana@Example.ORG ', password: 'x' }).email).toBe(
      'ana@example.org',
    );
    expect(
      usageIncrementSchema.safeParse({ subscriberAccountId: 'x', usageKind: 'API', amount: 1 })
        .success,
    ).toBe(false);
  });
});

describe('API keys and tokens', () => {
  it('issues obs_live_ keys of 32 random bytes, keeping only prefix and sha256', () => {
    const issued = issueApiKey();
    expect(issued.key).toMatch(/^obs_live_[A-Za-z0-9_-]{43}$/u);
    expect(issued.key.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(issued.prefix).toBe(issued.key.slice(0, 16));
    expect(issued.hash).toBe(sha256Hex(issued.key));
    expect(issued.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(issueApiKey().key).not.toEqual(issued.key);
  });

  it('hashes with plain SHA-256 in lowercase hex', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('issues tokens valid for seven days and stores only their hash', () => {
    const token = issueToken(NOW);
    expect(token.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(token.hash).toBe(sha256Hex(token.token));
    expect(token.expiresAt.getTime() - NOW.getTime()).toBe(7 * DAY);
  });
});

describe('effective status', () => {
  const at = (offsetDays: number) => new Date(NOW.getTime() + offsetDays * DAY);

  it('keeps the operator decisions that do not depend on payment', () => {
    for (const status of ['PENDING', 'SUSPENDED', 'CANCELLED'] as const) {
      expect(effectiveStatus(status, at(30), NOW)).toBe(status);
      expect(effectiveStatus(status, null, NOW)).toBe(status);
    }
  });

  it('keeps TRIAL and ACTIVE while paid', () => {
    expect(effectiveStatus('ACTIVE', at(1), NOW)).toBe('ACTIVE');
    expect(effectiveStatus('TRIAL', NOW, NOW)).toBe('TRIAL');
  });

  it('gives five days of grace after paid_until, then expires', () => {
    expect(effectiveStatus('ACTIVE', at(-1), NOW)).toBe('GRACE');
    expect(effectiveStatus('TRIAL', at(-5), NOW)).toBe('GRACE');
    expect(effectiveStatus('ACTIVE', new Date(at(-5).getTime() - 1), NOW)).toBe('EXPIRED');
    expect(effectiveStatus('ACTIVE', null, NOW)).toBe('EXPIRED');
  });

  it('entitles ACTIVE, TRIAL and GRACE only', () => {
    expect(['ACTIVE', 'TRIAL', 'GRACE'].every((s) => isEntitled(s as never))).toBe(true);
    expect(
      ['PENDING', 'SUSPENDED', 'CANCELLED', 'EXPIRED'].some((s) => isEntitled(s as never)),
    ).toBe(false);
  });

  it('summarises an account in camelCase with the computed state', () => {
    const row: AccountRow = {
      subscriber_account_id: '9a7c2f10-1b2c-4d3e-8f40-5a6b7c8d9e0f',
      email: 'ana@example.org',
      full_name: 'Ana Quispe',
      organization: null,
      legal_name: null,
      tax_id: null,
      plan_code: 'profesional',
      billing_period: 'MONTHLY',
      status: 'ACTIVE',
      paid_until: at(-2),
      session_version: 1,
      locked_until: null,
      created_at: at(-40),
      created_at_key: '2026-09-17T12:00:00.000000Z',
    };
    const summary = toAccountSummary(row, NOW);
    expect(summary).toMatchObject({
      effectiveStatus: 'GRACE',
      entitled: true,
      planCode: 'profesional',
      listPriceBob: LIST_PRICES_BOB.profesional.MONTHLY,
    });
    expect(Object.keys(summary)).toEqual([
      'subscriberAccountId',
      'email',
      'fullName',
      'organization',
      'legalName',
      'taxId',
      'planCode',
      'billingPeriod',
      'listPriceBob',
      'status',
      'effectiveStatus',
      'entitled',
      'paidUntil',
      'sessionVersion',
      'lockedUntil',
      'createdAt',
    ]);
    expect(JSON.stringify(summary)).not.toContain('password');
  });
});

describe('payment and account rules', () => {
  it('ends a covered day at 23:59:59 in La Paz (UTC-4)', () => {
    expect(endOfLaPazDay('2026-11-30').toISOString()).toBe('2026-12-01T03:59:59.000Z');
  });

  it('accepts bolivianos with at most two decimals', () => {
    const pay = (amountBob: number) => paymentSchema.safeParse({ amountBob, reference: 'QR-0001' });
    expect(pay(150.5).success).toBe(true);
    expect(pay(0.07).success).toBe(true);
    expect(pay(1.005).success).toBe(false);
    expect(
      paymentSchema.safeParse({ amountBob: 10, reference: 'QR-0001', coversUntil: '30/11/2026' })
        .success,
    ).toBe(false);
  });

  it('requires the bank reference and lets the covered day be left out', () => {
    expect(paymentSchema.safeParse({ amountBob: 350 }).success).toBe(false);
    expect(paymentSchema.safeParse({ amountBob: 350, reference: '   ' }).success).toBe(false);
    expect(paymentSchema.parse({ amountBob: 350, reference: ' QR-0001 ' })).toMatchObject({
      reference: 'QR-0001',
      confirmAmountMismatch: false,
    });
  });

  it('refuses a reference too short to identify a payment once it is normalised', () => {
    const pay = (reference: string) => paymentSchema.safeParse({ amountBob: 150, reference });
    expect(pay('QR-1').success).toBe(false);
    expect(pay('qr').success).toBe(false);
    expect(pay('- - - - - - - -').success).toBe(false);
    expect(pay('12-34-56').success).toBe(true);
  });

  it('refuses a look-alike letter or a reference with no entropy, with the reason in the issue', () => {
    const pay = (reference: string) => paymentSchema.safeParse({ amountBob: 150, reference });
    const message = (reference: string): string | undefined => {
      const result = pay(reference);
      return result.success ? undefined : result.error.issues[0]?.message;
    };
    // A Cyrillic a: the key would drop it and a repeated number would pass for new.
    expect(message('аb1234')).toMatch(/may only hold the letters a-z/u);
    expect(message('аb1234')).toMatch(/^REFERENCE_INVALID: /u);
    expect(message('000000')).toMatch(/too few different characters/u);
    expect(message('efectivo')).toMatch(/at least one digit/u);
    expect(pay('QR-000123').success).toBe(true);
  });

  it('takes a method only if it is YAPE, which is also the default, and keeps the schema strict', () => {
    const base = { amountBob: 150, reference: 'QR-0001' };
    expect(paymentSchema.parse(base).method).toBe('YAPE');
    expect(paymentSchema.parse({ ...base, method: 'YAPE' }).method).toBe('YAPE');
    for (const method of ['TRANSFER', 'CASH', 'yape', '', null]) {
      expect(paymentSchema.safeParse({ ...base, method }).success).toBe(false);
    }
    expect(paymentSchema.safeParse({ ...base, gateway: 'x' }).success).toBe(false);
  });

  it('asks five characters of every reason', () => {
    const base = { amountBob: 150, reference: 'QR-0001' };
    expect(paymentSchema.safeParse({ ...base, reason: 'beta' }).success).toBe(false);
    expect(paymentSchema.safeParse({ ...base, reason: 'cortesía' }).success).toBe(true);
    expect(accountUpdateSchema.safeParse({ status: 'SUSPENDED', reason: 'mora' }).success).toBe(
      false,
    );
    expect(accountUpdateSchema.safeParse({ status: 'SUSPENDED', reason: 'en mora' }).success).toBe(
      true,
    );
  });

  it('lowercases the e-mail of a new account and bounds the trial', () => {
    const base = {
      email: 'Ana@Example.org',
      fullName: 'Ana',
      planCode: 'analista',
      billingPeriod: 'ANNUAL',
    };
    expect(accountCreationSchema.parse(base)).toMatchObject({
      email: 'ana@example.org',
      trialDays: 0,
    });
    expect(accountCreationSchema.safeParse({ ...base, trialDays: 31 }).success).toBe(false);
    expect(accountCreationSchema.safeParse({ ...base, planCode: 'a-medida' }).success).toBe(false);
    expect(accountCreationSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });

  it('still accepts a maxActiveKeys from the site, which the core then ignores', () => {
    expect(apiKeyCreationSchema.parse({ label: 'Producción' }).maxActiveKeys).toBeUndefined();
    expect(apiKeyCreationSchema.safeParse({ label: 'x', maxActiveKeys: 100 }).success).toBe(true);
  });
});
