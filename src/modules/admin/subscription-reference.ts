/** The shortest normalised reference accepted: a Yape operation number is far longer. */
export const MIN_REFERENCE_KEY_LENGTH = 6;

/**
 * A payment reference as it is compared, so two spellings of the same transfer
 * collide: Unicode NFKC (full-width digits become ASCII), lowercase, and then
 * only ASCII letters and digits are kept. Spaces, hyphens, zero-width characters
 * and any other punctuation do not make a reference different: «AB-12 34»,
 * «ab1234» and «ab\u200b1234» are one key. Letters outside ASCII are dropped
 * rather than kept, so a look-alike character cannot make a repeated operation
 * number look new.
 */
export function referenceKey(reference: string): string {
  return reference
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '');
}

/** Why a reference is too weak to identify a payment, or null when it is acceptable. */
export function referenceError(reference: string): string | null {
  return referenceKey(reference).length >= MIN_REFERENCE_KEY_LENGTH
    ? null
    : `The reference needs at least ${MIN_REFERENCE_KEY_LENGTH} letters or digits`;
}
