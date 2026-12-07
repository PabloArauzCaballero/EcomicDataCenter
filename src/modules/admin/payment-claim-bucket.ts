import type { PinoLogger } from 'nestjs-pino';
import { claimBucketLevel } from './payment-claim-rules';

/**
 * The operator's signal that the bucket of claims without an account (the one
 * every new customer shares) is filling: a structured `warn` with counts only,
 * never anything a customer typed, from 70 % of the cap and again when it is full.
 */
export function warnAboutBucket(
  logger: Pick<PinoLogger, 'warn'> | undefined,
  open: number,
  limit: number,
): void {
  const level = claimBucketLevel(open, limit);
  if (level === 'ok') return;
  logger?.warn(
    { bucket: 'claims-without-account', level, open, limit },
    level === 'full'
      ? 'The bucket of payment claims without an account is full: new customers get 429'
      : 'The bucket of payment claims without an account is past 70 % of its cap',
  );
}
