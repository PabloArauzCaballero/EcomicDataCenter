import { AccountNotEntitledError, ConflictError } from '../../../common/errors/application.error';
import { AdminSubscriptionsController } from '../admin-subscriptions.controller';
import { SiteSubscriberCredentialsController } from '../site-subscriber-credentials.controller';
import { SiteSubscriberNoticesController } from '../site-subscriber-notices.controller';
import { SiteSubscriptionsController } from '../site-subscriptions.controller';
import { SubscriberAccountRepository } from '../subscriber-account.repository';
import type { SubscriberAdminRepository } from '../subscriber-admin.repository';
import { SubscriberKeyRepository } from '../subscriber-key.repository';
import type { SubscriberMemberRepository } from '../subscriber-member.repository';
import type { NoticeCandidate, SubscriberNoticeRepository } from '../subscriber-notice.repository';
import type { SubscriberPaymentRepository } from '../subscriber-payment.repository';
import type { SubscriberSessionRepository } from '../subscriber-session.repository';
import type { SubscriberSignInService } from '../subscriber-sign-in.service';
import { CURRENT_MONTH } from '../subscription-account-row';
import { PLAN_LIMITS, maxActiveKeysFor, maxMembersFor } from '../subscription-plan-limits';
import * as secrets from '../subscription-secrets';
import { ACCOUNT, fakeWriter, identity } from './subscription-fixtures';

const ID = ACCOUNT.subscriber_account_id;
const DAY = 24 * 60 * 60 * 1000;
const ISSUED = { prefix: 'obs_live_abcdefg', hash: 'a'.repeat(64) };

/** The locked row `keys.create` reads: how many keys are active, and the account's state. */
function keysWriter(
  active: number,
  account: { plan_code: string; status: string; paid_until: Date | null },
) {
  return fakeWriter((sql) => {
    if (sql.includes('FOR UPDATE OF a')) return [{ active: String(active), ...account }];
    if (sql.startsWith('INSERT INTO operations.subscriber_api_key')) return [{ api_key_id: 'k-1' }];
    return [];
  });
}

const inDays = (days: number) => new Date(Date.now() + days * DAY);

describe("API keys: the limit is the plan's, and only a paying account mints", () => {
  it('holds the limits in one table the core owns', () => {
    expect(PLAN_LIMITS).toEqual({
      analista: { maxActiveKeys: 1, seats: 1 },
      profesional: { maxActiveKeys: 3, seats: 3 },
      institucional: { maxActiveKeys: 10, seats: 10 },
    });
    // The owner takes the first seat, so members are one fewer than seats.
    expect([maxMembersFor('analista'), maxMembersFor('profesional')]).toEqual([0, 2]);
    expect(maxActiveKeysFor('institucional')).toBe(10);
  });

  it.each([
    ['analista', 1, 'LIMIT_REACHED'],
    ['analista', 0, 'CREATED'],
    ['profesional', 2, 'CREATED'],
    ['profesional', 3, 'LIMIT_REACHED'],
    ['institucional', 9, 'CREATED'],
    ['institucional', 10, 'LIMIT_REACHED'],
  ])('plan %s with %i active keys: %s', async (plan_code, active, outcome) => {
    const { writer } = keysWriter(active, { plan_code, status: 'ACTIVE', paid_until: inDays(5) });
    const result = await new SubscriberKeyRepository(writer).create(ID, 'x', ISSUED);
    expect(result.outcome).toBe(outcome);
    if (result.outcome === 'LIMIT_REACHED') {
      expect(result.maxActiveKeys).toBe(maxActiveKeysFor(plan_code as 'analista'));
    }
  });

  it.each([
    ['PENDING', null],
    ['SUSPENDED', inDays(20)],
    ['CANCELLED', inDays(20)],
    ['ACTIVE', inDays(-10)],
    ['ACTIVE', null],
    ['TRIAL', inDays(-6)],
  ])('mints nothing for a %s account paid until %s', async (status, paid_until) => {
    const { writer, calls } = keysWriter(0, { plan_code: 'profesional', status, paid_until });
    const result = await new SubscriberKeyRepository(writer).create(ID, 'x', ISSUED);
    expect(result).toEqual({ outcome: 'NOT_ENTITLED' });
    expect(calls.some((call) => call.sql.startsWith('INSERT'))).toBe(false);
  });

  it.each([
    ['ACTIVE', inDays(2)],
    ['TRIAL', inDays(1)],
    // Five days of grace after paid_until still count as having the right.
    ['ACTIVE', inDays(-3)],
  ])('still mints for a %s account paid until %s', async (status, paid_until) => {
    const { writer } = keysWriter(0, { plan_code: 'analista', status, paid_until });
    const result = await new SubscriberKeyRepository(writer).create(ID, 'x', ISSUED);
    expect(result.outcome).toBe('CREATED');
  });

  it("answers 422 for an account with no plan and 409 with the plan's own limit", async () => {
    const create = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'NOT_ENTITLED' })
      .mockResolvedValueOnce({ outcome: 'LIMIT_REACHED', active: 3, maxActiveKeys: 3 });
    const controller = new SiteSubscriptionsController(
      identity,
      {} as SubscriberAccountRepository,
      {} as SubscriberAdminRepository,
      { create } as unknown as SubscriberKeyRepository,
      {} as SubscriberSignInService,
    );
    const params = { subscriberAccountId: ID };
    // A body that asks for 100 keys changes nothing: the repository is never told.
    const body = { label: 'x', maxActiveKeys: 100 };
    await expect(controller.createKey(params, body, 'r')).rejects.toBeInstanceOf(
      AccountNotEntitledError,
    );
    const full = controller.createKey(params, body, 'r');
    await expect(full).rejects.toBeInstanceOf(ConflictError);
    await expect(full).rejects.toMatchObject({ details: { active: 3, maxActiveKeys: 3 } });
    expect(JSON.stringify(create.mock.calls)).not.toContain('100');
    expect(create.mock.calls[0]).toHaveLength(3);
  });
});

