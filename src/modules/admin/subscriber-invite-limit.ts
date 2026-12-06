/** Invitations one account may start in a day, whether or not the address ends up invited. */
export const INVITES_PER_DAY = 10;
export const INVITE_WINDOW_HOURS = 24;
const INVITE_WINDOW_MS = INVITE_WINDOW_HOURS * 60 * 60 * 1000;

/**
 * Counts the invitations an account has started in the last 24 hours, in memory.
 *
 * The durable bound lives in the database: members created or reinstated in the
 * last 24 hours (`created_at`) count against the same limit. That cannot see an
 * invitation that created nothing because the address already belongs to a
 * customer, and those must count too: the site mails an invitation either way,
 * so without them an owner could use the form to mail any number of customers.
 * This window counts every attempt that reaches the e-mail check.
 *
 * It is per process and forgotten on restart, which is acceptable for a
 * guard against abuse by one signed-in owner and costs no migration. If the
 * core ever runs several replicas the effective cap becomes `limit * replicas`.
 */
export class InviteAttemptWindow {
  private readonly attempts = new Map<string, number[]>();

  /** Records an attempt and returns true, or returns false when the account is at its limit. */
  tryRecord(subscriberAccountId: string, nowMs: number = Date.now()): boolean {
    const recent = (this.attempts.get(subscriberAccountId) ?? []).filter(
      (at) => at > nowMs - INVITE_WINDOW_MS,
    );
    if (recent.length >= INVITES_PER_DAY) {
      this.attempts.set(subscriberAccountId, recent);
      return false;
    }
    recent.push(nowMs);
    this.attempts.set(subscriberAccountId, recent);
    return true;
  }
}
