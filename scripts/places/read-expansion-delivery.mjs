/**
 * Reads the Cochabamba and La Paz expansion, and turns it into seed records.
 *
 * A second delivery, and a different shape from the national one: it reads
 * OpenStreetMap live instead of a distributed extract, so it names no dataset
 * file, carries the tags each place was classified from, and — unlike the
 * national corpus — resolves a municipality and a department for every row.
 *
 * It arrives already filtered against the 76.412-record national package, and
 * that filter verifies: none of its 5.721 identifiers appears there, nor among
 * the 35.101 auxiliary observations. What nobody filtered against is the corpus
 * the observatory actually holds, because that corpus is Overture and this one
 * is OpenStreetMap, so the two cannot collide by identifier. They can be the
 * same shop, and they are, which is what `resemblesHeldPlace` is for.
 */

import { readFile } from 'node:fs/promises';
import { resemblanceTo } from './held-places.mjs';

export { indexHeldPlaces, readHeldPlacesForComparison, resemblanceTo } from './held-places.mjs';

/** A contact list with the blanks taken out, as the national reader does. */
function contactList(values) {
  return (values ?? [])
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value) => value.length > 0);
}

/**
 * The street address the publisher tagged, written out.
 *
 * OpenStreetMap publishes an address in pieces — street, number, neighbourhood
 * — and never as a line. The line is assembled from the pieces it did publish
 * and from nothing else: no city is appended, no country, no invented comma
 * where a piece is missing.
 */
export function addressFromTags(tagged) {
  const parts = [];
  const street = tagged['addr:street'];
  const number = tagged['addr:housenumber'] ?? tagged['addr:streetnumber'];
  if (street) parts.push(number ? `${street} ${number}` : street);
  else if (tagged['addr:housename']) parts.push(tagged['addr:housename']);
  if (tagged['addr:neighbourhood']) parts.push(tagged['addr:neighbourhood']);
  const line = parts.join(', ').trim();
  return line.length > 0 ? line.slice(0, 300) : null;
}

/**
 * El domicilio que una sociedad declaro al registro, escrito en una linea.
 *
 * SEPREC lo publica en campos —via, numero, edificio, piso— y nunca como
 * linea. Se arma con las piezas que publico y con ninguna otra: es el
 * domicilio declarado, no una direccion que alguien haya comprobado.
 */
function registryAddressFrom(declared) {
  const parts = [];
  const street = declared.nombreVia;
  if (street)
    parts.push(declared.numeroDomicilio ? `${street} ${declared.numeroDomicilio}` : street);
  if (declared.edificio) parts.push(declared.edificio);
  if (declared.piso) parts.push(`piso ${declared.piso}`);
  const line = parts.join(', ').trim();
  return line.length > 0 ? line.slice(0, 300) : null;
}

/** One place of the expansion, in the shape the national seed already uses. */
export function toExpansionPlace(record, family, resemblance) {
  const tagged = record.direccion_fuente ?? {};
  const fromRegistry = record.fuente === 'seprec';
  return {
    placeId: record.id,
    publisherRecordId: record.id_original ?? record.id_establecimiento_fuente ?? record.id,
    publisher: fromRegistry ? 'SEPREC' : 'OpenStreetMap contributors',
    name: record.nombre,
    locality: record.municipio_fuente,
    department: record.departamento,
    address: fromRegistry ? registryAddressFrom(tagged) : addressFromTags(tagged),
    latitude: record.latitud,
    longitude: record.longitud,
    entityGroup: family.group,
    entityFamily: record.familia_codigo,
    commercialRole: family.commercialRole,
    isRegulated: family.isRegulated,
    officialValidationSource: family.officialValidationSource,
    validationPriority: family.isRegulated ? 'HIGH' : 'NORMAL',
    genericFamily: record.familia_generica,
    classificationMethod: record.metodo_clasificacion,
    categoryKey: record.clasificacion_tag ?? null,
    taxonomyHierarchy: [],
    basicCategory: null,
    confidence: null,
    positionMethod: record.metodo_posicion,
    dataLevel: record.nivel_datos,
    /*
     * De un registro mercantil no se guarda el contacto, y esto es lo unico
     * que esta siembra descarta a proposito de lo que recibio.
     *
     * Las fichas traen correos y telefonos de particulares —buzones personales,
     * no centralitas— y llegan bajo una licencia que la propia entrega marca
     * `sin_licencia_abierta_expresa_verificada`. El corpus cartografico guarda
     * sus contactos porque son de negocios y su licencia es abierta; estos no
     * cumplen ninguna de las dos cosas. La razon social, el domicilio declarado
     * y el objeto social entran enteros: es el registro, que es publico.
     */
    phones: fromRegistry ? [] : contactList(record.phones),
    emails: fromRegistry ? [] : contactList(record.emails),
    websites: fromRegistry ? [] : contactList(record.websites),
    socials: fromRegistry ? [] : contactList(record.socials),
    // Las dos ampliaciones nombran igual la misma lista: la primera
    // `advertencias`, la de las otras capitales `alertas_control`.
    warnings: record.advertencias ?? record.alertas_control ?? [],
    sourceDatasetUrl: null,
    sourceRecordUrl: record.source_url ?? null,
    snapshotTakenAt: record.timestamp_osm_base ?? null,
    sourceTags: record.tags_fuente ?? null,
    openingHours: record.horario_publicado ?? null,
    resemblesHeldPlace: resemblance,
    licence: record.licencia_datos,
    observationId: record.id,
  };
}

