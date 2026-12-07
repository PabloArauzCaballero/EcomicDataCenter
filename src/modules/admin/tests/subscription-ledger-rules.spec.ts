import {
  judgeStatusTransition,
  latestStandingPaymentId,
  recomputeEntitlement,
  reversalNeedsSnapshot,
  type LedgerEntry,
} from '../subscription-billing';

const LA_PAZ_END = (day: string) => new Date(`${day}T23:59:59.000-04:00`);

describe('the entitlement recomputed from the ledger', () => {
  const payment = (
    id: string,
    coversUntil: string,
    over: Partial<LedgerEntry> = {},
  ): LedgerEntry => ({
    kind: 'PAYMENT',
    paymentId: id,
    reversesPaymentId: null,
    coversUntil,
    previousPaidUntil: null,
    previousStatus: 'PENDING',
    ...over,
  });
  const reversal = (id: string, of: string, coversUntil: string): LedgerEntry => ({
    kind: 'REVERSAL',
    paymentId: id,
    reversesPaymentId: of,
    coversUntil,
    previousPaidUntil: null,
    previousStatus: null,
  });

  it('falls back to the latest payment that still stands', () => {
    const entries = [
      payment('a', '2026-11-30'),
      payment('b', '2027-11-30'),
      reversal('r', 'b', '2027-11-30'),
    ];
    expect(recomputeEntitlement('ACTIVE', entries)).toEqual({
      paidUntil: LA_PAZ_END('2026-11-30'),
      status: 'ACTIVE',
    });
  });

  // The ledger math alone would keep the later day when an earlier payment is
  // reversed, which hands the earlier period over for free. The API never gets
  // there: it only reverses the latest payment (`latestStandingPaymentId`).
  it('knows only the days of the payments that stand, whichever was reversed', () => {
    const entries = [
      payment('a', '2026-11-30'),
      payment('b', '2026-12-31'),
      reversal('r', 'a', '2026-11-30'),
    ];
    expect(recomputeEntitlement('ACTIVE', entries).paidUntil).toEqual(LA_PAZ_END('2026-12-31'));
  });

  it('picks the one payment that may be reversed: the latest day that stands', () => {
    expect(latestStandingPaymentId([])).toBeNull();
    expect(latestStandingPaymentId([payment('a', '2026-11-30')])).toBe('a');
    expect(latestStandingPaymentId([payment('a', '2026-11-30'), payment('b', '2026-12-31')])).toBe(
      'b',
    );
    // A reversed payment is out of the running, however late it covered.
    expect(
      latestStandingPaymentId([
        payment('a', '2026-11-30'),
        payment('b', '2027-12-31'),
        reversal('r', 'b', '2027-12-31'),
      ]),
    ).toBe('a');
    // Two payments for the same day: the last recorded goes first.
    expect(latestStandingPaymentId([payment('a', '2026-12-31'), payment('b', '2026-12-31')])).toBe(
      'b',
    );
  });

  it('refuses to guess the earlier state only when it would leave nothing standing and has no snapshot', () => {
    const legacy = payment('a', '2026-11-30', { previousStatus: null });
    const traced = payment('b', '2026-12-31');
    expect(reversalNeedsSnapshot([legacy], 'a')).toBe(true);
    expect(reversalNeedsSnapshot([legacy, traced], 'b')).toBe(false);
    expect(reversalNeedsSnapshot([traced], 'b')).toBe(false);
    // The legacy payment was reversed before: the account still hangs on its missing snapshot.
    expect(reversalNeedsSnapshot([legacy, reversal('r', 'a', '2026-11-30'), traced], 'b')).toBe(
      true,
    );
  });

  it('sends an account whose only payment is reversed back to PENDING without days', () => {
    const entries = [payment('a', '2026-12-31'), reversal('r', 'a', '2026-12-31')];
    expect(recomputeEntitlement('ACTIVE', entries)).toEqual({ paidUntil: null, status: 'PENDING' });
  });

  it('restores the trial it found', () => {
    const trialEnd = new Date('2026-12-10T10:00:00Z');
    const entries = [
      payment('a', '2027-01-10', { previousPaidUntil: trialEnd, previousStatus: 'TRIAL' }),
      reversal('r', 'a', '2027-01-10'),
    ];
    expect(recomputeEntitlement('ACTIVE', entries)).toEqual({
      paidUntil: trialEnd,
      status: 'TRIAL',
    });
  });

  it('never touches a suspended or cancelled account status', () => {
    const entries = [payment('a', '2026-12-31'), reversal('r', 'a', '2026-12-31')];
    expect(recomputeEntitlement('SUSPENDED', entries).status).toBe('SUSPENDED');
    expect(recomputeEntitlement('CANCELLED', entries).status).toBe('CANCELLED');
  });
});

