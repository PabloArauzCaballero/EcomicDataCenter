import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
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
 * Cost of every NEW hash. OWASP's floor for scrypt is N=2^17 (r=8, p=1) or an
 * equivalent trade; 2^15 is a step up from the 2^14 this register started with
 * that stays affordable on the small hosts it runs on (about 32 MiB and some
 * 100 ms per derivation). Hashes made at a lower cost keep verifying -- the
 * cost travels inside each stored hash -- and are rewritten at the next
 * successful sign-in (see `passwordNeedsRehash`).
 */
export const SCRYPT_COST = 32768;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELISM = 1;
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

/** Hashes a password as `scrypt$N$r$p$saltB64$hashB64`. */
export async function hashPassword(password: string): Promise<string> {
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
 */
let decoyHash: Promise<string> | null = null;
function decoy(): Promise<string> {
  decoyHash ??= hashPassword(randomBytes(24).toString('base64url'));
  return decoyHash;
}

/**
 * Checks a password against a stored hash in constant time.
 *
 * A null or malformed hash still runs the full derivation against a decoy and
 * then answers false, so «no such account» and «wrong password» cost the same.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parsed = parseHash(stored) ?? parseHash(await decoy());
  if (!parsed) return false;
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
  if (parsed.cost < SCRYPT_COST && SCRYPT_COST % parsed.cost === 0) {
    for (let pad = SCRYPT_COST / parsed.cost - 1; pad > 0; pad -= 1) {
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
