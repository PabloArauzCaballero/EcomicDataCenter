/** The smallest seed the national places schema accepts, shared by its specs. */

const provenance = {
  publishers: ['Overture Maps Foundation', 'OpenStreetMap contributors'],
  release: '2026-08-19.0',
  extractionDate: '2026-09-11',
  deliverySha256: 'a'.repeat(64),
  deliveryReportSha256: 'b'.repeat(64),
  deliveryUri: 'urn:observatorio:entrega:bolivia-nacional:2026-09-11',
  upstreamDatasets: ['https://download.geofabrik.de/south-america/bolivia-260909-free.shp.zip'],
  licences: ['CDLA-Permissive-2.0', 'ODbL-1.0'],
  geofenceMethod: 'country_polygon',
  countryCode: 'BO',
  catalogueFamilies: 201,
};

/** An OpenStreetMap place: no town, no address, no confidence, no contact. */
export const cartographicPlace = {
  placeId: 'osm:node:270749762',
  publisherRecordId: 'osm:node:270749762',
  publisher: 'OpenStreetMap contributors',
  name: 'Carrera de Geografia',
  locality: null,
  address: null,
  latitude: -16.5070588,
  longitude: -68.1284339,
  entityGroup: 'EDUCACION',
  entityFamily: 'UNIVERSIDAD',
  commercialRole: 'EDUCATION',
  isRegulated: true,
  officialValidationSource: 'Ministerio de Educación',
  validationPriority: 'HIGH',
  genericFamily: true,
  classificationMethod: 'puente_semantico_osm_catalogo_v3',
  categoryKey: 'university',
  taxonomyHierarchy: [],
  basicCategory: 'university',
  confidence: null,
  positionMethod: 'original_osm_node',
  dataLevel: 'B_REGISTRO_CARTOGRAFICO',
  phones: [],
  emails: [],
  websites: [],
  socials: [],
  warnings: ['familia_generica_no_refinada'],
  sourceDatasetUrl: 'https://download.geofabrik.de/south-america/bolivia-260909-free.shp.zip',
  sourceRecordUrl: 'https://www.openstreetmap.org/node/270749762',
  snapshotTakenAt: null,
  sourceTags: null,
  openingHours: null,
  department: null,
  resemblesHeldPlace: null,
  licence: 'ODbL-1.0',
  observationId: 'bo20260911:05:45743',
};

export function seedWith(...places: ReadonlyArray<Record<string, unknown>>): unknown {
  return { dataset: 'bolivia-national-poi-v3', provenance, places };
}

export function placeWith(changes: Record<string, unknown>): Record<string, unknown> {
  return { ...cartographicPlace, ...changes };
}
