/** The shortest normalised reference accepted: a Yape operation number is far longer. */
export const MIN_REFERENCE_KEY_LENGTH = 6;
/** Fewer different characters than this (000000, 111111, aaaaaa) is not a real number. */
export const MIN_DISTINCT_REFERENCE_CHARACTERS = 3;

/**
 * A payment reference as it is compared, so two spellings of the same transfer
 * collide: Unicode NFKC (full-width digits become ASCII), lowercase, and then
 * only ASCII letters and digits are kept. Spaces, hyphens, zero-width characters
 * and any other punctuation do not make a reference different: «AB-12 34»,
 * «ab1234» and «abU+200B1234» are one key.
 *
 * This function alone does NOT defend against look-alike letters: a Cyrillic «а»
 * is dropped here, so «аb1234» would compare as «b1234», a different key from
 * «ab1234». That is why `referenceProblem` rejects any letter, digit or mark
 * outside ASCII (after NFKC) before a reference reaches the ledger or a claim:
 * nothing is ever dropped silently, so two keys that look alike cannot differ.
 */
export function referenceKey(reference: string): string {
  return reference
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '');
}

/**
 * What a reference may hold once it is NFKC and lowercase: ASCII letters and
 * digits, plus an explicit list of separators that `referenceKey` ignores: space,
 * hyphen, dot, slash, underscore and number sign (the ones a customer copies a
 * number with, and the claim form has always offered) and the zero-width
 * characters U+200B to U+200D and U+FEFF that a paste carries. Every other code
 * point (a Cyrillic or accented letter, a symbol, a control, a tab) is refused:
 * `referenceKey` would drop it, and two references that look alike could then
 * differ, or two different ones collapse to the same short key.
 */
const ALLOWED_REFERENCE = /^[a-z0-9 ._/#\-\u200b-\u200d\ufeff]*$/u;

/** Stable code of each way a reference is refused, for the operator's and the site's logs. */
export type ReferenceProblemCode =
  | 'REFERENCE_INVALID'
  | 'PAYMENT_REFERENCE_TOO_SHORT'
  | 'PAYMENT_REFERENCE_LOW_ENTROPY'
  | 'PAYMENT_REFERENCE_NO_DIGIT';

export interface ReferenceProblem {
  readonly code: ReferenceProblemCode;
  readonly message: string;
}

/**
 * Why a reference cannot identify a payment, or null when it can. The rules are
 * the ones a claim's operation number follows too (`operationNumberError`), so
 * a number that can be filed can also be recorded, and both give the same key:
 *
 * 1. After NFKC and lowercase, only ASCII letters and digits and the explicit
 *    separators of `ALLOWED_REFERENCE`. Anything else (a Cyrillic or accented
 *    letter, a symbol, a control) would be dropped from the key and a repeated
 *    operation number could pass for new, so it is refused with 400
 *    REFERENCE_INVALID instead of being dropped.
 * 2. At least `MIN_REFERENCE_KEY_LENGTH` letters or digits.
 * 3. At least `MIN_DISTINCT_REFERENCE_CHARACTERS` different ones (not 000000).
 * 4. At least one digit: a Yape operation number is numeric, and a word such as
 *    «efectivo» is not a receipt (it would also become the one key every cash
 *    payment collides on).
 *
 * `subject` is only the noun of the messages: a claim says «operation number».
 */
export function referenceProblem(
  reference: string,
  subject = 'reference',
): ReferenceProblem | null {
  const normalised = reference.normalize('NFKC').toLowerCase();
  if (!ALLOWED_REFERENCE.test(normalised)) {
    return {
      code: 'REFERENCE_INVALID',
      message: `The ${subject} may only hold the letters a-z, the digits 0-9 and the separators space - . / _ #: no accented, Cyrillic, symbol or control characters`,
    };
  }
  const key = referenceKey(reference);
  if (key.length < MIN_REFERENCE_KEY_LENGTH) {
    return {
      code: 'PAYMENT_REFERENCE_TOO_SHORT',
      message: `The ${subject} needs at least ${MIN_REFERENCE_KEY_LENGTH} letters or digits`,
    };
  }
  if (new Set(key).size < MIN_DISTINCT_REFERENCE_CHARACTERS) {
    return {
      code: 'PAYMENT_REFERENCE_LOW_ENTROPY',
      message: `The ${subject} uses too few different characters: it is not a Yape operation number`,
    };
  }
  if (!/[0-9]/u.test(key)) {
    return {
      code: 'PAYMENT_REFERENCE_NO_DIGIT',
      message: `The ${subject} needs at least one digit: a Yape operation number is numeric`,
    };
  }
  return null;
}

/**
 * The text of a Zod issue for a bad reference: the stable code first, then the
 * reason, so the 400 of the HTTP route (which forwards only `message`) carries
 * the same code the repository puts in `details.reason`. Null when acceptable.
 */
export function referenceIssueMessage(reference: string): string | null {
  const problem = referenceProblem(reference);
  return problem === null ? null : `${problem.code}: ${problem.message}`;
}

/** The message of `referenceProblem`, or null when the reference is acceptable. */
export function referenceError(reference: string): string | null {
  return referenceProblem(reference)?.message ?? null;
}