/** An account row and the counter `recordUsage` reads or adds to. */
function usageWriter(account: object | null, used = 41) {
  return fakeWriter((sql) => {
    if (sql.startsWith('INSERT INTO operations.subscriber_usage')) return [{ used: used + 1 }];
    if (sql.includes('FROM operations.subscriber_account')) return account ? [account] : [];
    if (sql.includes('FROM operations.subscriber_usage')) return [{ used }];
    return [];
  });
}

describe('POST /usage only counts for an account with a right now', () => {
  const wrote = (calls: Array<{ sql: string }>) =>
    calls.some((call) => call.sql.startsWith('INSERT INTO operations.subscriber_usage'));

  it('adds to the counter of an entitled account', async () => {
    const { writer, calls } = usageWriter(ACCOUNT);
    const result = await new SubscriberKeyRepository(writer).recordUsage(ID, 'DOWNLOAD', 3);
    expect(result).toEqual({ outcome: 'RECORDED', used: 42 });
    expect(wrote(calls)).toBe(true);
  });

  it.each([
    ['PENDING', null],
    ['SUSPENDED', inDays(20)],
    ['CANCELLED', inDays(20)],
    ['ACTIVE', inDays(-30)],
  ])(
    'adds nothing for a %s account paid until %s, and reports the figure as it was',
    async (status, paid_until) => {
      const { writer, calls } = usageWriter({ ...ACCOUNT, status, paid_until });
      const result = await new SubscriberKeyRepository(writer).recordUsage(ID, 'DOWNLOAD', 3);
      expect(result).toEqual({ outcome: 'NOT_ENTITLED', used: 41 });
      expect(wrote(calls)).toBe(false);
    },
  );

  it('reports an unknown account', async () => {
    const { writer, calls } = usageWriter(null);
    await expect(new SubscriberKeyRepository(writer).recordUsage(ID, 'API', 1)).resolves.toEqual({
      outcome: 'NO_ACCOUNT',
    });
    expect(wrote(calls)).toBe(false);
  });

  it('keeps the {used} answer whether or not it counted', async () => {
    const recordUsage = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'RECORDED', used: 5 })
      .mockResolvedValueOnce({ outcome: 'NOT_ENTITLED', used: 4 });
    const controller = new SiteSubscriptionsController(
      identity,
      {} as SubscriberAccountRepository,
      {} as SubscriberAdminRepository,
      { recordUsage } as unknown as SubscriberKeyRepository,
      {} as SubscriberSignInService,
    );
    const body = { subscriberAccountId: ID, usageKind: 'API' as const, amount: 1 };
    expect((await controller.recordUsage(body, 'r')).data).toEqual({ used: 5 });
    expect((await controller.recordUsage(body, 'r')).data).toEqual({ used: 4 });
  });
});

