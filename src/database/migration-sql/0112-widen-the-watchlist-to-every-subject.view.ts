import { articleView } from './0071-widen-the-coverage-lexicon.view';
import { watchlist } from './0112-widen-the-watchlist-to-every-subject.vocabulary';

/**
 * Las dos lecturas de una nota, con salud y educacion como temas propios y la
 * lista de temas ensanchada.
 *
 * Copia de las funciones de la 0093 con dos diferencias:
 *
 * 1. `press_classify` gana dos ramas, SALUD y EDUCACION, justo antes de la
 *    primera rama de SOCIAL. Hasta ahora un hospital, una vacuna o un paro del
 *    magisterio caian en «Social» junto con los bonos y las fiestas, y la
 *    seccion de Cobertura no podia decir cuanto se habla de salud. Las ramas
 *    anteriores (precios, fiscal, laboral, clima, cronica roja...) no cambian:
 *    una nota que ya tenia un tema economico lo conserva. El tono y la region
 *    son los mismos CASE de la 0071, letra por letra.
 * 2. `press_term_hits` lee el vocabulario de la 0112 (mas de 300 temas).
 *
 * Las vistas no se tocan: llaman a las funciones por nombre. La huella de cada
 * funcion cambia, las lecturas guardadas dejan de valer y el siguiente refresco
 * relee el archivo por lotes (`fill_press_readings`).
 *
 * El seguro (SUS) se busca con articulo: «sus» a secas es el posesivo, y en el
 * archivo habria archivado en Salud 184 notas sobre agencias, ferias y
 * productos. La primera rama de SOCIAL de la 0071 si lo busca a secas; no se
 * toca aqui.
 */

const SALUD = [
  '\\msalud\\M',
  '\\mhospital',
  '\\mclinica',
  '\\mcentro de salud',
  '\\mcentros de salud',
  '\\mposta sanitaria',
  '\\mmedico\\M',
  '\\mmedicos\\M',
  '\\mmedica\\M',
  '\\mmedicas\\M',
  '\\mmedicament',
  '\\mfarmac',
  '\\menfermer',
  '\\menfermedad',
  '\\mpaciente',
  '\\mcovid',
  '\\mcoronavirus',
  '\\mpandemia',
  '\\mcuarentena',
  '\\mvacuna',
  '\\mdengue',
  '\\mzika\\M',
  '\\mchikungun',
  '\\mmalaria',
  '\\mchagas',
  '\\mtuberculosis',
  '\\mvih\\M',
  '\\msida\\M',
  '\\mcancer',
  '\\moncolog',
  '\\mdiabet',
  '\\minfluenza',
  '\\mneumonia',
  '\\msarampion',
  '\\mviruela',
  '\\mepidemi',
  '\\mbrote de',
  '\\mcontagi',
  '\\mterapia intensiva',
  '\\muti\\M',
  '\\mambulancia',
  '\\mcirugia',
  '\\mquirofano',
  '\\mel sus\\M',
  '\\mdel sus\\M',
  '\\mal sus\\M',
  '\\msistema unico de salud',
  '\\mseguro universal',
  '\\mcaja nacional de salud',
  '\\mcns\\M',
  '\\mcaja petrolera',
  '\\msedes\\M',
  '\\msirmes\\M',
  '\\mcolegio medico',
  '\\msalud mental',
  '\\msuicid',
  '\\mdesnutric',
  '\\manemia',
  '\\mmortalidad materna',
  '\\mmortalidad infantil',
  '\\mtrasplante',
  '\\mbanco de sangre',
  '\\mhemodialisis',
  '\\magemed\\M',
  '\\moxigeno medicinal',
  '\\mhantavirus',
  '\\marenavirus',
  '\\mleishmaniasis',
  '\\minfarto',
  '\\mbioseguridad',
  '\\mgripe',
  '\\msanitari',
];

const EDUCACION = [
  '\\meducacion',
  '\\meducativ',
  '\\munidad educativa',
  '\\munidades educativas',
  '\\mescolar',
  '\\mcolegios\\M',
  '\\malumno',
  '\\mbachiller',
  '\\mmaestro\\M',
  '\\mmaestros\\M',
  '\\mmagisterio',
  '\\mdocente',
  '\\mprofesor',
  '\\muniversidad',
  '\\muniversitari',
  '\\mumsa\\M',
  '\\muagrm\\M',
  '\\mumss\\M',
  '\\mupea\\M',
  '\\muatf\\M',
  '\\muajms\\M',
  '\\mestudiante',
  '\\mbeca\\M',
  '\\mbecas\\M',
  '\\mdescanso pedagogico',
  '\\mclases virtuales',
  '\\mclases presenciales',
  '\\mano escolar',
  '\\mcalendario escolar',
  '\\mposgrado',
  '\\mmaestria',
  '\\mdoctorado',
  '\\malfabetizac',
  '\\mdesercion escolar',
  '\\mcurricula',
  '\\mexamen de ingreso',
  '\\molimpiada cientifica',
  '\\mkinder',
  '\\mguarderia',
  '\\mdesayuno escolar',
  '\\minscripcion escolar',
  '\\mrector\\M',
  '\\mescuela',
];

const branch = (patterns: readonly string[], topic: string): string =>
  `    WHEN subject ~ ANY (ARRAY[\n        ${patterns.map((p) => `'${p}'`).join(', ')}\n    ]) THEN '${topic}'\n`;

/** El punto de la 0071 donde empieza la primera rama de SOCIAL. */
const FIRST_SOCIAL = "    WHEN subject ~ ANY (ARRAY[\n        '\\mpobreza'";

/** Los tres CASE de la 0071 con las dos ramas nuevas en el tema. */
export function classificationCases(): string {
  const marker = 'published.*,';
  const first = articleView.indexOf(marker);
  const endMarker = 'END AS region';
  const last = articleView.indexOf(endMarker);
  if (first === -1 || last === -1 || last < first) {
    throw new Error('La vista de la 0071 ya no tiene la forma que la 0112 espera');
  }
  const cases = articleView.slice(first + marker.length, last + endMarker.length);
  const at = cases.indexOf(FIRST_SOCIAL);
  if (at === -1 || cases.indexOf(FIRST_SOCIAL, at + 1) !== -1) {
    throw new Error('La 0112 no encuentra una sola primera rama de SOCIAL en la 0071');
  }
  return (
    cases.slice(0, at) + branch(SALUD, 'SALUD') + branch(EDUCACION, 'EDUCACION') + cases.slice(at)
  );
}

export const functions = `
CREATE OR REPLACE FUNCTION read_models.press_classify(subject text)
RETURNS TABLE (topic text, tone text, region text)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $classify$
  SELECT
${classificationCases()}
$classify$;

CREATE OR REPLACE FUNCTION read_models.press_term_hits(searchable text)
RETURNS TABLE (term text, label text, family text)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $hits$
  SELECT vocabulary.term, vocabulary.label, vocabulary.family
  FROM (
    VALUES
${watchlist}
  ) AS vocabulary (term, label, family, pattern)
  WHERE searchable ~ ANY (vocabulary.pattern)
$hits$;
`;