/**
 * Reads the expansion file and classifies every row it can.
 *
 * Same two rules as the national reader: a family the catalogue does not define
 * stops the build, and what the observatory already holds does not come back.
 * Here the second rule cannot work by identifier, so it works by resemblance —
 * and it flags rather than drops, because a resemblance is not proof.
 */
/**
 * Como se archiva un registro cuya familia el catalogo no define.
 *
 * `OTRA_ENTIDAD` no es un invento de aqui: es lo que la migracion 0070 decidio
 * para el corpus de tres ciudades — un lugar que no casa con ninguna familia se
 * queda asi, con su codigo nativo intacto, «en vez de descartarlo para que las
 * familias parezcan completas». `isRegulated` queda en falso, que es la unica
 * direccion segura: dice que nada aqui afirma que un regulador licencie esta
 * actividad, y no lo contrario.
 */
const UNCLASSIFIED = {
  group: 'OTRA_ENTIDAD',
  commercialRole: 'OTHER',
  isRegulated: false,
  officialValidationSource: null,
};

/**
 * `source` es el archivo de altas, o las propias filas ya leidas.
 *
 * Las dos formas existen porque la entrega llego de las dos: un solo JSON
 * consolidado publicado aparte, y los lotes que van dentro del ZIP firmado.
 * Cuando el enlace del consolidado deja de resolver —y su alojamiento no
 * promete permanencia— los lotes siguen aqui, con su manifiesto de huellas.
 */
export async function readExpansionDelivery(source, catalogue, heldGrid, options = {}) {
  const { stableOnly = false, onlyRegistry = false } = options;
  const parsed = Array.isArray(source)
    ? { registros: source }
    : JSON.parse(await readFile(source, 'utf8'));
  const places = [];
  const missingFamilies = new Map();
  let resembling = 0;
  let awaitingRefinement = 0;
  let withoutOpenLicence = 0;

  for (const record of parsed.registros) {
    /*
     * Solo entra lo que llega bajo una licencia abierta comprobada. La entrega
     * de las otras capitales trae 113 fichas de SEPREC cuya propia nota dice
     * `sin_licencia_abierta_expresa_verificada`, y el informe que lee este
     * corpus es publico. Republicar un registro mercantil ajeno sin saber bajo
     * que condiciones se puede es una decision que no toma un cargador.
     */
    const isRegistry = record.fuente !== 'osm';
    if (isRegistry !== onlyRegistry) {
      if (isRegistry) withoutOpenLicence += 1;
      continue;
    }
    /*
     * Una familia generica es una que el catalogo de 2.330 va a refinar. Aqui
     * los datos son inmutables, asi que cargarla hoy obliga a superarla manana.
     */
    if (stableOnly && record.familia_generica) {
      awaitingRefinement += 1;
      continue;
    }
    const family = onlyRegistry
      ? (catalogue.get(record.familia_codigo) ?? UNCLASSIFIED)
      : catalogue.get(record.familia_codigo);
    if (!family) {
      const seen = missingFamilies.get(record.familia_codigo) ?? {
        records: 0,
        categories: new Set(),
      };
      seen.records += 1;
      seen.categories.add(record.clasificacion_tag);
      missingFamilies.set(record.familia_codigo, seen);
      continue;
    }
    const resemblance = resemblanceTo(heldGrid, record);
    if (resemblance) resembling += 1;
    places.push(toExpansionPlace(record, family, resemblance));
  }

  return {
    places,
    missingFamilies,
    read: parsed.registros.length,
    resembling,
    awaitingRefinement,
    withoutOpenLicence,
  };
}
