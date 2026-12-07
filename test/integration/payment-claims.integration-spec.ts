import { QueryTypes, type Sequelize } from 'sequelize';
import { encodeCursor } from '../../src/modules/admin/admin-cursor';
import { describeIntegration } from './database.harness';
import {
  ORDER_FOUR,
  ORDER_ONE,
  ORIGIN_A,
  ORIGIN_B,
  ORDER_THREE,
  ORDER_TWO,
  claimInput,
  claimServices,
  claimState,
  countClaimsWhere,
  openInquiry,
  operationNumberNumber,
  orderCodeNumber,
  rejection,
  verification,
} from './payment-claims.harness';
import {
  FIRST,
  SECOND,
  connections,
  count,
  countClaims,
  emptyTheRegister,
  openAccount,
  payment,
  stateOf,
} from './subscriber-ledger.harness';

/**
 * The «ya pagué» claims (0111) against a real PostgreSQL: that filing one changes
 * no account, that one order has one open claim even when two filings race, that
 * verifying records the payment and marks the claim in one transaction (and a
 * payment the ledger refuses leaves the claim open), and what rejecting does.
 *
 * Needs `INTEGRATION_DATABASE_URL` on a disposable database migrated up to 0111
 * as the migrator; the services run as `backend_writer` when
 * `DATABASE_WRITER_URL` names the same database. The suite empties the
 * subscriber tables.
 */
