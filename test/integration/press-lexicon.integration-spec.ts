import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';
import { functions as previousFunctions } from '../../src/database/migration-sql/0093-read-each-press-note-once.view';
import { createIntegrationDatabase, describeIntegration } from './database.harness';

/**
 * Runs the two press readings in PostgreSQL.
 *
 * A regular expression inside a function body is not compiled when the function
 * is created, so a broken one would only surface hours later, in the middle of
 * the loader that re-reads the archive. A sentence that matches nothing makes
 * PostgreSQL compile every pattern.
 */
describeIntegration('press lexicon', () => {
  let database: Sequelize;

  beforeAll(() => {
    database = createIntegrationDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  /** One column of one of the two readings, inside `transaction` when there is one. */
  async function reading(
    sql: string,
    subject: string,
    transaction: Transaction | null,
  ): Promise<string[]> {
    const rows = await database.query<{ code: string }>(sql, {
      replacements: { subject },
      type: QueryTypes.SELECT,
      transaction,
    });
    return rows.map((row) => row.code);
  }

  async function topicOf(subject: string, transaction: Transaction | null = null): Promise<string> {
    const sql = 'SELECT topic AS code FROM read_models.press_classify(:subject)';
    return (await reading(sql, subject, transaction))[0] ?? '';
  }

  function termsOf(subject: string, transaction: Transaction | null = null): Promise<string[]> {
    const sql = 'SELECT term AS code FROM read_models.press_term_hits(:subject)';
    return reading(sql, subject, transaction);
  }

  it('compiles every pattern', async () => {
    await expect(topicOf('zzzz qqqq')).resolves.toBe('OTROS');
    await expect(termsOf('zzzz qqqq')).resolves.toEqual([]);
  });

  it('files health and education on their own', async () => {
    await expect(topicOf('el hospital de ninos sin camas')).resolves.toBe('SALUD');
    await expect(topicOf('las unidades educativas abren el ano escolar')).resolves.toBe('EDUCACION');
    await expect(termsOf('brote de dengue en el hospital')).resolves.toEqual(
      expect.arrayContaining(['DENGUE', 'HOSPITALES']),
    );
  });

  it('does not take the possessive for the health insurance', async () => {
    await expect(topicOf('la feria abre sus puertas')).resolves.not.toBe('SALUD');
    await expect(termsOf('la feria abre sus puertas')).resolves.not.toContain('SUS');
    await expect(termsOf('afiliados al sus sin ficha')).resolves.toContain('SUS');
  });

  /** Milliseconds one note costs, averaged over a handful of headlines. */
  async function costPerNote(transaction: Transaction | null = null): Promise<number> {
    const headlines = Array.from(
      { length: 10 },
      (_, index) => `el gobierno anuncia el plan numero ${index} para la region`,
    );
    const started = process.hrtime.bigint();
    for (const headline of headlines) {
      await topicOf(headline, transaction);
      await termsOf(headline, transaction);
    }
    return Number(process.hrtime.bigint() - started) / 1e6 / headlines.length;
  }

  // Not an assertion on speed: it prints what re-reading the archive will cost
  // against the lexicon it replaces, on the same server.
  it('reports the cost of a note against the previous lexicon', async () => {
    const current = await costPerNote();
    const transaction = await database.transaction();
    let previous: number;
    try {
      await database.query(previousFunctions, { transaction });
      previous = await costPerNote(transaction);
    } finally {
      await transaction.rollback();
    }
    process.stdout.write(
      `press note cost: previous ${previous.toFixed(0)} ms, current ${current.toFixed(0)} ms\n`,
    );
    // The rollback put the new lexicon back: the previous one has no SUS term.
    await expect(termsOf('afiliados al sus sin ficha')).resolves.toContain('SUS');
  }, 240_000);
});
