import { ACCOUNT, MEMBER, fakeWriter } from './subscription-fixtures';

/**
 * Answers the seat count, the e-mail holders and the insert of `add`. The plan
 * decides the seats: `profesional` has three, so two members besides the owner.
 */
export function seatsWriter(
  active: number,
  holders: string[],
  planCode = 'profesional',
  account: { status?: string; paid_until?: Date | null; invited_recently?: number } = {},
) {
  return fakeWriter((sql, replacements) => {
    if (sql.includes('FOR UPDATE OF a')) {
      return [
        {
          // Postgres prints a uuid canonically, whatever form the caller sent.
          account_key: String(replacements['subscriberAccountId'])
            .replace(/[{}]/gu, '')
            .toLowerCase(),
          active: String(active),
          invited_recently: String(account.invited_recently ?? 0),
          plan_code: planCode,
          status: account.status ?? 'ACTIVE',
          paid_until: account.paid_until === undefined ? ACCOUNT.paid_until : account.paid_until,
        },
      ];
    }
    if (sql.includes("'OWNER' AS holder")) return holders.map((holder) => ({ holder }));
    if (sql.startsWith('INSERT INTO operations.subscriber_member')) return [MEMBER];
    return [];
  });
}
