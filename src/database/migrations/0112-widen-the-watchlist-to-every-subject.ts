import { functions as previousFunctions } from '../migration-sql/0093-read-each-press-note-once.view';
import { functions } from '../migration-sql/0112-widen-the-watchlist-to-every-subject.view';
import type { MigrationContext } from '../migration.types';

/**
 * La prensa se lee con mas de 300 temas, y salud y educacion son temas propios.
 *
 * La seccion de Temas leia el archivo con 140 temas, y salud era uno solo: un
 * hospital, el dengue, el SUS, un paro de medicos y la falta de medicamentos
 * eran la misma fila. Educacion igual. Y la mitad de lo que la prensa cuenta
 * —politica, justicia, deportes, cultura, medios, relaciones exteriores— no
 * tenia ninguna entrada, asi que esas notas no existian para la seccion.
 *
 * La lista nueva conserva los 140 codigos de antes (salud y educacion quedan con
 * lo general) y agrega mas de 160 temas: 33 de salud, 16 de educacion, y
 * familias nuevas de politica, exterior, justicia, deportes, cultura y medios.
 *
 * En Cobertura, salud y educacion pasan a ser temas principales: se separan de
 * «Social» justo donde la 0071 los metia, sin mover las notas que ya tenian un
 * tema economico.
 *
 * Solo se reemplazan las dos funciones, como pide la 0093. La huella cambia, el
 * siguiente refresco relee todo el archivo por lotes y reanudable; esta
 * migracion no rellena nada para no dejar un despliegue esperando.
 */
export async function up({ context }: MigrationContext): Promise<void> {
  await context.sequelize.query(functions);
}

/** Devuelve las dos funciones a como las dejo la 0093. */
export async function down({ context }: MigrationContext): Promise<void> {
  await context.sequelize.query(previousFunctions);
}
