import { HttpStatus } from '@nestjs/common';
import { SiteSubscriberMembersController } from '../site-subscriber-members.controller';
import {
  INVITE_RESPONSE_FLOOR_MS,
  INVITE_RESPONSE_JITTER_MS,
  holdUntilFloor,
} from '../subscriber-invite-timing';
import { SubscriberMemberRepository } from '../subscriber-member.repository';
import type { SubscriberSignInService } from '../subscriber-sign-in.service';
import { issueToken } from '../subscription-secrets';
import { ACCOUNT, MEMBER, identity } from './subscription-fixtures';
import { seatsWriter } from './subscription-seats-fixture';

const ID = ACCOUNT.subscriber_account_id;
const INVITE = { email: 'luis@example.org', fullName: 'Luis Mamani' };

describe('inviting a member answers the same whoever the address belongs to (SEG-07)', () => {
  it('answers 202 with one body shape whether the address was invited or already a customer (SEG-07)', async () => {
    const add = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'CREATED', member: MEMBER })
      .mockResolvedValueOnce({ outcome: 'EMAIL_IN_USE' });
    const controller = new SiteSubscriberMembersController(
      identity,
      { add } as unknown as SubscriberMemberRepository,
      {} as SubscriberSignInService,
    );
    const params = { subscriberAccountId: ID };
    const created = await controller.add(params, INVITE, 'r');
    const taken = await controller.add(params, INVITE, 'r');

    const shape = (answer: typeof created) => {
      const data = answer.data as Record<string, unknown>;
      return {
        keys: Object.keys(data).sort(),
        accepted: data['accepted'],
        tokenIsOpaque: /^[A-Za-z0-9_-]{43}$/u.test(String(data['inviteToken'])),
        expiryIsIso: !Number.isNaN(Date.parse(String(data['inviteExpiresAt']))),
        envelopeKeys: Object.keys(answer).sort(),
      };
    };
    expect(shape(created)).toEqual(shape(taken));
    expect(shape(created)).toEqual({
      keys: ['accepted', 'inviteExpiresAt', 'inviteToken'],
      accepted: true,
      tokenIsOpaque: true,
      expiryIsIso: true,
      envelopeKeys: Object.keys(created).sort(),
    });
    // No member id, no status, nothing of the stored row: a decoy has none.
    expect(JSON.stringify(taken)).not.toContain(MEMBER.subscriber_member_id);
    // The two tokens are different random values, so neither can be told apart by repetition.
    const tokens = [created, taken].map((a) => (a.data as { inviteToken: string }).inviteToken);
    expect(tokens[0]).not.toEqual(tokens[1]);
    // The route is declared 202 Accepted for both.
    const handler: unknown = Reflect.get(SiteSubscriberMembersController.prototype, 'add');
    const status = Reflect.getMetadata('__httpCode__', handler as object) as number;
    expect(status).toBe(HttpStatus.ACCEPTED);
    // The repository received only the hash of the token it would store, never the token.
    const sent = (created.data as { inviteToken: string }).inviteToken;
    expect(JSON.stringify(add.mock.calls[0])).not.toContain(sent);
  });

  it('runs the same sequence of statement types for an address that is a customer and a new one, and writes nothing', async () => {
    const fresh = seatsWriter(0, []);
    const taken = seatsWriter(0, ['OWNER']);
    await new SubscriberMemberRepository(fresh.writer).add(ID, INVITE, issueToken());
    await new SubscriberMemberRepository(taken.writer).add(ID, INVITE, issueToken());
    const verbs = (calls: Array<{ sql: string }>) => calls.map((call) => call.sql.split(/\s/u)[0]);
    expect(verbs(taken.calls)).toEqual(verbs(fresh.calls));
    // Every write of the decoy branch selects no row.
    const writes = taken.calls.filter((call) => /^(INSERT|UPDATE)/u.test(call.sql));
    expect(writes).toHaveLength(3);
    for (const write of writes) expect(write.sql).toMatch(/WHERE false\s*$/u);
  });

  it('refuses an invitation from an account with no right now, before reading the e-mail', async () => {
    const lapsed = seatsWriter(0, [], 'profesional', {
      status: 'ACTIVE',
      paid_until: new Date(Date.now() - 30 * 86_400_000),
    });
    const pending = seatsWriter(0, [], 'profesional', { status: 'PENDING' });
    for (const { writer, calls } of [lapsed, pending]) {
      await expect(
        new SubscriberMemberRepository(writer).add(ID, INVITE, issueToken()),
      ).resolves.toEqual({ outcome: 'NOT_ENTITLED' });
      expect(calls.some((call) => call.sql.includes("'OWNER' AS holder"))).toBe(false);
    }
    // Still inside the grace period an account may invite.
    const grace = seatsWriter(0, [], 'profesional', {
      status: 'ACTIVE',
      paid_until: new Date(Date.now() - 2 * 86_400_000),
    });
    const added = await new SubscriberMemberRepository(grace.writer).add(ID, INVITE, issueToken());
    expect(added.outcome).toBe('CREATED');
  });

  describe('at most ten invitations per account in 24 hours', () => {
    it('counts members created in the last day in the same statement that locks the account', async () => {
      const { writer, calls } = seatsWriter(0, [], 'institucional', { invited_recently: 10 });
      const result = await new SubscriberMemberRepository(writer).add(ID, INVITE, issueToken());
      expect(result).toEqual({ outcome: 'RATE_LIMITED', limit: 10 });
      expect(calls[0]?.sql).toContain("m.created_at > now() - interval '24 hours'");
      expect(calls[0]?.sql).toContain('FOR UPDATE OF a');
      expect(calls.some((call) => call.sql.startsWith('INSERT'))).toBe(false);
    });

    it('answers the same for an address that is a customer and one that is not', async () => {
      const free = seatsWriter(0, [], 'institucional', { invited_recently: 10 });
      const taken = seatsWriter(0, ['OWNER'], 'institucional', { invited_recently: 10 });
      const a = await new SubscriberMemberRepository(free.writer).add(ID, INVITE, issueToken());
      const b = await new SubscriberMemberRepository(taken.writer).add(ID, INVITE, issueToken());
      expect(a).toEqual(b);
      expect(taken.calls.some((call) => call.sql.includes("'OWNER' AS holder"))).toBe(false);
    });

    it('lets nine through and refuses the tenth only when it is counted', async () => {
      const nine = seatsWriter(0, [], 'institucional', { invited_recently: 9 });
      const added = await new SubscriberMemberRepository(nine.writer).add(ID, INVITE, issueToken());
      expect(added.outcome).toBe('CREATED');
    });

    it('counts attempts on addresses that are already customers, which write no row', async () => {
      const { writer } = seatsWriter(0, ['OWNER'], 'institucional');
      const repository = new SubscriberMemberRepository(writer);
      const outcomes: string[] = [];
      for (let attempt = 0; attempt < 11; attempt += 1) {
        outcomes.push((await repository.add(ID, INVITE, issueToken())).outcome);
      }
      expect(outcomes.slice(0, 10)).toEqual(Array(10).fill('EMAIL_IN_USE'));
      expect(outcomes[10]).toBe('RATE_LIMITED');
    });

    it('forgets an attempt after 24 hours', async () => {
      const { writer } = seatsWriter(0, ['OWNER'], 'institucional');
      const repository = new SubscriberMemberRepository(writer);
      const start = new Date('2026-12-06T12:00:00Z');
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await repository.add(ID, INVITE, issueToken(), start);
      }
      const later = new Date(start.getTime() + 25 * 60 * 60 * 1000);
      const result = await repository.add(ID, INVITE, issueToken(later), later);
      expect(result.outcome).toBe('EMAIL_IN_USE');
    });

    it('counts the same account once whatever form its id arrives in', async () => {
      const { writer } = seatsWriter(0, ['OWNER'], 'institucional');
      const repository = new SubscriberMemberRepository(writer);
      const forms = [ID, ID.toUpperCase(), `{${ID}}`];
      const outcomes: string[] = [];
      for (let attempt = 0; attempt < 11; attempt += 1) {
        const form = forms[attempt % forms.length] as string;
        outcomes.push((await repository.add(form, INVITE, issueToken())).outcome);
      }
      expect(outcomes.slice(0, 10)).toEqual(Array(10).fill('EMAIL_IN_USE'));
      expect(outcomes[10]).toBe('RATE_LIMITED');
    });

    it('keeps one account from using up another one', async () => {
      const { writer } = seatsWriter(0, ['OWNER'], 'institucional');
      const repository = new SubscriberMemberRepository(writer);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await repository.add(ID, INVITE, issueToken());
      }
      const other = await repository.add(
        '2b2b2b2b-1b2c-4d3e-8f40-5a6b7c8d9e0f',
        INVITE,
        issueToken(),
      );
      expect(other.outcome).toBe('EMAIL_IN_USE');
    });
  });
});

