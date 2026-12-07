import { z } from 'zod';
import { referenceIssueMessage } from './subscription-reference';
import { PASSWORD_MINIMUM_LENGTH } from './subscription-secrets';

export const PLAN_CODES = ['analista', 'profesional', 'institucional'] as const;
export const BILLING_PERIODS = ['MONTHLY', 'ANNUAL'] as const;
export const ACCOUNT_STATUSES = ['PENDING', 'TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED'] as const;
export const USAGE_KINDS = ['API', 'DOWNLOAD', 'CHAT', 'MAP'] as const;
export const TOKEN_PURPOSES = ['ACTIVATE', 'RESET'] as const;
export const NOTICE_KINDS = ['USAGE_80', 'EXPIRY_5D', 'GRACE'] as const;
/** The only way a plan is paid for: the Yape QR. */
export const PAYMENT_METHODS = ['YAPE'] as const;

export type PlanCode = (typeof PLAN_CODES)[number];
export type BillingPeriod = (typeof BILLING_PERIODS)[number];
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export type UsageKind = (typeof USAGE_KINDS)[number];
export type TokenPurpose = (typeof TOKEN_PURPOSES)[number];
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** E-mail compared and stored lowercased, so one person cannot hold two accounts. */
const email = z
  .string()
  .trim()
  .max(200)
  .pipe(z.email())
  .transform((value) => value.toLowerCase());

/** The bound on length keeps scrypt's input small; no other rule is imposed. */
const newPassword = z.string().min(PASSWORD_MINIMUM_LENGTH).max(200);
/** A password being checked is never measured against the policy: it either matches or not. */
const givenPassword = z.string().min(1).max(200);

/** An optional free-text field: blank is folded into null after trimming. */
function optionalText(maximum: number) {
  return z
    .string()
    .trim()
    .max(maximum)
    .nullish()
    .transform((value) => (value ? value : null));
}

/** Absent leaves the stored value, null or blank clears it, text replaces it. */
function patchText(maximum: number) {
  return z
    .string()
    .trim()
    .max(maximum)
    .nullable()
    .transform((value) => (value ? value : null))
    .optional();
}

export const accountParamsSchema = z.object({ subscriberAccountId: z.uuid() }).strict();
export const paymentParamsSchema = z
  .object({ subscriberAccountId: z.uuid(), subscriberPaymentId: z.uuid() })
  .strict();
export const apiKeyParamsSchema = z
  .object({ subscriberAccountId: z.uuid(), apiKeyId: z.uuid() })
  .strict();

export const sessionSchema = z.object({ email, password: givenPassword }).strict();

export const apiKeyCreationSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    /**
     * Accepted for compatibility with the site and IGNORED: the core derives the
     * limit from the account's plan (`subscription-plan-limits.ts`).
     */
    maxActiveKeys: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const passwordChangeSchema = z
  .object({ currentPassword: givenPassword, newPassword })
  .strict();

export const activationSchema = z
  .object({
    token: z.string().min(16).max(200),
    password: newPassword,
    termsVersion: z.string().trim().min(1).max(40),
    /**
     * Which kind of token the caller believes it holds. When present, a token of
     * the other purpose is refused; when absent either is accepted, as before.
     */
    purpose: z.enum(TOKEN_PURPOSES).optional(),
  })
  .strict();

export const usageIncrementSchema = z
  .object({
    subscriberAccountId: z.uuid(),
    usageKind: z.enum(USAGE_KINDS),
    amount: z.number().int().min(1).max(100000),
  })
  .strict();

export const apiKeyVerificationSchema = z
  .object({
    keyHash: z.string().regex(/^[0-9a-f]{64}$/u),
    usageKind: z.literal('API').default('API'),
    amount: z.literal(1).default(1),
  })
  .strict();

const pageSize = z.coerce.number().int().min(1).max(100).default(25);

export const accountListQuerySchema = z
  .object({
    status: z.enum(ACCOUNT_STATUSES).optional(),
    pageSize,
    cursor: z.string().min(1).max(512).optional(),
  })
  .strict();

export const accountCreationSchema = z
  .object({
    email,
    fullName: z.string().trim().min(2).max(120),
    organization: optionalText(160),
    planCode: z.enum(PLAN_CODES),
    billingPeriod: z.enum(BILLING_PERIODS),
    trialDays: z.number().int().min(0).max(30).default(0),
    serviceInquiryId: z
      .uuid()
      .nullish()
      .transform((value) => value ?? null),
  })
  .strict();

