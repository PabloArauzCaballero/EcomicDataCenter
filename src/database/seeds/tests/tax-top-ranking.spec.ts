import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PdfRow } from '../../../../scripts/business/pdf-rows';
import { readTopTable } from '../../../../scripts/business/tax-top-parse';
import { MISREAD_RANKING_READINGS } from '../runners/boot-seed.business-corrections';

const row = (y: number, cells: readonly (readonly [number, string])[]): PdfRow => {
  const glyphs = cells.map(([x, text]) => ({ text, x, right: x + text.length * 4, y }));
  return { page: 46, y, glyphs, text: glyphs.map((glyph) => glyph.text).join(' ') };
};

const figures = (paid: string, previous: string): (readonly [number, string])[] => [
  [302, 'LA PAZ'],
  [377, paid],
  [419, '1,0%'],
  [458, previous],
  [504, '1,0%'],
];

/** Las posiciones de la página 46 de la memoria 2018. */
const table = [
  row(618.7, [[82, 'En millones de Bolivianos y en porcentaje']]),
  row(589.6, [
    [75, 'PUESTO'],
    [176, 'RAZÓN SOCIAL'],
    [303, 'DEPARTAMENTO'],
  ]),
  row(584.8, [
    [376, '2018'],
    [414, '2018'],
    [456, '2017'],
    [498, '2017'],
  ]),
  row(573.1, [[111, 'YACIMIENTOS PETROLÍFEROS FISCALES']]),
  row(568.6, [[74, '1'], ...figures('7.977,8', '6.843,5')]),
  row(564.1, [[111, 'BOLIVIANOS']]),
  row(551.2, [[74, '2'], [110, 'YPFB REFINACIÓN S.A.'], ...figures('3.175,3', '3.086,9')]),
  row(537.0, [
    [74, '3'],
    [110, 'CERVECERÍA BOLIVIANA NACIONAL S.A.'],
    ...figures('2.039,5', '2.028,6'),
  ]),
  row(520.0, [[74, 'TOTAL A 100']]),
];

describe('las cien que más impuestos pagaron', () => {
  it('lee entera la razón social del puesto 1 cuando la celda la centra en dos renglones', () => {
    const [first, second] = readTopTable(table, 0, 'Memoria Anual 2018').rows;
    expect(first?.company).toBe('YACIMIENTOS PETROLÍFEROS FISCALES BOLIVIANOS');
    expect(second?.company).toBe('YPFB REFINACIÓN S.A.');
  });

  it('publica 2018 bajo YPFB y reemplaza la lectura que decía «Bolivianos»', () => {
    const seed = JSON.parse(
      readFileSync(join(__dirname, '..', 'boot', 'tax-top-payers.json'), 'utf-8'),
    ) as {
      series: {
        indicatorCode: string;
        points: { period: string; upstreamSha256: string }[];
      }[];
    };
    const byCode = new Map(seed.series.map((series) => [series.indicatorCode, series]));
    for (const reading of MISREAD_RANKING_READINGS) {
      expect(byCode.has(reading.misread)).toBe(false);
      const point = byCode
        .get(reading.corrected)
        ?.points.find((one) => one.period === reading.period);
      expect(point?.upstreamSha256).toBe(reading.documentSha256);
    }
  });
});