describe('status changes an operator may make by hand', () => {
  const judge = (
    from: Parameters<typeof judgeStatusTransition>[0]['from'],
    to: Parameters<typeof judgeStatusTransition>[0]['to'],
    over: { hasPaidUntil?: boolean; paidSinceCancellation?: boolean; reason?: string | null } = {},
  ) =>
    judgeStatusTransition({
      from,
      to,
      hasPaidUntil: over.hasPaidUntil ?? true,
      paidSinceCancellation: over.paidSinceCancellation ?? false,
      reason: over.reason === undefined ? 'decisión del operador' : over.reason,
    });

  it('lets suspend, cancel and lift a suspension through', () => {
    expect(judge('ACTIVE', 'SUSPENDED')).toBe('ALLOWED');
    expect(judge('ACTIVE', 'CANCELLED')).toBe('ALLOWED');
    expect(judge('SUSPENDED', 'ACTIVE')).toBe('ALLOWED');
    expect(judge('PENDING', 'CANCELLED')).toBe('ALLOWED');
  });

  it('treats a repeat as no change, which needs no reason', () => {
    expect(judge('ACTIVE', 'ACTIVE', { reason: null })).toBe('UNCHANGED');
  });

  it('asks a reason of five characters for every real change, TRIAL to ACTIVE included', () => {
    for (const reason of [null, '', '   ', 'mora']) {
      expect(judge('ACTIVE', 'SUSPENDED', { reason })).toBe('REASON_REQUIRED');
      expect(judge('TRIAL', 'ACTIVE', { reason })).toBe('REASON_REQUIRED');
      expect(judge('CANCELLED', 'ACTIVE', { reason, paidSinceCancellation: true })).toBe(
        'REASON_REQUIRED',
      );
    }
    expect(judge('TRIAL', 'ACTIVE', { reason: 'cortesía' })).toBe('ALLOWED');
    // A move that is not allowed is refused as such, whether or not a reason came.
    expect(judge('ACTIVE', 'TRIAL', { reason: null })).toBe('NOT_ALLOWED');
  });

  it('never goes back to TRIAL or PENDING', () => {
    expect(judge('ACTIVE', 'TRIAL')).toBe('NOT_ALLOWED');
    expect(judge('SUSPENDED', 'PENDING')).toBe('NOT_ALLOWED');
    expect(judge('CANCELLED', 'SUSPENDED')).toBe('NOT_ALLOWED');
  });

  it('will not activate an account with no paid time', () => {
    expect(judge('PENDING', 'ACTIVE', { hasPaidUntil: false })).toBe('PAYMENT_REQUIRED');
    expect(judge('PENDING', 'ACTIVE')).toBe('ALLOWED');
  });

  it('brings a cancelled account back only after a payment since the cancellation', () => {
    expect(judge('CANCELLED', 'ACTIVE')).toBe('PAYMENT_REQUIRED');
    expect(judge('CANCELLED', 'ACTIVE', { paidSinceCancellation: true })).toBe('ALLOWED');
  });
});
