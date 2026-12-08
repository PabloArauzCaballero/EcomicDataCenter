import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { scryptGate } from './scrypt-gate';
import type { TokenPurpose } from './subscription.schemas';

/**
 * The secrets a subscriber holds and the forms in which the register keeps them.
 *
 * Nothing secret is ever stored as given: a password becomes an scrypt hash
 * with its own salt, an API key and a one-time token become the SHA-256 of the
 * value handed out once. None of these functions log, and none of their
 * errors carry the value they were given.
 */

export const PASSWORD_MINIMUM_LENGTH = 10;
export const API_KEY_PREFIX = 'obs_live_';
/** How many leading characters of a key are kept in clear to tell keys apart. */
export const API_KEY_VISIBLE_LENGTH = 16;
/** An activation link: the customer may open the e-mail days after the operator sends it. */
export const TOKEN_VALIDITY_DAYS = 7;
/**
 * A password-reset link. It opens a way past the password, so it is short: an
 * hour is enough to read an e-mail and the window for a stolen link is small.
 */
export const RESET_TOKEN_VALIDITY_MINUTES = 60;

/**
 * Cost of every NEW hash: N=2^15, r=8, p=3. OWASP lists this pair as an
 * equivalent of its first choice (N=2^17, r=8, p=1) and the reason to take it is
 * memory: a derivation holds 128 * N * r bytes, so 2^15 is 32 MiB where 2^17 is
 * 128 MiB, and Node runs four derivations at once on its thread pool -- 512 MiB
 * of RAM on the small shared hosts this register runs on, against 128 MiB here. Time
 * measured on the 16 GB development PC (median of five, `scryptSync`): the old
 * N=2^15/p=1 took 86 ms, this one takes 246 ms, N=2^17/p=1 takes 418 ms.
 *
 * Hashes made at a lower cost keep verifying -- the parameters travel inside
 * each stored hash -- and are rewritten at the next successful sign-in (see
 * `passwordNeedsRehash`), which is also how the 2^15/p=1 hashes written by the
 * previous version of this file move up.
 */
export const SCRYPT_COST = 32768;
const SCRYPT_BLOCK_SIZE = 8;
export const SCRYPT_PARALLELISM = 3;
const SCRYPT_KEY_LENGTH = 64;
const SALT_BYTES = 16;
/** Plain constant so the maximum memory of a derivation is explicit: 128 * N * r bytes. */
const scryptMemory = (cost: number, blockSize: number) => 128 * cost * blockSize;

function deriveKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, keyLength, options, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/**
 * Hashes a password as `scrypt$N$r$p$saltB64$hashB64`.
 *
 * It takes one slot of `scryptGate` (at most `SCRYPT_MAX_CONCURRENT` derivations
 * run at once in the process); with the queue full it fails with a 503
 * `SCRYPT_BUSY` before any work starts.
 */
export function hashPassword(password: string): Promise<string> {
  return scryptGate.run(() => hashPasswordNow(password));
}

async function hashPasswordNow(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await deriveKey(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_COST,
    r: SCRYPT_BLOCK_SIZE,
    p: SCRYPT_PARALLELISM,
    maxmem: 2 * scryptMemory(SCRYPT_COST, SCRYPT_BLOCK_SIZE) + 32 * 1024 * 1024,
  });
  return [
    'scrypt',
    SCRYPT_COST,
    SCRYPT_BLOCK_SIZE,
    SCRYPT_PARALLELISM,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/**
 * A stored hash used when the account is unknown or has no password yet.
 *
 * Verifying against it costs the same scrypt work as a real comparison, so the
 * time a sign-in takes does not tell a caller whether an e-mail has an account.
 *
 * It is derived INSIDE the slot that `verifyPassword` already holds (it never
 * takes a second one) and by every check, known account or not: the first
 * derivation of the process is paid by whoever comes first, so neither the
 * admission to the gate nor the work done depends on whether the e-mail exists.
 */
let decoyHash: Promise<string> | null = null;
function decoy(): Promise<string> {
  decoyHash ??= hashPasswordNow(randomBytes(24).toString('base64url')).catch((error: unknown) => {
    // A failure must not be remembered: the next check tries again.
    decoyHash = null;
    throw error;
  });
  return decoyHash;
}

/**
 * Checks a password against a stored hash in constant time.
 *
 * A null or malformed hash still runs the full derivation against a decoy and
 * then answers false, so "no such account" and "wrong password" cost the same.
 *
 * Every check, known account or not, takes exactly ONE slot of `scryptGate`
 * before any work, and inside it resolves the decoy and verifies (with any
 * padding of an old hash). Under load the answer is a 503 `SCRYPT_BUSY` at the
 * door for known and unknown alike, never half-way through, so neither the
 * refusal nor the occupancy of the gate tells whether an e-mail has an account.
 */
export function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  return scryptGate.run(async () => {
    const decoyStored = await decoy();
    const parsed = parseHash(stored) ?? parseHash(decoyStored);
    if (!parsed) return false;
    return verifyParsed(password, stored, parsed);
  });
}

