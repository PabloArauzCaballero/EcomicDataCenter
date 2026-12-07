import type * as nodeCrypto from 'node:crypto';
import type * as scryptGateModule from '../scrypt-gate';
import { randomBytes, scryptSync } from 'node:crypto';
import { scryptGate } from '../scrypt-gate';
import { hashPassword, verifyPassword } from '../subscription-secrets';

/** Every derivation, with how many gate slots were held when it started. */
const derivations: Array<{ N: number; inFlight: number }> = [];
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
      // Lazy: the gate module may not be loaded yet when this mock is built.
      const gate = jest.requireActual<typeof scryptGateModule>('../scrypt-gate').scryptGate;
      derivations.push({ N: options.N, inFlight: gate.inFlight });
      return actual.scrypt(password, salt, keyLength, options as never, callback);
    },
  };
});

const PASSWORD = 'una-clave-larga';

function legacyHash(password: string, cost: number, parallelism: number): string {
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

describe('admission of a password check to the scrypt gate', () => {
  it('takes exactly one slot for a known and for an unknown account, decoy included', async () => {
    const runs = jest.spyOn(scryptGate, 'run');
    const stored = await hashPassword(PASSWORD);
    runs.mockClear();
    derivations.length = 0;

    // The very first check of the process, with an unknown account: it also derives the decoy.
    await verifyPassword(PASSWORD, null);
    expect(runs).toHaveBeenCalledTimes(1);
    // Never a derivation outside the gate, the decoy's included.
    expect(derivations.length).toBeGreaterThanOrEqual(2);
    expect(derivations.every((derivation) => derivation.inFlight === 1)).toBe(true);

    for (const known of [stored, null, 'not-a-hash']) {
      runs.mockClear();
      derivations.length = 0;
      await verifyPassword(PASSWORD, known);
      expect(runs).toHaveBeenCalledTimes(1);
      expect(derivations).toHaveLength(1);
      expect(derivations[0]?.inFlight).toBe(1);
    }
    runs.mockRestore();
  });

  it('refuses a known and an unknown account alike when the gate is full', async () => {
    const stored = await hashPassword(PASSWORD);
    const release: Array<() => void> = [];
    const hold = () => new Promise<void>((resolve) => release.push(resolve));
    const blockers = Array.from({ length: 19 }, () => scryptGate.run(hold));
    await new Promise((resolve) => setImmediate(resolve));
    for (const known of [stored, null]) {
      await expect(verifyPassword(PASSWORD, known)).rejects.toMatchObject({
        statusCode: 503,
        details: { reason: 'SCRYPT_BUSY' },
      });
    }
    let settled = false;
    void Promise.all(blockers).then(() => {
      settled = true;
    });
    while (!settled) {
      release.splice(0).forEach((resolve) => resolve());
      await new Promise((resolve) => setImmediate(resolve));
    }
    await Promise.all(blockers);
  }, 30_000);

  it('keeps an old (N=2^14) and a new (N=2^15) hash equal in work through the gate', async () => {
    const old = legacyHash(PASSWORD, 16384, 3);
    const current = await hashPassword(PASSWORD);
    await verifyPassword(PASSWORD, null);
    const work = async (stored: string) => {
      derivations.length = 0;
      await verifyPassword(PASSWORD, stored);
      return derivations.reduce((total, { N }) => total + N, 0);
    };
    const oldWork = await work(old);
    const currentWork = await work(current);
    // Two derivations at 2^14 pad up to one at 2^15, and both held one slot.
    expect(oldWork).toBe(currentWork);
  });
});
