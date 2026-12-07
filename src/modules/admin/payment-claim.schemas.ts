import { z } from 'zod';
import {
  CLAIM_STATUSES,
  MIN_REJECTION_REASON_LENGTH,
  claimHasBucket,
  claimIsAnchored,
  normalizeOrderCode,
  normalizeOrigin,
  operationNumberError,
  paidAtError,
} from './payment-claim-rules';
import { referenceIssueMessage } from './subscription-reference';
import { BILLING_PERIODS, PAYMENT_METHODS, PLAN_CODES } from './subscription.schemas';

/** The order code as stored: `DB-XXXX-XXXX`, whatever case, spaces or hyphens it arrived with. */
const orderCode = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((value) => normalizeOrderCode(value) !== null, {
    message: 'Not an order code (DB-XXXX-XXXX)',
  })
  .transform((value) => normalizeOrderCode(value) ?? value);

/** Kept as typed (trimmed); the repository derives its key. */
const operationNumber = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .superRefine((value, context) => {
    const reason = operationNumberError(value);
    if (reason !== null) context.addIssue({ code: 'custom', message: reason });
  });

const money = z
  .number()
  .positive()
  .max(9999999999.99)
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
    message: 'At most two decimals',
  });

/** An optional field the site may send as null or leave out. */
const nullishUuid = z
  .uuid()
  .nullish()
  .transform((value) => value ?? null);

/**
 * A customer's claim of having paid, as the site files it. The list price is not
 * in it: the core takes it from its own table. `amountBob` is optional and, if
 * the site sends it, must be that list price. `paidAt` is the approximate
 * moment the customer says they paid (ISO with offset), never older than 45
 * days nor in the future.
 */
export const claimCreationSchema = z
  .object({
    orderCode,
    planCode: z.enum(PLAN_CODES),
    billingPeriod: z.enum(BILLING_PERIODS),
    operationNumber,
    paidAt: z.iso
      .datetime({ offset: true })
      .nullish()
      .transform((value) => (value ? new Date(value) : null))
      .superRefine((value, context) => {
        const reason = value === null ? null : paidAtError(value, new Date());
        if (reason !== null) context.addIssue({ code: 'custom', message: reason });
      }),
    amountBob: money.nullish().transform((value) => value ?? null),
    subscriberAccountId: nullishUuid,
    serviceInquiryId: nullishUuid,
    /**
     * The canonical network prefix of the caller (IPv4 /24, IPv6 /64), computed by
     * the site's server from the client address it trusts. Required when there is
     * no account: it is what bounds those claims.
     */
    origin: z
      .string()
      .max(64)
      .nullish()
      .superRefine((value, context) => {
        const given = value !== undefined && value !== null && value.trim() !== '';
        if (given && normalizeOrigin(value) === null) {
          context.addIssue({
            code: 'custom',
            message: 'Not a canonical network prefix (IPv4 a.b.c.0/24 or IPv6 x:x:x:x::/64)',
          });
        }
      })
      .transform((value) => normalizeOrigin(value ?? null)),
  })
  .strict()
  .refine(claimIsAnchored, {
    path: ['subscriberAccountId'],
    message: 'A claim needs a subscriberAccountId or a serviceInquiryId the core holds',
  })
  .refine(claimHasBucket, {
    path: ['origin'],
    message: 'A claim without an account needs the origin (network prefix) the site computed',
  });

export const claimStatusQuerySchema = z
  .object({
    orderCode,
    subscriberAccountId: z.uuid().optional(),
    /** For a claim without an account: the inquiry the site verified belongs to the order code. */
    serviceInquiryId: z.uuid().optional(),
  })
  .strict();

export const claimListQuerySchema = z
  .object({
    status: z.enum(CLAIM_STATUSES).optional(),
    orderCode: orderCode.optional(),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(512).optional(),
    /** Also count the claims filed after this instant (`newSince`), for the site's summary e-mail. */
    since: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const claimParamsSchema = z.object({ claimId: z.uuid() }).strict();

/**
 * What the operator sends to verify a claim: the fields of a payment record
 * (`paymentSchema`), with `reference` defaulting to the claim's operation number
 * and `amountBob` to its list price. `subscriberAccountId` is only for a claim
 * that names no account yet: the operator opens the account and names it here.
 * `note` is kept on the claim.
 */
export const claimVerificationSchema = z
  .object({
    reference: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .superRefine((value, context) => {
        const reason = referenceIssueMessage(value);
        if (reason !== null) context.addIssue({ code: 'custom', message: reason });
      })
      .optional(),
    amountBob: money.optional(),
    method: z.enum(PAYMENT_METHODS).default('YAPE'),
    coversUntil: z.iso.date().optional(),
    confirmAmountMismatch: z.boolean().default(false),
    reason: z.string().trim().min(5).max(300).optional(),
    note: z.string().trim().min(1).max(300).optional(),
    subscriberAccountId: z.uuid().optional(),
  })
  .strict();

export const claimRejectionSchema = z
  .object({ reason: z.string().trim().min(MIN_REJECTION_REASON_LENGTH).max(300) })
  .strict();

export type ClaimCreation = z.infer<typeof claimCreationSchema>;
export type ClaimStatusQuery = z.infer<typeof claimStatusQuerySchema>;
export type ClaimListQuery = z.infer<typeof claimListQuerySchema>;
export type ClaimParams = z.infer<typeof claimParamsSchema>;
export type ClaimVerification = z.infer<typeof claimVerificationSchema>;
export type ClaimRejection = z.infer<typeof claimRejectionSchema>;