async function verifyParsed(
  password: string,
  stored: string | null,
  parsed: ParsedHash,
): Promise<boolean> {
  const options = {
    N: parsed.cost,
    r: parsed.blockSize,
    p: parsed.parallelism,
    maxmem: 2 * scryptMemory(parsed.cost, parsed.blockSize) + 32 * 1024 * 1024,
  };
  const derived = await deriveKey(password, parsed.salt, parsed.hash.length, options);
  // A hash made at a lower cost would verify faster than the decoy (which is at
  // the current cost), and that gap would tell a caller which e-mails have an
  // account. Pad the work up to the current cost with throw-away derivations.
  // The work of one derivation is proportional to N * r * p.
  const work = parsed.cost * parsed.blockSize * parsed.parallelism;
  const currentWork = SCRYPT_COST * SCRYPT_BLOCK_SIZE * SCRYPT_PARALLELISM;
  if (work < currentWork && currentWork % work === 0) {
    for (let pad = currentWork / work - 1; pad > 0; pad -= 1) {
      await deriveKey(password, parsed.salt, 32, options);
    }
  }
  const matches = derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  return matches && parseHash(stored) !== null;
}

/**
 * Whether a stored hash was made with weaker parameters than a new one would
 * get, so the caller should rewrite it while it holds the plain password.
 */
export function passwordNeedsRehash(stored: string | null): boolean {
  const parsed = parseHash(stored);
  return (
    parsed !== null &&
    (parsed.cost < SCRYPT_COST ||
      parsed.blockSize < SCRYPT_BLOCK_SIZE ||
      parsed.parallelism < SCRYPT_PARALLELISM)
  );
}

interface ParsedHash {
  readonly cost: number;
  readonly blockSize: number;
  readonly parallelism: number;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

function parseHash(stored: string | null): ParsedHash | null {
  if (!stored) return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [cost, blockSize, parallelism] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const hash = Buffer.from(parts[5] ?? '', 'base64');
  const sane =
    Number.isInteger(cost) &&
    cost >= 1024 &&
    cost <= 1 << 20 &&
    Number.isInteger(blockSize) &&
    blockSize >= 1 &&
    blockSize <= 32 &&
    Number.isInteger(parallelism) &&
    parallelism >= 1 &&
    parallelism <= 16 &&
    salt.length >= SALT_BYTES &&
    hash.length >= 32;
  return sane ? { cost, blockSize, parallelism, salt, hash } : null;
}

/** SHA-256 in lowercase hex: the only form in which keys and tokens are kept. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface IssuedApiKey {
  /** The full key, shown to the customer once and never stored. */
  readonly key: string;
  readonly prefix: string;
  readonly hash: string;
}

export function issueApiKey(): IssuedApiKey {
  const key = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { key, prefix: key.slice(0, API_KEY_VISIBLE_LENGTH), hash: sha256Hex(key) };
}

export interface IssuedToken {
  readonly token: string;
  readonly hash: string;
  readonly expiresAt: Date;
}

/** What the register keeps of a token: its hash and when it lapses, never the token. */
export type StoredToken = Pick<IssuedToken, 'hash' | 'expiresAt'>;

export function storedForm(token: IssuedToken): StoredToken {
  return { hash: token.hash, expiresAt: token.expiresAt };
}

/** How long a token of each purpose lives, in milliseconds. */
export function tokenLifetimeMs(purpose: TokenPurpose): number {
  return purpose === 'RESET'
    ? RESET_TOKEN_VALIDITY_MINUTES * 60 * 1000
    : TOKEN_VALIDITY_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * A single-use token from `now`: seven days for an ACTIVATE link, one hour for
 * a RESET link. Defaults to ACTIVATE, the only purpose that existed before the
 * two lived differently.
 */
export function issueToken(
  now: Date = new Date(),
  purpose: TokenPurpose = 'ACTIVATE',
): IssuedToken {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + tokenLifetimeMs(purpose));
  return { token, hash: sha256Hex(token), expiresAt };
}
