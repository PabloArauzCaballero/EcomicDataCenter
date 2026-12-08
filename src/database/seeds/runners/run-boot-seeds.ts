import 'dotenv/config';
import { getEnvironment } from '../../../config/environment';
import { createWriterDatabase } from '../../database.factory';
import { reconcileAgentBootstrap } from './boot-seed.agent-bootstrap';
import { reconcileSourceSchedules } from './boot-seed.source-schedules';
import { CORE_CATALOGUE_UNITS } from './boot-seed.core-catalogues';
import { describeSeedTarget, recordBootApplication } from './boot-seed.ledger';
import { LOADERS, SELECTABLE, type Catalogue } from './boot-seed.loaders';
import { refreshAfterLoad } from './boot-seed.refresh';

export type { Catalogue };

/**
 * Which catalogue was asked for, if any. `--only=<nombre>`.
 *
 * An unknown name stops the run instead of quietly loading nothing but the base
 * catalogues, which would look like a successful load of the thing that was
 * misspelled.
 */
function requestedCatalogue(argv: readonly string[]): Catalogue | undefined {
  const flag = argv.find((argument) => argument.startsWith('--only='));
  const name = flag?.slice('--only='.length) ?? process.env['SEED_ONLY'] ?? 'all';
  if (name === 'all') return undefined;
  if (!SELECTABLE.includes(name as Catalogue)) {
    throw new Error(`Catálogo desconocido: ${name}. Opciones: ${SELECTABLE.join(', ')}`);
  }
  return name as Catalogue;
}

/**
 * One hour: long enough for the largest corpus, short enough to end.
 *
 * It is a ceiling and not an absence of one, so a reconciliation that has
 * genuinely hung still stops instead of holding a connection for a day.
 */
const SEEDING_STATEMENT_CEILING_MS = 3_600_000;

/** Reconciles the minimum non-secret catalog required by every environment. */
export async function runBootSeeds(only?: Catalogue): Promise<void> {
  const wanted = (name: Catalogue): boolean => only === undefined || only === name;
  const environment = getEnvironment();
  /*
   * Provisioning runs under its own statement ceiling, not the request one.
   *
   * The runtime ceiling exists to stop one slow query from holding a request
   * open; a catalogue reconciliation is neither a request nor slow by accident.
   * On a database that already holds the corpus, an upsert over the territory
   * or the CAEB sections can exceed fifteen seconds and be cancelled — and a
   * provisioning run cancelled halfway is exactly the state this loader was
   * rewritten to avoid. The ceiling is raised on the pool rather than with a
   * `SET` statement, because a `SET` reaches one pooled connection and the next
   * query may land on another.
   */
  const database = createWriterDatabase({
    ...environment,
    DATABASE_STATEMENT_TIMEOUT_MS: SEEDING_STATEMENT_CEILING_MS,
  });
  try {
    await database.authenticate();

    /*
     * Las filas a las que apuntan todas las demas, y la identidad con la que se
     * firman. Van juntas y primero porque ningun catalogo puede cargarse sin
     * ellas; cuestan poco y son las mismas en todos los entornos.
     */
    /*
     * Where this load is landing, for the register the portal reads.
     *
     * Host, port and database name identify the target without carrying the
     * credential that reached it, and they are what the seed ledger is keyed by.
     */
    const target = describeSeedTarget(environment.DATABASE_WRITER_URL);
    const environmentId = environment.ADMIN_ENVIRONMENT_ID;

    const identities = await database.transaction(async (transaction) => {
      for (const [, reconcile] of CORE_CATALOGUE_UNITS) await reconcile(transaction);
      const bootstrapped = await reconcileAgentBootstrap(transaction);
      // The calendars go in with the sources they name, in the same
      // transaction: a deployment that carries a source and not its declared
      // cadence reports «sin evidencia» for it, which is true but useless.
      await reconcileSourceSchedules(transaction);
      return bootstrapped;
    });
    // Recorded after the transaction that applied them, so a rollback cannot
    // leave the ledger claiming a catalogue the database does not hold.
    for (const code of ['core-catalogues', 'collector-identities', 'source-schedules']) {
      await recordBootApplication(database, environmentId, target, code);
    }

    /*
     * Un catalogo por transaccion, y no los dieciseis en una.
     *
     * Es la regla que los lotes de recoleccion ya siguen —«un lote que falla
     * cuesta sus fuentes y ninguna mas»— y que esta carga no seguia. En una sola
     * transaccion, un catalogo que revienta al minuto nueve deshace los quince
     * que ya habian entrado, incluido el que alguien venia a cargar; y como este
     * servicio corre desacoplado y nadie espera su resultado, el dia entero se
     * pierde sin una linea roja que lo diga.
     *
     * Separarlos es seguro porque cada sembrador ya es idempotente por si mismo:
     * concilian por adicion, comparando la huella de cada registro, sin un solo
     * `destroy`, `truncate` ni `delete` entre todos ellos.
     *
     * Un fallo no detiene a los siguientes, pero si se acumula: al final se
     * lanza con todos los nombres juntos, porque una carga a medias que termina
     * en verde es como llevabamos dos semanas.
     */
    const failed: string[] = [];
    const outcomes = new Map<Catalogue, unknown>();
    for (const [name, load] of LOADERS) {
      if (!wanted(name)) continue;
      try {
        outcomes.set(
          name,
          await database.transaction((transaction) => load(identities.sourceId, transaction)),
        );
        await recordBootApplication(database, environmentId, target, name);
        if (name === 'abi-news') await database.query('SELECT read_models.refresh_abi_news()');
      } catch (error) {
        failed.push(name);
        process.stderr.write(
          `catalogo ${name}: ${error instanceof Error ? error.message : 'fallo desconocido'}
`,
        );
      }
    }

    await refreshAfterLoad(database, wanted, outcomes);

    if (failed.length > 0) {
      throw new Error(`catalogos que no cargaron: ${failed.join(', ')}`);
    }
  } finally {
    await database.close();
  }
}

if (require.main === module) {
  runBootSeeds(requestedCatalogue(process.argv.slice(2))).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Boot seed failure'}\n`);
    process.exitCode = 1;
  });
}
