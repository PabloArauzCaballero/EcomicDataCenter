import { z } from 'zod';
import { OFFICIAL_GEOFENCE_METHODS } from './bolivia-national-poi.official-sources';

/** Constant across the delivery, so it is stated once and not 51.849 times. */
export const nationalPoiProvenance = z.object({
  publishers: z.array(z.string().trim().min(2).max(80)).min(1),
  /**
   * La version de la fuente que se leyo.
   *
   * Overture numera sus entregas `2026-08-19.0` y ese numero es la version. La
   * ampliacion lee OpenStreetMap en vivo, donde no hay version publicada: lo
   * unico que la identifica es el dia del snapshot. Se admiten las dos formas
   * porque las dos son ciertas de su fuente, y ninguna se disfraza de la otra.
   */
  release: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}(?:\.\d+)?$/u),
  extractionDate: z.iso.date(),
  /**
   * The hash of the nine part hashes the delivery signs itself with.
   *
   * Not the hash of any one file: the delivery arrives split, and a fingerprint
   * over the manifest is reproducible by anyone holding the same nine parts, in
   * any order and however they unpacked them.
   */
  deliverySha256: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/u),
  deliveryReportSha256: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/u),
  /**
   * The delivery, named as what it is.
   *
   * Three upstream addresses feed this corpus and no single one of them is
   * where it came from: it came as files. Naming one would describe half the
   * places with the other half's provenance, so the artifact is named for the
   * package and every place keeps its own dataset address.
   */
  deliveryUri: z.string().trim().min(12).max(400),
  upstreamDatasets: z.array(z.string().trim().min(12).max(400)).min(1),
  /** Every licence the upstream records arrive under, named for the reader. */
  licences: z.array(z.string().trim().min(2).max(80)).min(1),
  /*
   * `declared_municipality` es el del registro mercantil: nadie acoto nada, la
   * sociedad declaro en que municipio esta. Es el mas debil de los tres y por
   * eso tiene nombre propio en vez de pasar por uno de los otros dos.
   */
  geofenceMethod: z.enum([
    'country_polygon',
    'osm_administrative_area',
    'declared_municipality',
    ...OFFICIAL_GEOFENCE_METHODS,
  ]),
  countryCode: z.literal('BO'),
  catalogueFamilies: z.number().int().positive(),
});