describe('the usage month is the La Paz month, like the payment day', () => {
  it('reads the clock in America/La_Paz, not UTC', () => {
    expect(CURRENT_MONTH).toContain("AT TIME ZONE 'America/La_Paz'");
    expect(CURRENT_MONTH).not.toContain("'UTC'");
  });

  it('is what every counter read and write is keyed on', async () => {
    const { writer, calls } = usageWriter(ACCOUNT);
    const keys = new SubscriberKeyRepository(writer);
    await keys.recordUsage(ID, 'API', 1);
    await keys.recordUsage(ID, 'API', 1);
    const insert = calls.find((call) =>
      call.sql.startsWith('INSERT INTO operations.subscriber_usage'),
    );
    expect(insert?.sql).toContain(CURRENT_MONTH);
    const read = fakeWriter(() => []);
    await new SubscriberAccountRepository(read.writer).currentUsage(ID);
    expect(read.calls[0]?.sql).toContain(CURRENT_MONTH);
  });
});

describe('notices/candidates hands out the minimum the site builds a notice from', () => {
  function candidate(overrides: Partial<NoticeCandidate['account']>): NoticeCandidate {
    return {
      account: {
        ...ACCOUNT,
        organization: 'Org SA',
        legal_name: 'Razón Social SRL',
        tax_id: '1020304011',
        ...overrides,
      },
      usage: [{ usageKind: 'API', used: 9 }],
      members: 2,
    };
  }

  it('drops tax data, lock and session version, and accounts that cannot get a notice', async () => {
    const rows = [
      candidate({}),
      candidate({ subscriber_account_id: 'lapsed', status: 'ACTIVE', paid_until: inDays(-30) }),
      candidate({ subscriber_account_id: 'suspended', status: 'SUSPENDED' }),
      candidate({ subscriber_account_id: 'grace', status: 'ACTIVE', paid_until: inDays(-2) }),
    ];
    const controller = new SiteSubscriberNoticesController(identity, {
      candidates: () => Promise.resolve(rows),
    } as unknown as SubscriberNoticeRepository);
    const answer = await controller.candidates('r');
    const items = (answer.data as { items: Array<Record<string, unknown>> }).items;
    expect(
      items.map((item) => (item.account as { subscriberAccountId: string }).subscriberAccountId),
    ).toEqual([ID, 'grace']);
    // Exactly the fields the site reads (NoticeAccount) and nothing else.
    expect(Object.keys(items[0]!.account as object).sort()).toEqual(
      [
        'email',
        'effectiveStatus',
        'entitled',
        'fullName',
        'paidUntil',
        'planCode',
        'subscriberAccountId',
      ].sort(),
    );
    expect(items[0]).toMatchObject({ usage: [{ usageKind: 'API', used: 9 }], members: 2 });
    const serialized = JSON.stringify(answer);
    for (const secret of [
      '1020304011',
      'Razón Social',
      'Org SA',
      'sessionVersion',
      'lockedUntil',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
});

describe('tokens: a reset lives an hour, an activation seven days', () => {
  const NOW = new Date('2026-12-06T12:00:00.000Z');

  it('gives each purpose its own life', () => {
    expect(secrets.issueToken(NOW, 'RESET').expiresAt.getTime() - NOW.getTime()).toBe(60 * 60_000);
    expect(secrets.issueToken(NOW, 'ACTIVATE').expiresAt.getTime() - NOW.getTime()).toBe(7 * DAY);
    // The default is the activation link, as before.
    expect(secrets.issueToken(NOW).expiresAt.getTime() - NOW.getTime()).toBe(7 * DAY);
  });

  it('issues the self-service reset for an hour', async () => {
    const holder = { email: 'ana@example.org', fullName: 'Ana', memberId: null };
    const issueReset = jest.fn().mockResolvedValue(holder);
    const controller = new SiteSubscriberCredentialsController(
      identity,
      { issueReset } as unknown as SubscriberAccountRepository,
      {} as SubscriberSessionRepository,
      {} as SubscriberSignInService,
    );
    const reply = { status: () => ({ send: jest.fn() }) };
    const before = Date.now();
    await controller.requestReset({ email: 'ana@example.org' }, 'r', reply as never);
    const stored = (issueReset.mock.calls[0] as [string, { expiresAt: Date }])[1];
    expect(stored.expiresAt.getTime() - before).toBeLessThanOrEqual(60 * 60_000 + 1000);
    expect(stored.expiresAt.getTime() - before).toBeGreaterThan(59 * 60_000);
  });

  it("issues the operator's token with the life of the purpose asked for", async () => {
    const issueToken = jest.fn().mockResolvedValue(true);
    const controller = new AdminSubscriptionsController(
      identity,
      { issueToken } as unknown as SubscriberAdminRepository,
      {} as SubscriberPaymentRepository,
      {} as SubscriberSessionRepository,
      {} as SubscriberMemberRepository,
    );
    const params = { subscriberAccountId: ID };
    const before = Date.now();
    const reset = await controller.issueToken(params, { purpose: 'RESET' }, 'r');
    const activate = await controller.issueToken(params, { purpose: 'ACTIVATE' }, 'r');
    const life = (answer: { data: unknown }) =>
      new Date((answer.data as { expiresAt: string }).expiresAt).getTime() - before;
    expect(life(reset)).toBeLessThanOrEqual(60 * 60_000 + 1000);
    expect(life(activate)).toBeGreaterThan(6 * DAY);
  });
});

describe('spending a token: purpose, terms and cost', () => {
  const holder = [{ subscriber_account_id: ID, subscriber_member_id: null }];

  it('spends only a token of the purpose the caller names', async () => {
    const { writer, calls } = fakeWriter((sql) =>
      sql.includes('subscriber_token') ? holder : [ACCOUNT],
    );
    await new SubscriberAccountRepository(writer).activate('h'.repeat(64), 'x', 'v1', 'RESET');
    const spend = calls[0]!;
    expect(spend.sql).toContain('purpose = COALESCE(CAST(:purpose AS text), purpose)');
    expect(spend.replacements).toMatchObject({ purpose: 'RESET' });
    // Not naming one keeps the earlier behaviour: any live token.
    const open = fakeWriter((sql) => (sql.includes('subscriber_token') ? holder : [ACCOUNT]));
    await new SubscriberAccountRepository(open.writer).activate('h'.repeat(64), 'x', 'v1');
    expect(open.calls[0]?.replacements).toMatchObject({ purpose: null });
  });

  it('writes the accepted terms once and never rewrites them', async () => {
    const { writer, calls } = fakeWriter((sql) =>
      sql.includes('subscriber_token') ? holder : [ACCOUNT],
    );
    await new SubscriberAccountRepository(writer).activate('h'.repeat(64), 'x', 'v-attacker');
    const update = calls.find((call) =>
      call.sql.startsWith('UPDATE operations.subscriber_account'),
    );
    expect(update?.sql).toContain(
      'terms_version = CASE WHEN terms_accepted_at IS NULL THEN :termsVersion',
    );
    expect(update?.sql).toContain('terms_accepted_at = COALESCE(terms_accepted_at, now())');
    expect(update?.sql).not.toMatch(/terms_accepted_at = now\(\)/u);
  });

  it('can tell a live token from a spent one without spending it', async () => {
    const live = fakeWriter(() => [{ found: 1 }]);
    await expect(
      new SubscriberAccountRepository(live.writer).tokenIsLive('h'.repeat(64), 'ACTIVATE'),
    ).resolves.toBe(true);
    const sql = live.calls[0]!.sql;
    expect(sql).toMatch(/^SELECT/u);
    expect(sql).toContain('used_at IS NULL AND expires_at > now()');
    expect(live.calls[0]?.replacements).toMatchObject({ purpose: 'ACTIVATE' });
    const dead = fakeWriter(() => []);
    await expect(
      new SubscriberAccountRepository(dead.writer).tokenIsLive('h'.repeat(64), null),
    ).resolves.toBe(false);
  });

  it('refuses a dead token before running scrypt on the password', async () => {
    const hash = jest.spyOn(secrets, 'hashPassword');
    const activate = jest.fn();
    const controller = new SiteSubscriberCredentialsController(
      identity,
      {
        tokenIsLive: jest.fn().mockResolvedValue(false),
        activate,
      } as unknown as SubscriberAccountRepository,
      {} as SubscriberSessionRepository,
      {} as SubscriberSignInService,
    );
    const body = { token: 't'.repeat(43), password: 'una-clave-larga', termsVersion: 'v1' };
    await expect(controller.activate(body, 'r')).rejects.toMatchObject({ statusCode: 400 });
    expect(hash).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    hash.mockRestore();
  });

  it('passes the purpose it was given down to the token lookup and the spend', async () => {
    const tokenIsLive = jest.fn().mockResolvedValue(true);
    const activate = jest.fn().mockResolvedValue({ account: ACCOUNT, member: null });
    const controller = new SiteSubscriberCredentialsController(
      identity,
      { tokenIsLive, activate } as unknown as SubscriberAccountRepository,
      {} as SubscriberSessionRepository,
      {} as SubscriberSignInService,
    );
    const body = {
      token: 't'.repeat(43),
      password: 'una-clave-larga',
      termsVersion: 'v1',
      purpose: 'RESET' as const,
    };
    await controller.activate(body, 'r');
    expect(tokenIsLive).toHaveBeenCalledWith(secrets.sha256Hex(body.token), 'RESET');
    expect((activate.mock.calls[0] as unknown[])[3]).toBe('RESET');
  });
});
