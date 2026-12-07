import { AdminSubscriptionsController } from '../admin-subscriptions.controller';
import { SiteSubscriberCredentialsController } from '../site-subscriber-credentials.controller';
import { SubscriberAccountRepository } from '../subscriber-account.repository';
import type { SubscriberAdminRepository } from '../subscriber-admin.repository';
import type { SubscriberMemberRepository } from '../subscriber-member.repository';
import type { SubscriberPaymentRepository } from '../subscriber-payment.repository';
import type { SubscriberSessionRepository } from '../subscriber-session.repository';
import type { SubscriberSignInService } from '../subscriber-sign-in.service';
import * as secrets from '../subscription-secrets';
import { ACCOUNT, fakeWriter, identity } from './subscription-fixtures';

const ID = ACCOUNT.subscriber_account_id;
const DAY = 24 * 60 * 60 * 1000;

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
    // Not naming one keeps the earlier behaviour, a token of either purpose.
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