describeIntegration('payment claims', () => {
  let migrator: Sequelize;
  let database: Sequelize;
  let services: ReturnType<typeof claimServices>;

  beforeAll(() => {
    const open = connections();
    migrator = open.migrator;
    database = open.writer;
    services = claimServices(database);
  });

  afterAll(async () => {
    await database.close();
    if (database !== migrator) await migrator.close();
  });

  beforeEach(async () => {
    await emptyTheRegister(migrator);
    await openAccount(migrator, FIRST, 'ana@example.org');
    await openAccount(migrator, SECOND, 'luis@example.org');
  });

  const file = (over: Record<string, unknown> = {}) => services.claims.create(claimInput(over));
  const rows = (table: string, id: string) => count(migrator, table, id);
  const idOf = (row: { subscriber_payment_claim_id: string }) => row.subscriber_payment_claim_id;

  describe('filing', () => {
    it('leaves a claim OPEN with the core’s list price and changes no account and no ledger', async () => {
      const row = await file({ subscriberAccountId: FIRST, amountBob: 150 });
      expect(row).toMatchObject({
        status: 'OPEN',
        order_code: ORDER_ONE,
        plan_code: 'analista',
        billing_period: 'MONTHLY',
        list_price_bob: '150.00',
        operation_number: '1234 5678',
        operation_key: '12345678',
        subscriber_account_id: FIRST,
        resolved_at: null,
        subscriber_payment_id: null,
      });
      const account = await stateOf(migrator, FIRST);
      expect(account.status).toBe('PENDING');
      expect(account.paid_until).toBeNull();
      expect(await rows('subscriber_payment', FIRST)).toBe(0);
      expect(await rows('subscriber_account_event', FIRST)).toBe(0);
      expect(await countClaims(migrator)).toBe(0);
    });

    it('stores the list price of the core even though the site stated another amount: it refuses the claim', async () => {
      await expect(file({ amountBob: 100 })).rejects.toMatchObject({
        statusCode: 422,
        details: { reason: 'CLAIM_AMOUNT_MISMATCH', listPriceBob: 150 },
      });
      expect(await countClaimsWhere(migrator)).toBe(0);
    });

    it('answers 404 for an account that does not exist', async () => {
      await expect(
        file({ subscriberAccountId: '71000000-0000-4000-8000-0000000000ff' }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it('answers 409 CLAIM_ALREADY_OPEN to a second claim for the same order, with another number too', async () => {
      const first = await file();
      await expect(file({ operationNumber: '8765 4321' })).rejects.toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_ALREADY_OPEN', claimId: idOf(first), sameOperationNumber: false },
      });
      await expect(file()).rejects.toMatchObject({
        details: { reason: 'CLAIM_ALREADY_OPEN', sameOperationNumber: true },
      });
      expect(await countClaimsWhere(migrator)).toBe(1);
    });

    it('lets exactly one of two simultaneous claims for one order through', async () => {
      const results = await Promise.allSettled([
        file({ operationNumber: '1234 5678' }),
        file({ operationNumber: '8765 4321' }),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const [lost] = results.filter((result) => result.status === 'rejected');
      expect(lost).toMatchObject({
        reason: { statusCode: 409, details: { reason: 'CLAIM_ALREADY_OPEN' } },
      });
      expect(await countClaimsWhere(migrator, "status = 'OPEN'")).toBe(1);
    });

    it('lets the order be claimed again after the claim was rejected', async () => {
      const first = await file();
      await services.resolution.reject(idOf(first), rejection(), 'operator');
      const again = await file({ operationNumber: '8765 4321' });
      expect(again.status).toBe('OPEN');
      expect(await countClaimsWhere(migrator)).toBe(2);
      const latest = await services.reads.latestForOrder(ORDER_ONE, { subscriberAccountId: FIRST });
      expect(idOf(latest!)).toBe(idOf(again));
    });

    it('files for an order whose account does not exist yet, anchored to its inquiry', async () => {
      const inquiry = await openInquiry(migrator, 'a');
      const row = await file({
        subscriberAccountId: null,
        serviceInquiryId: inquiry,
        origin: ORIGIN_A,
      });
      expect(row.service_inquiry_id).toBe(inquiry);
      expect(row.subscriber_account_id).toBeNull();
      expect(row.account_email).toBeNull();
    });
  });

  describe('an operation number already used', () => {
    it('is filed marked with the payment that stands, and the operator sees it', async () => {
      const paid = await services.ledger.recordPayment(
        SECOND,
        payment({ reference: 'QR-000009' }),
        'operator',
      );
      const paymentId = paid!.payment.subscriber_payment_id;
      const row = await file({
        orderCode: ORDER_TWO,
        operationNumber: 'qr 000009',
        subscriberAccountId: FIRST,
      });
      expect(row.duplicate_of_payment_id).toBe(paymentId);
      expect(row.held_by_payment_id).toBe(paymentId);
      expect(await countClaimsWhere(migrator)).toBe(1);
    });

    it('is filed marked with the other open claim, and both claims show it', async () => {
      const first = await file({ orderCode: ORDER_ONE });
      const second = await file({ orderCode: ORDER_TWO, operationNumber: '1234-5678' });
      expect(second.duplicate_of_claim_id).toBe(idOf(first));
      expect((await services.reads.findById(idOf(first)))?.same_operation_claims).toBe(1);
      expect((await services.reads.findById(idOf(second)))?.same_operation_claims).toBe(1);
    });

    it('does not count a rejected claim', async () => {
      const first = await file({ orderCode: ORDER_ONE });
      await services.resolution.reject(idOf(first), rejection(), 'operator');
      const second = await file({ orderCode: ORDER_TWO });
      expect(second.duplicate_of_claim_id).toBeNull();
    });
  });

  describe('the core’s limits', () => {
    it('answers 429 ORDER_DAILY_LIMIT to a sixth claim of one order in a day', async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const row = await file({ operationNumber: `98765${attempt}01` });
        await services.resolution.reject(idOf(row), rejection(), 'operator');
      }
      await expect(file()).rejects.toMatchObject({
        statusCode: 429,
        details: { reason: 'CLAIM_LIMIT_REACHED', limit: 'ORDER_DAILY_LIMIT' },
      });
    });

    it('answers 429 ACCOUNT_OPEN_LIMIT to a fourth open claim of one account', async () => {
      for (const orderCode of [ORDER_ONE, ORDER_TWO, ORDER_THREE]) {
        await file({ orderCode, subscriberAccountId: FIRST, operationNumber: `55${orderCode.slice(3, 7)}77` });
      }
      await expect(
        file({ orderCode: ORDER_FOUR, subscriberAccountId: FIRST, operationNumber: '66 12 34 56' }),
      ).rejects.toMatchObject({
        statusCode: 429,
        details: { reason: 'CLAIM_LIMIT_REACHED', limit: 'ACCOUNT_OPEN_LIMIT' },
      });
      // Another account is not affected.
      const other = await file({ orderCode: ORDER_FOUR, subscriberAccountId: SECOND, operationNumber: '66 12 34 56' });
      expect(other.status).toBe('OPEN');
    });
    it('refuses a claim anchored to an inquiry or an account the core does not hold, touching nothing', async () => {
      await expect(
        file({
          subscriberAccountId: null,
          serviceInquiryId: '71000000-0000-4000-8000-0000000000dd',
          origin: ORIGIN_A,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });
      expect(() => claimInput({ subscriberAccountId: null })).toThrow();
      expect(await countClaimsWhere(migrator)).toBe(0);
    });

    it('keeps the bucket of claims without an account apart: filling it never blocks a customer with one', async () => {
      // One inquiry may have 3 claims waiting without an account.
      const inquiry = await openInquiry(migrator, 'c');
      for (let index = 0; index < 3; index += 1) {
        await file({
          orderCode: orderCodeNumber(index),
          operationNumber: operationNumberNumber(index + 1),
          subscriberAccountId: null,
          serviceInquiryId: inquiry,
          origin: ORIGIN_A,
        });
      }
      await expect(
        file({
          orderCode: orderCodeNumber(3),
          operationNumber: operationNumberNumber(4),
          subscriberAccountId: null,
          serviceInquiryId: inquiry,
          origin: ORIGIN_A,
        }),
      ).rejects.toMatchObject({ statusCode: 429, details: { limit: 'INQUIRY_OPEN_LIMIT' } });
      // A customer with an account is unaffected.
      const mine = await file({
        orderCode: orderCodeNumber(4),
        operationNumber: operationNumberNumber(5),
      });
      expect(mine.status).toBe('OPEN');
    });

    it('bounds the claims without an account of one origin, and only that origin', async () => {
      for (let index = 0; index < 10; index += 1) {
        const inquiry = await openInquiry(migrator, `o${index}`);
        await file({
          orderCode: orderCodeNumber(index),
          operationNumber: operationNumberNumber(index + 1),
          subscriberAccountId: null,
          serviceInquiryId: inquiry,
          origin: ORIGIN_A,
        });
      }
      const extra = await openInquiry(migrator, 'o-extra');
      await expect(
        file({
          orderCode: orderCodeNumber(10),
          operationNumber: operationNumberNumber(11),
          subscriberAccountId: null,
          serviceInquiryId: extra,
          origin: ORIGIN_A,
        }),
      ).rejects.toMatchObject({ statusCode: 429, details: { limit: 'ORIGIN_OPEN_LIMIT' } });
      const other = await file({
        orderCode: orderCodeNumber(10),
        operationNumber: operationNumberNumber(11),
        subscriberAccountId: null,
        serviceInquiryId: extra,
        origin: ORIGIN_B,
      });
      expect(other.status).toBe('OPEN');
    });

    it('counts claims of one origin together, and a claim with no origin never counts in an origin’s bucket', async () => {
      // Claims of an account carry no origin (NULL); they must neither fill nor escape the bucket.
      await file({ orderCode: orderCodeNumber(20), operationNumber: operationNumberNumber(40) });
      await file({ orderCode: orderCodeNumber(21), operationNumber: operationNumberNumber(41) });
      const [nulls] = await migrator.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM operations.subscriber_payment_claim
          WHERE origin_key IS NOT DISTINCT FROM CAST(NULL AS text)`,
        { type: QueryTypes.SELECT },
      );
      expect(nulls?.total).toBe(2);
      for (let index = 0; index < 10; index += 1) {
        const inquiry = await openInquiry(migrator, `n${index}`);
        await file({
          orderCode: orderCodeNumber(index),
          operationNumber: operationNumberNumber(index + 1),
          subscriberAccountId: null,
          serviceInquiryId: inquiry,
          origin: ORIGIN_A,
        });
      }
      const extra = await openInquiry(migrator, 'n-extra');
      await expect(
        file({
          orderCode: orderCodeNumber(10),
          operationNumber: operationNumberNumber(11),
          subscriberAccountId: null,
          serviceInquiryId: extra,
          origin: ORIGIN_A,
        }),
      ).rejects.toMatchObject({ details: { limit: 'ORIGIN_OPEN_LIMIT' } });
      expect(await countClaimsWhere(migrator, `origin_key = '${ORIGIN_A}'`)).toBe(10);
    });

    it('refuses a claim without an account and without an origin, in the schema and in the table', async () => {
      const inquiry = await openInquiry(migrator, 'x');
      expect(() => claimInput({ subscriberAccountId: null, serviceInquiryId: inquiry })).toThrow();
      expect(() =>
        claimInput({ subscriberAccountId: null, serviceInquiryId: inquiry, origin: 'my-laptop' }),
      ).toThrow();
      await expect(
        migrator.query(
          `INSERT INTO operations.subscriber_payment_claim
             (order_code, service_inquiry_id, plan_code, billing_period, list_price_bob,
              operation_number, operation_key)
           VALUES (:orderCode, :inquiry, 'analista', 'MONTHLY', 150, '1234 5678', '12345678')`,
          { replacements: { orderCode: ORDER_ONE, inquiry } },
        ),
      ).rejects.toThrow(/ck_subscriber_payment_claim_bucket/u);
    });

    it('lets exactly the limit through when 20 claims of one account arrive at once, with no deadlock', async () => {
      const burst = Array.from({ length: 20 }, (_, index) =>
        file({
          orderCode: orderCodeNumber(index),
          operationNumber: operationNumberNumber(index + 1),
        }),
      );
      const results = await Promise.allSettled(burst);
      const opened = results.filter((result) => result.status === 'fulfilled');
      expect(opened).toHaveLength(3);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({
            statusCode: 429,
            details: { reason: 'CLAIM_LIMIT_REACHED', limit: 'ACCOUNT_OPEN_LIMIT' },
          });
        }
      }
      expect(await countClaimsWhere(migrator, "status = 'OPEN'")).toBe(3);
    });

    it('lets exactly the limit through when 20 claims without an account of one origin arrive at once', async () => {
      const inquiries = await Promise.all(
        Array.from({ length: 20 }, (_, index) => openInquiry(migrator, `burst${index}`)),
      );
      const results = await Promise.allSettled(
        inquiries.map((inquiry, index) =>
          file({
            orderCode: orderCodeNumber(index),
            operationNumber: operationNumberNumber(index + 1),
            subscriberAccountId: null,
            serviceInquiryId: inquiry,
            origin: ORIGIN_A,
          }),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(10);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({
            statusCode: 429,
            details: { limit: 'ORIGIN_OPEN_LIMIT' },
          });
        }
      }
      expect(await countClaimsWhere(migrator, "status = 'OPEN'")).toBe(10);
    });
  });

  describe('verifying', () => {
    it('records the payment and marks the claim VERIFIED together, and the account is then ACTIVE', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      const result = await services.resolution.verify(idOf(claim), verification(), 'operator');

      expect(result.claim.status).toBe('VERIFIED');
      expect(result.claim.subscriber_payment_id).toBe(result.recorded.payment.subscriber_payment_id);
      expect(result.recorded.payment).toMatchObject({
        kind: 'PAYMENT',
        reference: '1234 5678',
        amount_bob: '150.00',
        recorded_by: 'operator',
        plan_code: 'analista',
        payment_method: 'YAPE',
      });
      const stored = await claimState(migrator, idOf(claim));
      expect(stored).toMatchObject({
        status: 'VERIFIED',
        subscriber_payment_id: result.recorded.payment.subscriber_payment_id,
        subscriber_account_id: FIRST,
        resolved_by: 'operator',
      });
      const account = await stateOf(migrator, FIRST);
      expect(account.status).toBe('ACTIVE');
      expect(account.paid_until!.getTime()).toBeGreaterThan(Date.now());
      expect(await rows('subscriber_payment', FIRST)).toBe(1);
      const [held] = await migrator.query<{ reference_key: string }>(
        'SELECT reference_key FROM operations.subscriber_reference_claim',
        { type: QueryTypes.SELECT },
      );
      expect(held?.reference_key).toBe('12345678');
    });

    it('leaves in the account’s history the claim the payment came from', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      await services.resolution.verify(idOf(claim), verification(), 'operator');
      const [event] = await migrator.query<{ kind: string; reason: string }>(
        `SELECT kind, reason FROM operations.subscriber_account_event
          WHERE subscriber_account_id = :id AND kind = 'PAYMENT_RECORDED'`,
        { type: QueryTypes.SELECT, replacements: { id: FIRST } },
      );
      expect(event?.reason).toContain(idOf(claim));
    });

    it('is refused as a whole when the ledger refuses the payment: the claim stays OPEN and nothing is recorded', async () => {
      await services.ledger.recordPayment(SECOND, payment({ reference: 'QR-000009' }), 'operator');
      const claim = await file({
        orderCode: ORDER_TWO,
        operationNumber: 'QR-000009',
        subscriberAccountId: FIRST,
      });
      await expect(
        services.resolution.verify(idOf(claim), verification(), 'operator'),
      ).rejects.toMatchObject({
        statusCode: 409,
        details: { reason: 'PAYMENT_REFERENCE_DUPLICATE' },
      });
      expect(await claimState(migrator, idOf(claim))).toMatchObject({
        status: 'OPEN',
        subscriber_payment_id: null,
        resolved_by: null,
      });
      expect(await rows('subscriber_payment', FIRST)).toBe(0);
      expect(await rows('subscriber_account_event', FIRST)).toBe(0);
      expect((await stateOf(migrator, FIRST)).status).toBe('PENDING');
      expect(await countClaims(migrator)).toBe(1);
    });

    it('propagates the amount rule: another amount is a 422 and the claim stays OPEN, unless it is confirmed', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      await expect(
        services.resolution.verify(idOf(claim), verification({ amountBob: 100 }), 'operator'),
      ).rejects.toMatchObject({
        statusCode: 422,
        details: { reason: 'PAYMENT_AMOUNT_MISMATCH', listPriceBob: 150 },
      });
      expect((await claimState(migrator, idOf(claim))).status).toBe('OPEN');
      expect(await rows('subscriber_payment', FIRST)).toBe(0);

      const confirmed = await services.resolution.verify(
        idOf(claim),
        verification({ amountBob: 100, confirmAmountMismatch: true }),
        'operator',
      );
      expect(confirmed.recorded.payment).toMatchObject({
        amount_bob: '100.00',
        amount_mismatch_confirmed: true,
      });
      expect(confirmed.claim.status).toBe('VERIFIED');
    });

    it('takes the reference the operator saw in the Yape app over the one the customer typed', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      const result = await services.resolution.verify(
        idOf(claim),
        verification({ reference: 'YP-87654321' }),
        'operator',
      );
      expect(result.recorded.payment.reference).toBe('YP-87654321');
    });

    it('answers 409 CLAIM_NOT_OPEN to a second verification, and to a rejection after it', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      await services.resolution.verify(idOf(claim), verification(), 'operator');
      await expect(
        services.resolution.verify(idOf(claim), verification({ reference: 'OTHER-1234' }), 'operator'),
      ).rejects.toMatchObject({ statusCode: 409, details: { reason: 'CLAIM_NOT_OPEN', status: 'VERIFIED' } });
      await expect(
        services.resolution.reject(idOf(claim), rejection(), 'operator'),
      ).rejects.toMatchObject({ details: { reason: 'CLAIM_NOT_OPEN' } });
      expect(await rows('subscriber_payment', FIRST)).toBe(1);
    });

    it('records one payment when two operators verify the same claim at once', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      const results = await Promise.allSettled([
        services.resolution.verify(idOf(claim), verification(), 'operator-a'),
        services.resolution.verify(idOf(claim), verification(), 'operator-b'),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const [lost] = results.filter((result) => result.status === 'rejected');
      expect(lost).toMatchObject({
        reason: { statusCode: 409, details: { reason: 'CLAIM_NOT_OPEN' } },
      });
      expect(await rows('subscriber_payment', FIRST)).toBe(1);
    });

    it('is refused when the account has another plan than the claim, and nothing changes', async () => {
      await migrator.query(
        `UPDATE operations.subscriber_account SET plan_code = 'profesional' WHERE subscriber_account_id = :id`,
        { replacements: { id: SECOND } },
      );
      const claim = await file({ subscriberAccountId: SECOND });
      await expect(
        services.resolution.verify(idOf(claim), verification(), 'operator'),
      ).rejects.toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_PLAN_MISMATCH', claimPlanCode: 'analista', accountPlanCode: 'profesional' },
      });
      expect((await claimState(migrator, idOf(claim))).status).toBe('OPEN');
      expect(await rows('subscriber_payment', SECOND)).toBe(0);
    });

    it('needs an account: a claim without one is a clear 422 until the operator names it', async () => {
      const inquiry = await openInquiry(migrator, 'b');
      const claim = await file({
        subscriberAccountId: null,
        serviceInquiryId: inquiry,
        origin: ORIGIN_A,
      });
      await expect(
        services.resolution.verify(idOf(claim), verification(), 'operator'),
      ).rejects.toMatchObject({
        statusCode: 422,
        details: { reason: 'CLAIM_ACCOUNT_REQUIRED', orderCode: ORDER_ONE },
      });
      expect((await claimState(migrator, idOf(claim))).status).toBe('OPEN');

      await expect(
        services.resolution.verify(
          idOf(claim),
          verification({ subscriberAccountId: '71000000-0000-4000-8000-0000000000ff' }),
          'operator',
        ),
      ).rejects.toMatchObject({ statusCode: 404 });

      const result = await services.resolution.verify(
        idOf(claim),
        verification({ subscriberAccountId: FIRST }),
        'operator',
      );
      expect(result.claim.subscriber_account_id).toBe(FIRST);
      expect(await claimState(migrator, idOf(claim))).toMatchObject({
        status: 'VERIFIED',
        subscriber_account_id: FIRST,
      });
      expect((await stateOf(migrator, FIRST)).status).toBe('ACTIVE');
    });

    it('does not reactivate a cancelled account and says so, as the ledger does', async () => {
      await migrator.query(
        `UPDATE operations.subscriber_account SET status = 'CANCELLED' WHERE subscriber_account_id = :id`,
        { replacements: { id: FIRST } },
      );
      const claim = await file({ subscriberAccountId: FIRST });
      const result = await services.resolution.verify(idOf(claim), verification(), 'operator');
      expect(result.recorded.accountNotReactivated).toBe(true);
      expect((await stateOf(migrator, FIRST)).status).toBe('CANCELLED');
    });

    it('is not undone when its payment is voided later: the claim stays VERIFIED as history', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      const result = await services.resolution.verify(idOf(claim), verification(), 'operator');
      await services.ledger.voidPayment(
        FIRST,
        result.recorded.payment.subscriber_payment_id,
        'monto mal tecleado',
        'operator',
      );
      expect((await claimState(migrator, idOf(claim))).status).toBe('VERIFIED');
    });
  });

  describe('rejecting', () => {
    it('marks the claim REJECTED with the reason and records nothing in the ledger', async () => {
      const claim = await file({ subscriberAccountId: FIRST });
      const rejected = await services.resolution.reject(idOf(claim), rejection('no llegó el pago'), 'operator');
      expect(rejected).toMatchObject({
        status: 'REJECTED',
        rejection_reason: 'no llegó el pago',
        resolved_by: 'operator',
        subscriber_payment_id: null,
      });
      expect(rejected.resolved_at).toBeInstanceOf(Date);
      expect(await rows('subscriber_payment', FIRST)).toBe(0);
      expect((await stateOf(migrator, FIRST)).status).toBe('PENDING');
    });

    it('answers 404 for a claim that does not exist and 409 for one already rejected', async () => {
      await expect(
        services.resolution.reject('71000000-0000-4000-8000-0000000000ee', rejection(), 'operator'),
      ).rejects.toMatchObject({ statusCode: 404 });
      const claim = await file();
      await services.resolution.reject(idOf(claim), rejection(), 'operator');
      await expect(
        services.resolution.reject(idOf(claim), rejection(), 'operator'),
      ).rejects.toMatchObject({ statusCode: 409, details: { reason: 'CLAIM_NOT_OPEN', status: 'REJECTED' } });
    });
  });

  describe('reading', () => {
    it('answers the site only the claim that is its own: the same null for «not yours» and «none»', async () => {
      const as = (subscriberAccountId?: string, serviceInquiryId?: string) => ({
        subscriberAccountId,
        serviceInquiryId,
      });
      expect(await services.reads.latestForOrder(ORDER_ONE, as(FIRST))).toBeNull();
      const claim = await file({ subscriberAccountId: FIRST });
      // Anonymous, or another account: null, as if there were no claim.
      expect(await services.reads.latestForOrder(ORDER_ONE)).toBeNull();
      expect(await services.reads.latestForOrder(ORDER_ONE, as(SECOND))).toBeNull();
      expect(await services.reads.latestForOrder(ORDER_TWO, as(FIRST))).toBeNull();
      // An inquiry proves nothing about a claim that has an account.
      const inquiry = await openInquiry(migrator, 'q');
      expect(await services.reads.latestForOrder(ORDER_ONE, as(undefined, inquiry))).toBeNull();
      // The owner sees it.
      const mine = await services.reads.latestForOrder(ORDER_ONE, as(FIRST));
      expect(idOf(mine!)).toBe(idOf(claim));
      expect(mine?.status).toBe('OPEN');
    });

    it('shows a claim without an account only to the inquiry it is anchored to, never to the order code alone', async () => {
      const inquiry = await openInquiry(migrator, 'r');
      const other = await openInquiry(migrator, 'r2');
      const loose = await file({
        orderCode: ORDER_TWO,
        subscriberAccountId: null,
        serviceInquiryId: inquiry,
        origin: ORIGIN_A,
      });
      await file({ orderCode: ORDER_ONE, subscriberAccountId: FIRST });
      // The order code alone, or with another inquiry or an account: null.
      expect(await services.reads.latestForOrder(ORDER_TWO)).toBeNull();
      expect(await services.reads.latestForOrder(ORDER_TWO, { serviceInquiryId: other })).toBeNull();
      expect(await services.reads.latestForOrder(ORDER_TWO, { subscriberAccountId: FIRST })).toBeNull();
      // The right inquiry sees it, and only the claims of that order.
      const seen = await services.reads.latestForOrder(ORDER_TWO, { serviceInquiryId: inquiry });
      expect(idOf(seen!)).toBe(idOf(loose));
      expect(await services.reads.latestForOrder(ORDER_ONE, { serviceInquiryId: inquiry })).toBeNull();
    });

    it('follows the ownership model for a claim without an account: anonymous, other account, owner, shared inquiry', async () => {
      // payment-claim-ownership.ts: an account inherits the OPEN claim of its inquiry only if it is
      // the only account of that inquiry and its e-mail is the inquiry's. Reads and the 409 alike.
      const inquiry = await openInquiry(migrator, 'u');
      const setInquiryEmail = (email: string) =>
        migrator.query(
          'UPDATE operations.service_inquiry SET email = :email WHERE service_inquiry_id = :inquiry',
          { replacements: { email, inquiry } },
        );
      const link = (account: string, to: string | null) =>
        migrator.query(
          'UPDATE operations.subscriber_account SET service_inquiry_id = :to WHERE subscriber_account_id = :account',
          { replacements: { account, to } },
        );
      const seenBy = (owner: { subscriberAccountId?: string; serviceInquiryId?: string }) =>
        services.reads.latestForOrder(ORDER_TWO, owner);
      const loose = await file({
        orderCode: ORDER_TWO,
        subscriberAccountId: null,
        serviceInquiryId: inquiry,
        origin: ORIGIN_A,
      });
      const bare = (over: Record<string, unknown>) =>
        file({ orderCode: ORDER_TWO, operationNumber: '8765 4321', ...over }).catch(
          (error: { statusCode: number; details: object }) => error,
        );

      // The account exists but was not opened from this inquiry: nothing, read or conflict.
      expect(await seenBy({ subscriberAccountId: FIRST })).toBeNull();
      // Anonymous: nothing. The inquiry itself: the claim.
      expect(await seenBy({})).toBeNull();
      expect(idOf((await seenBy({ serviceInquiryId: inquiry }))!)).toBe(idOf(loose));

      // OWNER: opened from the inquiry, same e-mail, the only account of it.
      await link(FIRST, inquiry);
      await setInquiryEmail('ANA@example.org');
      expect(idOf((await seenBy({ subscriberAccountId: FIRST }))!)).toBe(idOf(loose));
      expect(await claimState(migrator, idOf(loose))).toMatchObject({ subscriber_account_id: null });
      expect(await seenBy({ subscriberAccountId: SECOND })).toBeNull();
      // Conflict: details only if the filing carries the inquiry of the claim as well.
      expect(await bare({ subscriberAccountId: FIRST, serviceInquiryId: inquiry })).toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_ALREADY_OPEN', claimId: idOf(loose) },
      });
      for (const stranger of [
        { subscriberAccountId: FIRST },
        { subscriberAccountId: SECOND, serviceInquiryId: inquiry },
        { subscriberAccountId: SECOND },
      ]) {
        const answer = (await bare(stranger)) as { statusCode: number; details: object };
        expect(answer.statusCode).toBe(409);
        expect(answer.details).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
      }

      // The inquiry's e-mail is another one: the account does not inherit.
      await setInquiryEmail('otra@example.org');
      expect(await seenBy({ subscriberAccountId: FIRST })).toBeNull();
      expect(
        ((await bare({ subscriberAccountId: FIRST, serviceInquiryId: inquiry })) as { details: object })
          .details,
      ).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
      await setInquiryEmail('ana@example.org');
      expect(await seenBy({ subscriberAccountId: FIRST })).not.toBeNull();

      // SHARED inquiry: with a second account on it, neither inherits (fail closed).
      await link(SECOND, inquiry);
      expect(await seenBy({ subscriberAccountId: FIRST })).toBeNull();
      expect(await seenBy({ subscriberAccountId: SECOND })).toBeNull();
      expect(
        ((await bare({ subscriberAccountId: FIRST, serviceInquiryId: inquiry })) as { details: object })
          .details,
      ).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
      await link(SECOND, null);

      // Rejecting does not name an account. The ACCOUNT door only serves an OPEN claim, so the
      // inheriting account stops seeing it; the ORDER door (the inquiry) has no status filter and
      // still does.
      await services.resolution.reject(idOf(loose), rejection(), 'operator');
      expect(await seenBy({ subscriberAccountId: FIRST })).toBeNull();
      expect(idOf((await seenBy({ serviceInquiryId: inquiry }))!)).toBe(idOf(loose));
    });

    it('does not tell a stranger anything about an open claim when it tries to file over it', async () => {
      const mine = await file({ subscriberAccountId: FIRST });
      const inquiry = await openInquiry(migrator, 's');
      const attempt = file({
        subscriberAccountId: null,
        serviceInquiryId: inquiry,
        origin: ORIGIN_B,
        operationNumber: '8765 4321',
      });
      await expect(attempt).rejects.toMatchObject({
        statusCode: 409,
        details: { reason: 'CLAIM_ALREADY_OPEN' },
      });
      await attempt.catch((error: { details: Record<string, unknown> }) => {
        expect(error.details).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
      });
      // The same inquiry on a claim without an account is the owner; another one is a stranger.
      const owner = await openInquiry(migrator, 't');
      const stranger = await openInquiry(migrator, 't2');
      await file({
        orderCode: ORDER_TWO,
        subscriberAccountId: null,
        serviceInquiryId: owner,
        origin: ORIGIN_A,
      });
      const asOwner = file({
        orderCode: ORDER_TWO,
        subscriberAccountId: null,
        serviceInquiryId: owner,
        origin: ORIGIN_A,
        operationNumber: '8765 4321',
      });
      await expect(asOwner).rejects.toMatchObject({
        details: { reason: 'CLAIM_ALREADY_OPEN', sameOperationNumber: false },
      });
      const asStranger = file({
        orderCode: ORDER_TWO,
        subscriberAccountId: null,
        serviceInquiryId: stranger,
        origin: ORIGIN_B,
        operationNumber: '1234 5678',
      });
      await asStranger.catch((error: { details: Record<string, unknown> }) => {
        expect(error.details).toEqual({ reason: 'CLAIM_ALREADY_OPEN' });
      });
      // The owner does get the details.
      await expect(file({ operationNumber: '8765 4321' })).rejects.toMatchObject({
        details: { claimId: idOf(mine), sameOperationNumber: false },
      });
    });

    it('lists the OPEN queue oldest first with the counts, and pages by cursor', async () => {
      const first = await file({ orderCode: ORDER_ONE, operationNumber: '1111 2223' });
      const second = await file({ orderCode: ORDER_TWO, operationNumber: '2222 3334' });
      const third = await file({ orderCode: ORDER_THREE, operationNumber: '3333 4445' });
      await services.resolution.reject(idOf(third), rejection(), 'operator');
      await file({ orderCode: ORDER_FOUR, operationNumber: '4444 5556' });

      const page = await services.reads.list({ status: 'OPEN', pageSize: 2 });
      expect(page.total).toBe(3);
      expect(page.counts).toEqual({ OPEN: 3, VERIFIED: 0, REJECTED: 1 });
      // One row more than the page, which is how the controller knows there is a next page.
      expect(page.rows.map(idOf).slice(0, 2)).toEqual([idOf(first), idOf(second)]);
      expect(page.rows).toHaveLength(3);

      const next = await services.reads.list({
        status: 'OPEN',
        pageSize: 2,
        cursor: encodeCursor({ occurredAt: page.rows[1]!.claimed_at_key, identifier: idOf(second) }),
      });
      expect(next.rows).toHaveLength(1);
      expect(next.rows[0]?.order_code).toBe(ORDER_FOUR);

      const resolved = await services.reads.list({ status: 'REJECTED', pageSize: 10 });
      expect(resolved.rows.map(idOf)).toEqual([idOf(third)]);
    });

    it('lists every state of one order when asked by order code alone', async () => {
      const first = await file();
      await services.resolution.reject(idOf(first), rejection(), 'operator');
      await file({ operationNumber: '8765 4321' });
      const all = await services.reads.list({ orderCode: ORDER_ONE, pageSize: 10 });
      expect(all.total).toBe(2);
      expect(all.rows.map((row) => row.status).sort()).toEqual(['OPEN', 'REJECTED']);
    });
  });
});
