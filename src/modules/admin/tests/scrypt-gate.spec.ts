import { InfrastructureError } from '../../../common/errors/application.error';
import {
  ConcurrencyGate,
  SCRYPT_MAX_CONCURRENT,
  SCRYPT_MAX_QUEUED,
  scryptGate,
} from '../scrypt-gate';
import { hashPassword, verifyPassword } from '../subscription-secrets';

/** A job that runs until the test lets it go, so how many run at once can be observed. */
function heldJobs() {
  const releases: Array<() => void> = [];
  let running = 0;
  let peak = 0;
  const job = () => {
    running += 1;
    peak = Math.max(peak, running);
    return new Promise<void>((resolve) => {
      releases.push(() => {
        running -= 1;
        resolve();
      });
    });
  };
  /** Lets every started job finish, repeatedly, until nothing is waiting to start. */
  const drain = async () => {
    for (let round = 0; round < 100; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      const batch = releases.splice(0);
      if (batch.length === 0 && round > 2) return;
      batch.forEach((release) => release());
    }
  };
  return { job, drain, peak: () => peak, started: () => releases.length };
}

describe('the concurrency gate', () => {
  it('never runs more jobs at once than its limit, however many arrive together', async () => {
    const gate = new ConcurrencyGate(3, 100);
    const held = heldJobs();
    const all = Array.from({ length: 20 }, () => gate.run(held.job));
    await new Promise((resolve) => setImmediate(resolve));
    expect(held.started()).toBe(3);
    expect(gate.inFlight).toBe(3);
    expect(gate.queued).toBe(17);
    await held.drain();
    await Promise.all(all);
    expect(held.peak()).toBe(3);
    expect(gate.peak).toBe(3);
    expect(gate.inFlight).toBe(0);
    expect(gate.queued).toBe(0);
  });

  it('refuses with a 503 once the queue is full, and keeps serving what it accepted', async () => {
    const gate = new ConcurrencyGate(2, 3);
    const held = heldJobs();
    const results = Array.from({ length: 8 }, () =>
      gate.run(held.job).then(
        () => 'done',
        (error: unknown) => error,
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(gate.inFlight).toBe(2);
    expect(gate.queued).toBe(3);
    await held.drain();
    const settled = await Promise.all(results);
    const refused = settled.filter((value) => value instanceof InfrastructureError);
    expect(settled.filter((value) => value === 'done')).toHaveLength(5);
    expect(refused).toHaveLength(3);
    expect(refused[0]).toMatchObject({
      statusCode: 503,
      code: 'INFRASTRUCTURE_ERROR',
      details: { reason: 'SCRYPT_BUSY' },
    });
    expect(held.peak()).toBe(2);
    // Idle again: the next job runs at once.
    await expect(gate.run(() => Promise.resolve('next'))).resolves.toBe('next');
  });

  it('frees the slot of a job that fails, so one error cannot clog the gate', async () => {
    const gate = new ConcurrencyGate(1, 1);
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(gate.run(() => Promise.resolve(1))).resolves.toBe(1);
    expect(gate.inFlight).toBe(0);
  });

  it('keeps the shipped bounds: three at once, sixteen waiting', () => {
    expect(SCRYPT_MAX_CONCURRENT).toBe(3);
    expect(SCRYPT_MAX_QUEUED).toBe(16);
  });
});

describe('password derivations through the gate', () => {
  it('never run more than the limit at once, for hashing and for verifying alike', async () => {
    const stored = await hashPassword('una-clave-larga');
    const before = scryptGate.peak;
    const work = [
      ...Array.from({ length: 6 }, () => hashPassword('otra-clave-larga')),
      ...Array.from({ length: 6 }, () => verifyPassword('una-clave-larga', stored)),
    ];
    const results = await Promise.all(work);
    expect(results.slice(6)).toEqual(Array(6).fill(true));
    expect(scryptGate.peak).toBeLessThanOrEqual(SCRYPT_MAX_CONCURRENT);
    expect(scryptGate.peak).toBeGreaterThanOrEqual(before);
    expect(scryptGate.inFlight).toBe(0);
  }, 60_000);

  it('answer 503 SCRYPT_BUSY when the gate is saturated, even for an unknown account, and recover', async () => {
    const held = heldJobs();
    const blockers = Array.from({ length: SCRYPT_MAX_CONCURRENT + SCRYPT_MAX_QUEUED }, () =>
      scryptGate.run(held.job),
    );
    await new Promise((resolve) => setImmediate(resolve));
    // An unknown e-mail (no stored hash) goes through the decoy, which is also gated.
    await expect(verifyPassword('una-clave-larga', null)).rejects.toMatchObject({
      statusCode: 503,
      details: { reason: 'SCRYPT_BUSY' },
    });
    await expect(hashPassword('una-clave-larga')).rejects.toMatchObject({ statusCode: 503 });
    await held.drain();
    await Promise.all(blockers);
    // The refusal was not remembered by the decoy: the same call works once there is room.
    await expect(verifyPassword('una-clave-larga', null)).resolves.toBe(false);
  }, 60_000);
});
