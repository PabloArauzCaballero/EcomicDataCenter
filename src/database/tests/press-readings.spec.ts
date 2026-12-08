import {
  articleReadingView,
  fillFunction,
  functions,
  termReadingView,
} from '../migration-sql/0093-read-each-press-note-once.view';
import {
  classificationCases,
  functions as widerFunctions,
} from '../migration-sql/0112-widen-the-watchlist-to-every-subject.view';
import { readPressNotes } from '../press-readings';

describe('readPressNotes', () => {
  it('repeats the batch until none is left and adds them up', async () => {
    const batches = [1000, 1000, 217, 0];
    const runBatch = jest.fn(async () => batches.shift() ?? 0);
    const progress = jest.fn();

    await expect(readPressNotes(runBatch, progress)).resolves.toBe(2217);

    expect(runBatch).toHaveBeenCalledTimes(4);
    expect(progress).toHaveBeenLastCalledWith(2217);
  });

  it('does nothing on a database that has not reached the migration', async () => {
    const missing = Object.assign(new Error('function does not exist'), {
      parent: { code: '42883' },
    });

    await expect(readPressNotes(async () => Promise.reject(missing))).resolves.toBe(0);
  });

  it('does not swallow any other failure', async () => {
    const broken = Object.assign(new Error('canceling statement'), { parent: { code: '57014' } });

    await expect(readPressNotes(async () => Promise.reject(broken))).rejects.toBe(broken);
  });
});

describe('migration 0093 SQL', () => {
  it('builds the classifier from the 0071 lexicon: 48 rule lists, three defaults', () => {
    expect(functions.match(/~ ANY \(ARRAY\[/g)).toHaveLength(48);
    for (const fallback of ["'OTROS'", "'NEUTRO'", "'NACIONAL'"]) {
      expect(functions).toContain(fallback);
    }
  });

  it('builds the term lookup from the 0078 vocabulary: 140 terms', () => {
    const hits = functions.slice(functions.indexOf('press_term_hits(searchable'));
    expect(hits.match(/^ {4}\('[A-Z_]+',/gm)).toHaveLength(140);
  });

  it('keeps the article view columns in the order the stored copy was built with', () => {
    const view = articleReadingView();
    const order = ['published.*', 'AS topic', 'AS tone', 'AS region'].map((part) =>
      view.indexOf(part),
    );

    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(view).not.toContain('~ ANY');
  });

  it('keeps the term view columns in the order the stored copy was built with', () => {
    const columns = [
      'hit.term',
      'hit.label',
      'hit.family',
      'article.fact_claim_id',
      'article.region',
    ];
    const positions = columns.map((column) => termReadingView.indexOf(column));

    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(termReadingView).not.toContain('~ ANY');
  });

  it('reads a batch at a time and never more than asked', () => {
    expect(fillFunction).toContain('LIMIT batch_size');
    expect(fillFunction).toContain('SECURITY DEFINER');
  });
});

describe('migration 0112 SQL', () => {
  it('adds the health and education branches before the first social one', () => {
    const cases = classificationCases();
    expect(cases.match(/~ ANY \(ARRAY\[/g)).toHaveLength(50);
    const health = cases.indexOf("THEN 'SALUD'");
    const education = cases.indexOf("THEN 'EDUCACION'");
    const social = cases.indexOf("THEN 'SOCIAL'");
    expect(health).toBeGreaterThan(cases.indexOf("THEN 'INFRAESTRUCTURA'"));
    expect(health).toBeLessThan(education);
    expect(education).toBeLessThan(social);
  });

  it('keeps tone and region exactly as the 0071 wrote them', () => {
    const tail = (sql: string): string =>
      sql.slice(sql.indexOf('END AS topic'), sql.indexOf('END AS region'));
    expect(tail(widerFunctions)).toBe(tail(functions));
  });

  it('reads at least 300 subjects with unique codes, health split into its own terms', () => {
    const hits = widerFunctions.slice(widerFunctions.indexOf('press_term_hits(searchable'));
    const codes = [...hits.matchAll(/^ {4}\('([A-Z_0-9]+)', '[^']*', '([A-Z_]+)',/gm)];
    expect(codes.length).toBeGreaterThanOrEqual(300);
    expect(new Set(codes.map((code) => code[1])).size).toBe(codes.length);
    expect(codes.filter((code) => code[2] === 'SALUD').length).toBeGreaterThanOrEqual(30);
  });

  /** The patterns of one subject, with PostgreSQL's word anchors read as `\b`. */
  const matcher = (term: string): RegExp => {
    const line = widerFunctions.split('\n').find((row) => row.startsWith(`    ('${term}',`)) ?? '';
    const list = line.slice(line.indexOf('ARRAY[') + 'ARRAY['.length, line.lastIndexOf('])'));
    const patterns = [...list.matchAll(/'([^']+)'/g)].map((found) => found[1] ?? '');
    expect(patterns.length).toBeGreaterThan(0);
    return new RegExp(patterns.join('|').replace(/\\[mM]/g, '\\b'));
  };

  it.each([
    ['SUS', 'el banco abre sus agencias', 'afiliados al sus esperan ficha'],
    ['HOSPITALES', 'feria internacional de santa cruz', 'suben las internaciones en uti'],
    ['DESINFORMACION', 'la planta de urea de bulo bulo', 'circulan bulos en redes'],
    ['ACCIDENTES_TRANSITO', 'choquehuanca y el diputado choque', 'choque frontal en la via'],
    ['HOMICIDIOS', 'obras ejecutadas hace un ano', 'ejecutado a tiros en montero'],
    ['URBANISMO', 'perdida catastrofica de cosechas', 'actualizan el catastro'],
    ['EDUCACION', 'estudio de mercado', 'marcha de estudiantes en el alto'],
    ['SALUD', 'un saludo a la feria', 'protocolo de bioseguridad'],
  ])('reads %s in its own sense only', (term, unrelated, related) => {
    expect(unrelated).not.toMatch(matcher(term));
    expect(related).toMatch(matcher(term));
  });
});
