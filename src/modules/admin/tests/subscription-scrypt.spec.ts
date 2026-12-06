import type * as nodeCrypto from 'node:crypto';
import { randomBytes, scryptSync } from 'node:crypto';
import { SubscriberSessionRepository } from '../subscriber-session.repository';
import { SubscriberSignInService } from '../subscriber-sign-in.service';
import * as secrets from '../subscription-secrets';
import { ACCOUNT, fakeWriter } from './subscription-fixtures';

/** Counts derivations, so the work a verification costs can be asserted, not timed. */
const derivations: Array<{ N: number; r: number; p: number }> = [];
jest.mock('node:crypto', () => {
  const actual = jest.requireActual<typeof nodeCrypto>('node:crypto');
  return {
    ...actual,
    scrypt: (
      password: string,
      salt: Buffer,
      keyLength: number,
      options: { N: number; r: number; p: number },
      callback: (error: Error | null, derived: Buffer) => void,
    ) => {
      derivations.push({ N: options.N, r: options.r, p: options.p });
      return actual.scrypt(password, salt, keyLength, options as never, callback);
    },
  };
});

const PASSWORD = 'una-clave-larga';

/** A hash as this register wrote them before the cost went up: scrypt$16384$8$1$salt$hash. */
function legacyHash(password: string, cost = 16384, parallelism = 1): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password.normalize('NFKC'), salt, 64, {
    N: cost,
    r: 8,
    p: parallelism,
    maxmem: 64 * 1024 * 1024,
  });
  return ['scrypt', cost, 8, parallelism, salt.toString('base64'), derived.toString('base64')].join(
    '$',
  );
}

/** Total scrypt work (proportional to N * r * p), in units of one derivation at the current cost. */
const work = () =>
  derivations.reduce((total, { N, r, p }) => total + N * r * p, 0) /
  (secrets.SCRYPT_COST * 8 * secrets.SCRYPT_PARALLELISM);

beforeEach(() => {
  derivations.length = 0;
});

describe('scrypt cost', () => {
  it('hashes new passwords at N=2^15, r=8, p=3 (the OWASP-listed memory-light pair)', async () => {
    expect(secrets.SCRYPT_COST).toBe(32768);
    expect(secrets.SCRYPT_PARALLELISM).toBe(3);
    const stored = await secrets.hashPassword(PASSWORD);
    expect(stored.startsWith('scrypt$32768$8$3$')).toBe(true);
    expect(secrets.passwordNeedsRehash(stored)).toBe(false);
  });

  it('still verifies a hash written at the old cost, and flags it for rewriting', async () => {
    const old = legacyHash(PASSWORD);
    expect(old.startsWith('scrypt$16384$8$1$')).toBe(true);
    await expect(secrets.verifyPassword(PASSWORD, old)).resolves.toBe(true);
    await expect(secrets.verifyPassword('otra-clave-xx', old)).resolves.toBe(false);
    expect(secrets.passwordNeedsRehash(old)).toBe(true);
  });

  it('flags the hash this register wrote before p went to 3, and still verifies it', async () => {
    const previous = legacyHash(PASSWORD, 32768, 1);
    expect(previous.startsWith('scrypt$32768$8$1$')).toBe(true);
    expect(secrets.passwordNeedsRehash(previous)).toBe(true);
    await expect(secrets.verifyPassword(PASSWORD, previous)).resolves.toBe(true);
    await expect(secrets.verifyPassword('otra-clave-xx', previous)).resolves.toBe(false);
  });

  it('does not flag an absent or malformed hash', () => {
    expect(secrets.passwordNeedsRehash(null)).toBe(false);
    expect(secrets.passwordNeedsRehash('plain-text')).toBe(false);
  });

  it('costs the same work for an old hash, a new one and an unknown account', async () => {
    const fresh = await secrets.hashPassword(PASSWORD);
    const old = legacyHash(PASSWORD);
    const previous = legacyHash(PASSWORD, 32768, 1);
    await secrets.verifyPassword('x'.repeat(12), null); // builds the decoy once
    derivations.length = 0;

    await secrets.verifyPassword('x'.repeat(12), null);
    const unknown = work();
    derivations.length = 0;
    await secrets.verifyPassword(PASSWORD, fresh);
    const current = work();
    derivations.length = 0;
    await secrets.verifyPassword(PASSWORD, old);
    const legacy = work();
    derivations.length = 0;
    await secrets.verifyPassword(PASSWORD, previous);
    const previousCost = work();

    // Otherwise the faster one would tell a caller which e-mails have an account.
    expect(unknown).toBe(1);
    expect(current).toBe(1);
    expect(legacy).toBe(1);
    expect(previousCost).toBe(1);
  });
});

describe('sign-in rewrites a weak hash', () => {
  function service(passwordHash: string, upgrade: jest.Mock) {
    const sessions = {
      findPrincipal: () =>
        Promise.resolve({
          kind: 'OWNER',
          id: ACCOUNT.subscriber_account_id,
          account: ACCOUNT,
          member: null,
          passwordHash,
          locked: false,
        }),
      recordFailure: jest.fn().mockResolvedValue(undefined),
      recordSuccess: jest.fn().mockResolvedValue(true),
      upgradePasswordHash: upgrade,
    };
    return new SubscriberSignInService(sessions as unknown as SubscriberSessionRepository);
  }

  it('after a right password, replaces the old hash with one at the current cost', async () => {
    const old = legacyHash(PASSWORD);
    const upgrade = jest.fn().mockResolvedValue(undefined);
    await service(old, upgrade).signIn(ACCOUNT.email, PASSWORD);
    expect(upgrade).toHaveBeenCalledTimes(1);
    const [kind, id, previous, upgraded] = upgrade.mock.calls[0] as string[];
    expect([kind, id, previous]).toEqual(['OWNER', ACCOUNT.subscriber_account_id, old]);
    expect(upgraded!.startsWith('scrypt$32768$')).toBe(true);
    await expect(secrets.verifyPassword(PASSWORD, upgraded!)).resolves.toBe(true);
  });

  it('leaves a current hash alone, and a wrong password never rewrites anything', async () => {
    const upgrade = jest.fn();
    const fresh = await secrets.hashPassword(PASSWORD);
    await service(fresh, upgrade).signIn(ACCOUNT.email, PASSWORD);
    await service(legacyHash(PASSWORD), upgrade)
      .signIn(ACCOUNT.email, 'otra-clave-xx')
      .catch(() => undefined);
    expect(upgrade).not.toHaveBeenCalled();
  });

  it('does not fail a right sign-in because the rewrite failed', async () => {
    const upgrade = jest.fn().mockRejectedValue(new Error('database busy'));
    await expect(
      service(legacyHash(PASSWORD), upgrade).signIn(ACCOUNT.email, PASSWORD),
    ).resolves.toMatchObject({ kind: 'OWNER' });
  });
});

describe('the rewrite is guarded in the database', () => {
  it('only swaps the hash that was verified, and never touches the session version', async () => {
    const { writer, calls } = fakeWriter(() => []);
    await new SubscriberSessionRepository(writer).upgradePasswordHash(
      'MEMBER',
      'm-1',
      'old',
      'new',
    );
    const [update] = calls;
    expect(update?.sql).toContain('subscriber_member_id = CAST(:id AS uuid)');
    expect(update?.sql).toContain('password_hash = :previousHash');
    expect(update?.sql).not.toContain('session_version');
    expect(update?.replacements).toEqual({ id: 'm-1', previousHash: 'old', upgradedHash: 'new' });
  });
});