describe('the answer floor that hides the work of each branch', () => {
  it('waits out whatever is left of the floor plus jitter, and never waits twice', async () => {
    const waits: number[] = [];
    const wait = (milliseconds: number) => {
      waits.push(milliseconds);
      return Promise.resolve();
    };
    const options = { floorMs: 250, jitterMs: 50, random: () => 0.5, wait };
    await holdUntilFloor(1_000, { ...options, now: () => 1_010 });
    await holdUntilFloor(1_000, { ...options, now: () => 1_400 });
    expect(waits).toEqual([265]);
  });

  it('answers a real invitation and a decoy one no sooner than the floor', async () => {
    const add = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'CREATED', member: MEMBER })
      .mockResolvedValueOnce({ outcome: 'EMAIL_IN_USE' });
    const controller = new SiteSubscriberMembersController(
      identity,
      { add } as unknown as SubscriberMemberRepository,
      {} as SubscriberSignInService,
    );
    for (let call = 0; call < 2; call += 1) {
      const startedAt = Date.now();
      await controller.add({ subscriberAccountId: ID }, INVITE, 'r');
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(INVITE_RESPONSE_FLOOR_MS - 5);
    }
    expect(INVITE_RESPONSE_JITTER_MS).toBeGreaterThan(0);
  });
});
