import type { RefinementCtx } from 'zod';

/** A real key has this many distinct characters; `aaaa...` or `abab...` has two. */
const MIN_DISTINCT_CHARACTERS = 8;

/**
 * Why a shared collector key is not a secret, or `undefined` when it could be.
 *
 * Under `AUTH_MODE=jwks` the key alone opens the four ingestion routes, and
 * its only schema rule used to be a length of 32. The placeholder the example
 * file once shipped (`change-me-with-openssl-rand-base64-48`) is 37 characters
 * long, so an old `.env` or a dashboard variable that kept it would have booted
 * and authenticated anyone who read the repository.
 */
export function ingestionKeyWeakness(value: string): string | undefined {
  const lowered = value.toLowerCase();
  if (lowered.includes('change-me') || lowered.includes('changeme')) {
    return 'AGENT_INGESTION_KEY still holds a placeholder (it contains "change-me"); generate a random value';
  }
  if (new Set(value).size < MIN_DISTINCT_CHARACTERS) {
    return `AGENT_INGESTION_KEY is a repetitive value (fewer than ${MIN_DISTINCT_CHARACTERS} distinct characters); generate a random value`;
  }
  return undefined;
}

export function refuseWeakIngestionKey(value: string, context: RefinementCtx): void {
  const weakness = ingestionKeyWeakness(value);
  if (weakness) context.addIssue({ code: 'custom', message: weakness });
}
