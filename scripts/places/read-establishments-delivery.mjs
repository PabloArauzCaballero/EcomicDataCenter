/**
 * Reads the recovered establishments delivery of 2026-09-21.
 *
 * A fourth delivery and the first that carries three shapes in one file, so
 * this module is three readers behind one door. What they have in common is
 * the sentence the delivery repeats about all 6.783 rows: they are the altas
 * the three earlier rounds proposed, recovered and repackaged, and not
 * establishments anybody investigated on the day it was packed.
 *
 *  - `granularidad_osm` (1.738) is cartography read from OpenStreetMap, under
 *    ODbL, with the tags each row was classified from. It resolves no
 *    municipality: what it has is the `addr:city` a mapper typed, which is the
 *    same kind of thing Overture prints in an address and is kept under the
 *    same name, `locality`.
 *  - `agemed` (5.011) is the pharmacy register of the Bolivian medicines
 *    agency, read from the eighteen departmental spreadsheets it publishes.
 *    Every row is a licensed pharmacy with a resolution number, and the
 *    regulator publishes the coordinate itself — which is not the same as
 *    anyone having stood at the door, and the row says so.
 *  - `rondas_50` (34) are branches an entity publishes in its own directory:
 *    thirty-three bank offices and one restaurant. Nobody else stands behind
 *    them, so what the row states is what the entity states about itself.
 *
 * Two rules are inherited whole from the deliveries before this one, and for
 * the same measured reasons:
 *
 *  - The register's contact details do not travel. AGEMED publishes a
 *    telephone for 4.360 of its pharmacies, 84% of them sole traders, and the
 *    spreadsheet grants no licence to redistribute anything. The corpus keeps
 *    contacts when the source is a business directory AND its licence is open;
 *    this one is the first and not the second, exactly like SEPREC. The name,
 *    the declared address, the resolution and the coordinate come in whole.
 *  - A coordinate that contradicts its own row does not enter. 199 pharmacies
 *    sit more than 25 km from the middle of the municipality they name — one
 *    of them 592 km away, a Santa Cruz address landing in another department.
 *    When the coordinate and the municipality disagree, one of the two is
 *    wrong and nothing here can say which.
 */

import { readFile } from 'node:fs/promises';
import { toEntityPlace, toMappedPlace, toPharmacyPlace } from './establishments-places.mjs';
import { metresBetween, municipalCentres, municipalityKeyOf } from './establishments-values.mjs';
import { resemblanceTo } from './read-expansion-delivery.mjs';

/** En que tanda vino la fila, que es lo que decide como se lee. */
function batchOf(record) {
  return record._recuperacion?.tanda ?? 'desconocida';
}

/**
 * Reads the delivery and turns into places the rows whose position holds up.
 *
 * `heldPlaceIds` are the identifiers the observatory already stores, so a row
 * recovered from an earlier round does not land a second time. `annex` is the
 * set of family codes the 201-family catalogue defines, which is what tells a
 * mapped row which of the two classification bridges put it where it is.
 */
export async function readEstablishmentsDelivery(path, catalogue, heldPlaceIds, heldGrid, annex) {
  const parsed = JSON.parse(await readFile(path, 'utf8'));
  const records = parsed.registros ?? [];
  const rejected = {
    alreadyHeld: 0,
    offPlanet: 0,
    outsideCountry: 0,
    farFromMunicipality: 0,
    notAnAlta: 0,
  };
  const missingFamilies = new Map();
  const inCountry = [];

  for (const record of records) {
    /*
     * La entrega trae una sola decision en las tres tandas —alta propuesta— y
     * se comprueba en vez de darse por hecha: si una entrega posterior mezcla
     * enriquecimientos con altas, esto es lo unico que lo vería.
     */
    if (!String(record.decision ?? '').startsWith('ALTA')) {
      rejected.notAnAlta += 1;
      continue;
    }
    if (heldPlaceIds.has(record.id)) {
      rejected.alreadyHeld += 1;
      continue;
    }
    const { latitud: latitude, longitud: longitude } = record;
    if (!(latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180)) {
      rejected.offPlanet += 1;
      continue;
    }
    if (!(latitude >= -23 && latitude <= -9 && longitude >= -70 && longitude <= -57)) {
      rejected.outsideCountry += 1;
      continue;
    }
    inCountry.push(record);
  }

  /*
   * El cotejo contra el municipio solo se le puede hacer a quien declara uno.
   * 108 farmacias no lo declaran: de esas no se puede decir que la coordenada
   * contradiga nada, y se quedan con el aviso de que falta el municipio.
   */
  const pharmacies = inCountry.filter((record) => batchOf(record) === 'agemed');
  const centres = municipalCentres(pharmacies, municipalityKeyOf);

  const places = [];
  let resembling = 0;
  for (const record of inCountry) {
    const batch = batchOf(record);
    if (batch === 'agemed') {
      const centre = centres.get(municipalityKeyOf(record));
      if (centre) {
        const away =
          metresBetween(record.latitud, record.longitud, centre.latitude, centre.longitude) / 1000;
        if (away > 25) {
          rejected.farFromMunicipality += 1;
          continue;
        }
      }
    }

    const family = catalogue.get(record.familia_codigo);
    if (!family) {
      const seen = missingFamilies.get(record.familia_codigo) ?? {
        records: 0,
        categories: new Set(),
      };
      seen.records += 1;
      seen.categories.add(
        record.clasificacion_evidencia?.value ??
          record.tipo_establecimiento_fuente ??
          record.canal_fuente,
      );
      missingFamilies.set(record.familia_codigo, seen);
      continue;
    }
    const resemblance = resemblanceTo(heldGrid, record);
    if (resemblance) resembling += 1;

    if (batch === 'granularidad_osm') {
      places.push(toMappedPlace(record, family, resemblance, annex.has(record.familia_codigo)));
    } else if (batch === 'agemed') {
      places.push(toPharmacyPlace(record, family, resemblance));
    } else {
      places.push(toEntityPlace(record, family, resemblance));
    }
  }

  const written = new Map();
  for (const place of places) written.set(place.placeId, place);

  return {
    places: [...written.values()],
    rejected,
    missingFamilies,
    resembling,
    read: records.length,
    duplicatedInDelivery: places.length - written.size,
  };
}
