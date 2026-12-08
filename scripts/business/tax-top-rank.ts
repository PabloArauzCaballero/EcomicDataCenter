import type { Glyph, PdfRow } from './pdf-rows';
import { folded, isFigure } from './tax-geometry';

/** Dónde empieza cada fila del ránking: el encabezado, el puesto y el nombre que lo precede. */

/** Una línea de encabezado repetida al pie de la página anterior o al tope de esta. */
export const isHeading = (row: PdfRow): boolean =>
  /PUESTO|RAZON SOCIAL|DEPARTAMENTO/u.test(folded(row.text));

/**
 * El trozo del puesto: un entero seguido de texto, en una fila con alguna cifra
 * con separador. Lo segundo deja afuera el «100 empresas» de los párrafos.
 */
export function rankGlyph(row: PdfRow): Glyph | undefined {
  if (
    isHeading(row) ||
    !row.glyphs.some((glyph) => isFigure(glyph.text) && /[.,%]/u.test(glyph.text))
  ) {
    return undefined;
  }
  for (let index = 0; index < row.glyphs.length - 1; index += 1) {
    const glyph = row.glyphs[index];
    const next = row.glyphs[index + 1];
    if (!glyph || !next) continue;
    if (/^\d{1,3}$/u.test(glyph.text) && /\p{L}{2}/u.test(next.text)) return glyph;
  }
  return undefined;
}

/**
 * Desde qué renglón se lee la fila del puesto 1.
 *
 * Una celda centrada en vertical imprime el primer renglón de la razón social
 * encima de su número: en 2018 cortar en el número dejaba «BOLIVIANOS» de
 * «Yacimientos Petrolíferos Fiscales Bolivianos». Se suben los renglones de la
 * misma página que sólo traen texto a la derecha de la columna del puesto, hasta
 * el encabezado o la primera cifra. Si además están lejos de la fila, `attach`
 * no los cuelga de ella.
 */
export function firstLineOf(rows: readonly PdfRow[], start: number): number {
  const anchor = rows[start];
  const rank = anchor && rankGlyph(anchor);
  if (!anchor || !rank) return start;
  let first = start;
  for (;;) {
    const above = rows[first - 1];
    const isNameLine =
      above !== undefined &&
      above.page === anchor.page &&
      !isHeading(above) &&
      above.glyphs.every((glyph) => glyph.x > rank.x && !isFigure(glyph.text));
    if (!isNameLine) return first;
    first -= 1;
  }
}
