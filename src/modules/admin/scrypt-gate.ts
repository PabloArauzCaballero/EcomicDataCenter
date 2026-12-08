import { InfrastructureError } from '../../common/errors/application.error';

/**
 * How many scrypt derivations may run at once in this process.
 *
 * Node runs scrypt on libuv's thread pool, which has four threads unless
 * `UV_THREADPOOL_SIZE` says otherwise, and the same pool serves file system and
 * DNS work. A derivation costs about 250 ms of one thread (N=2^15, p=3), and
 * every sign-in attempt pays one whether the e-mail exists or not (that is what
 * keeps the timing from telling), so a modest stream of attempts would keep all
 * four threads busy and starve everything else. Three leaves at least one
 * thread of the default pool free; the runbook recommends a larger pool as well.
 */
export const SCRYPT_MAX_CONCURRENT = 3;
/**
 * How many derivations may wait for a slot. Past it a request is refused at once
 * with 503 instead of queueing without bound: at ~250 ms on three slots, sixteen
 * waiting is a wait of about 1.5 s, which an honest burst can bear and a flood
 * cannot turn into memory or latency without limit.
 */
export const SCRYPT_MAX_QUEUED = 16;

/** A bounded gate: `limit` jobs run, `maxQueued` wait in order, the rest are refused. */
export class ConcurrencyGate {
  private running = 0;
  private highWater = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly limit: number,
    private readonly maxQueued: number,
  ) {}

  /** Runs `job` when a slot is free. Rejects with a 503 `SCRYPT_BUSY` when the queue is full. */
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) {
      if (this.waiting.length >= this.maxQueued) {
        throw new InfrastructureError('Password hashing is busy; try again in a moment', {
          reason: 'SCRYPT_BUSY',
        });
      }
      // The slot is handed over by `release`, which keeps `running` as it is.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
      this.highWater = Math.max(this.highWater, this.running);
    }
    try {
      return await job();
    } finally {
      this.release();
    }
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running -= 1;
  }

  /** The most jobs that ever ran at once, for tests and the operator's diagnosis. */
  get peak(): number {
    return this.highWater;
  }

  get inFlight(): number {
    return this.running;
  }

  get queued(): number {
    return this.waiting.length;
  }
}

/** The process-wide gate every password derivation goes through. */
export const scryptGate = new ConcurrencyGate(SCRYPT_MAX_CONCURRENT, SCRYPT_MAX_QUEUED);
