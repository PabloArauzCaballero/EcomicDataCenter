import { ConflictError, RequestValidationError } from '../../../common/errors/application.error';
import { SubscriberAdminRepository } from '../subscriber-admin.repository';
import { ACCOUNT, fakeWriter, type RecordedQuery } from './subscription-fixtures';
import { ID, failure, on } from './subscription-payment-fixtures';

describe('changing an account by hand', () => {
  const eventsOf = (calls: RecordedQuery[]) =>
    on(calls, 'INSERT INTO operations.subscriber_account_event').map((call) => call.replacements);

  it('refuses a state change without a reason of five characters, before anything else', async () => {
    for (const change of [
      { status: 'SUSPENDED' as const },
      { status: 'SUSPENDED' as const, reason: 'mora' },
    ]) {
      const { writer, calls } = fakeWriter((sql) => (sql.includes('FOR UPDATE') ? [ACCOUNT] : []));
      const error = await failure(
        new SubscriberAdminRepository(writer).update(ID, change, 'operator'),
      );
      expect(error).toBeInstanceOf(RequestValidationError);
      expect((error as RequestValidationError).details).toHaveProperty('reason');
      expect(on(calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
    }
  });

  it('needs the reason, and the paid time, to activate a TRIAL account by hand', async () => {
    const trial = { ...ACCOUNT, status: 'TRIAL' as const };
    const noReason = fakeWriter((sql) => (sql.includes('FOR UPDATE') ? [trial] : []));
    await expect(
      new SubscriberAdminRepository(noReason.writer).update(ID, { status: 'ACTIVE' }, 'operator'),
    ).rejects.toBeInstanceOf(RequestValidationError);

    const noDays = fakeWriter((sql) =>
      sql.includes('FOR UPDATE') ? [{ ...trial, paid_until: null }] : [],
    );
    await expect(
      new SubscriberAdminRepository(noDays.writer).update(
        ID,
        { status: 'ACTIVE', reason: 'cortesía de lanzamiento' },
        'operator',
      ),
    ).rejects.toMatchObject({ details: { reason: 'PAYMENT_REQUIRED' } });

    const ok = fakeWriter((sql) => {
      if (sql.includes('FOR UPDATE')) return [trial];
      return sql.startsWith('UPDATE') ? [ACCOUNT] : [];
    });
    await new SubscriberAdminRepository(ok.writer).update(
      ID,
      { status: 'ACTIVE', reason: 'cortesía de lanzamiento' },
      'operator',
    );
    expect(eventsOf(ok.calls)).toEqual([
      expect.objectContaining({ kind: 'STATUS_CHANGED', reason: 'cortesía de lanzamiento' }),
    ]);
  });

  it('refuses to bring a CANCELLED account back without a payment since', async () => {
    const { writer, calls } = fakeWriter((sql) => {
      if (sql.includes('FOR UPDATE')) return [{ ...ACCOUNT, status: 'CANCELLED' }];
      return [];
    });
    const error = await failure(
      new SubscriberAdminRepository(writer).update(
        ID,
        { status: 'ACTIVE', reason: 'el cliente volvió' },
        'operator',
      ),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({
      details: { reason: 'PAYMENT_REQUIRED', from: 'CANCELLED', to: 'ACTIVE' },
    });
    expect(on(calls, 'UPDATE operations.subscriber_account')).toHaveLength(0);
  });

  it('brings it back when a payment stands after the cancellation, and records the change', async () => {
    const { writer, calls } = fakeWriter((sql) => {
      if (sql.includes('FOR UPDATE')) return [{ ...ACCOUNT, status: 'CANCELLED' }];
      if (sql.includes('SELECT 1 AS found FROM operations.subscriber_payment'))
        return [{ found: 1 }];
      if (sql.startsWith('UPDATE')) return [ACCOUNT];
      return [];
    });
    await new SubscriberAdminRepository(writer).update(
      ID,
      { status: 'ACTIVE', reason: 'pagó el 5 de diciembre' },
      'operator',
    );
    expect(eventsOf(calls)).toEqual([
      expect.objectContaining({
        kind: 'STATUS_CHANGED',
        actor: 'operator',
        reason: 'pagó el 5 de diciembre',
        oldValue: '{"status":"CANCELLED"}',
        newValue: '{"status":"ACTIVE"}',
      }),
    ]);
  });

  it('refuses a status that is not a way out of the current one', async () => {
    const { writer } = fakeWriter((sql) => (sql.includes('FOR UPDATE') ? [ACCOUNT] : []));
    await expect(
      new SubscriberAdminRepository(writer).update(
        ID,
        { status: 'TRIAL', reason: 'volver a la prueba' },
        'operator',
      ),
    ).rejects.toMatchObject({ details: { reason: 'INVALID_STATUS_TRANSITION' } });
  });

  it('records a plan change with its old and new values', async () => {
    const { writer, calls } = fakeWriter((sql) => {
      if (sql.includes('FOR UPDATE')) return [ACCOUNT];
      if (sql.startsWith('UPDATE')) return [{ ...ACCOUNT, plan_code: 'profesional' }];
      return [];
    });
    await new SubscriberAdminRepository(writer).update(ID, { planCode: 'profesional' }, 'op');
    expect(eventsOf(calls)).toEqual([
      expect.objectContaining({
        kind: 'PLAN_CHANGED',
        oldValue: '{"planCode":"analista","billingPeriod":"MONTHLY"}',
        newValue: '{"planCode":"profesional","billingPeriod":"MONTHLY"}',
      }),
    ]);
  });

  it('writes no history for a change of invoicing data alone', async () => {
    const { writer, calls } = fakeWriter((sql) => {
      if (sql.includes('FOR UPDATE') || sql.startsWith('UPDATE')) return [ACCOUNT];
      return [];
    });
    await new SubscriberAdminRepository(writer).update(ID, { taxId: '123' }, 'op');
    expect(eventsOf(calls)).toHaveLength(0);
  });

  it('answers null for an account that does not exist', async () => {
    const { writer } = fakeWriter(() => []);
    await expect(
      new SubscriberAdminRepository(writer).update(ID, { taxId: '1' }, 'op'),
    ).resolves.toBeNull();
  });
});