export const accountUpdateSchema = z
  .object({
    planCode: z.enum(PLAN_CODES).optional(),
    billingPeriod: z.enum(BILLING_PERIODS).optional(),
    status: z.enum(ACCOUNT_STATUSES).optional(),
    legalName: patchText(200),
    taxId: patchText(40),
    organization: patchText(160),
    /** Clears the owner's sign-in lock and failure count; only `true` is meaningful. */
    unlock: z.literal(true).optional(),
    /** Why the plan or state changes (5 characters at least for a state); kept in the history. */
    reason: z.string().trim().min(5).max(300).optional(),
  })
  .strict();

/** What a customer may change about its own account: invoicing data only. */
export const profileUpdateSchema = z
  .object({
    organization: patchText(160),
    legalName: patchText(200),
    taxId: patchText(40),
  })
  .strict();

export const passwordResetSchema = z.object({ email }).strict();

const MONTH_KEY = /^\d{4}-(?:0[1-9]|1[0-2])$/u;
const DAY_KEY =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T[0-9:.]+(?:Z|[+-]\d{2}:\d{2}))?$/u;

/**
 * Claims a notice before the site sends it. The period key is the site's:
 * `YYYY-MM` for USAGE_80, and the `paidUntil` day (a date, or the full ISO
 * instant) for EXPIRY_5D and GRACE, so a renewed plan opens a new period.
 */
export const noticeClaimSchema = z
  .object({
    subscriberAccountId: z.uuid(),
    kind: z.enum(NOTICE_KINDS),
    periodKey: z.string().trim().min(1).max(40),
  })
  .strict()
  .refine((claim) => (claim.kind === 'USAGE_80' ? MONTH_KEY : DAY_KEY).test(claim.periodKey), {
    path: ['periodKey'],
    message: 'YYYY-MM for USAGE_80, the paidUntil day otherwise',
  });

export const memberParamsSchema = z
  .object({ subscriberAccountId: z.uuid(), memberId: z.uuid() })
  .strict();

export const memberCreationSchema = z
  .object({
    email,
    fullName: z.string().trim().min(2).max(120),
    /**
     * Accepted for compatibility with the site and IGNORED: the core derives the
     * seats from the account's plan (`subscription-plan-limits.ts`).
     */
    maxMembers: z.number().int().min(0).max(100).optional(),
  })
  .strict();

/**
 * A payment as the operator reports it. The core, not the operator, works out
 * the period it buys (`planCoverage`): `coversUntil` is an override, checked
 * against today and only accepted with a `reason`, and `confirmAmountMismatch`
 * must be sent for an amount that differs from the plan's list price.
 * `reference` — the Yape operation number — is required: ASCII letters and
 * digits only (a Cyrillic or accented look-alike is a 400, never dropped), at
 * least 6 of them, at least 3 different ones and at least one digit. It is
 * what makes recording the same payment twice a conflict instead of a second
 * row, so it must compare reliably (`referenceKey`). `method` is optional and can only be
 * `YAPE`, the one way a plan is paid.
 */
export const paymentSchema = z
  .object({
    amountBob: z
      .number()
      .positive()
      .max(9999999999.99)
      .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
        message: 'At most two decimals',
      }),
    reference: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .superRefine((value, context) => {
        const reason = referenceIssueMessage(value);
        if (reason !== null) context.addIssue({ code: 'custom', message: reason });
      }),
    method: z.enum(PAYMENT_METHODS).default('YAPE'),
    coversUntil: z.iso.date().optional(),
    confirmAmountMismatch: z.boolean().default(false),
    /** Why the covered day was overridden, or any note about the payment. */
    reason: z.string().trim().min(5).max(300).optional(),
  })
  .strict();

export const paymentVoidSchema = z.object({ reason: z.string().trim().min(5).max(300) }).strict();

export const tokenRequestSchema = z.object({ purpose: z.enum(TOKEN_PURPOSES) }).strict();

export type Session = z.infer<typeof sessionSchema>;
export type ApiKeyCreation = z.infer<typeof apiKeyCreationSchema>;
export type PasswordChange = z.infer<typeof passwordChangeSchema>;
export type Activation = z.infer<typeof activationSchema>;
export type UsageIncrement = z.infer<typeof usageIncrementSchema>;
export type ApiKeyVerification = z.infer<typeof apiKeyVerificationSchema>;
export type AccountListQuery = z.infer<typeof accountListQuerySchema>;
export type AccountCreation = z.infer<typeof accountCreationSchema>;
export type AccountUpdate = z.infer<typeof accountUpdateSchema>;
export type Payment = z.infer<typeof paymentSchema>;
export type PaymentVoid = z.infer<typeof paymentVoidSchema>;
export type TokenRequest = z.infer<typeof tokenRequestSchema>;
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
export type PasswordReset = z.infer<typeof passwordResetSchema>;
export type NoticeClaim = z.infer<typeof noticeClaimSchema>;
export type MemberCreation = z.infer<typeof memberCreationSchema>;
