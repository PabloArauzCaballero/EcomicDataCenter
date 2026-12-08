/**
 * Una fila de cada tanda de la entrega, convertida en lugar de la semilla.
 * Las reglas que siguen estan explicadas en `read-establishments-delivery.mjs`.
 */

import {
  EMAIL_TAGS,
  PHONE_TAGS,
  SOCIAL_TAGS,
  WEBSITE_TAGS,
  stated,
  taggedValues,
  writtenTags,
} from './establishments-values.mjs';
import { addressFromTags } from './read-expansion-delivery.mjs';
import { inTitleCase } from './read-registry-delivery.mjs';

const AGEMED_LICENCE = 'sin_licencia_abierta_expresa_verificada; lista publica de farmacias AGEMED';
const ENTITY_LICENCE =
  'sin_licencia_abierta_expresa_verificada; directorio publico de la propia entidad';

/** Como nombra cada entidad su propio directorio, y bajo que nombre publica. */
const ENTITY_PUBLISHERS = new Map([
  ['BCP', 'BCP'],
  ['Banco Economico', 'Banco Economico'],
  ['Pollos Copacabana', 'Pollos Copacabana'],
]);

/**
 * Una fila de OpenStreetMap.
 *
 * La familia decide el metodo: un codigo del anexo de 201 lo puso ahi un
 * puente hacia los codigos que el corpus ya tenia, y un codigo `OV_*` lo puso
 * un puente hacia el catalogo de 2.330. Los dos metodos existen ya en el
 * esquema porque las dos cosas ya habian pasado.
 */
export function toMappedPlace(record, family, resemblance, inAnnex) {
  const tags = record.raw_tags ?? {};
  const evidence = record.clasificacion_evidencia ?? {};
  const phones = taggedValues(tags, PHONE_TAGS, 4, 60);
  const emails = taggedValues(tags, EMAIL_TAGS, 5, 200);
  const websites = taggedValues(tags, WEBSITE_TAGS, 4, 2000);
  const socials = taggedValues(tags, SOCIAL_TAGS, 4, 500);
  const reachable = phones.length + emails.length + websites.length > 0;
  return {
    placeId: record.id,
    publisherRecordId: record.id.split(':').at(-1),
    publisher: 'OpenStreetMap contributors',
    name: record.nombre.trim().slice(0, 300),
    locality: stated(tags['addr:city'], 160),
    department: null,
    address: addressFromTags(tags),
    latitude: record.latitud,
    longitude: record.longitud,
    entityGroup: family.group,
    entityFamily: record.familia_codigo,
    commercialRole: family.commercialRole,
    isRegulated: family.isRegulated,
    officialValidationSource: family.officialValidationSource,
    validationPriority: family.isRegulated ? 'HIGH' : 'NORMAL',
    genericFamily: evidence.generic === true,
    classificationMethod: inAnnex
      ? 'puente_explicito_tags_osm_a_codigos_existentes'
      : 'puente_explicito_tags_osm_a_catalogo_2330',
    categoryKey: evidence.tag ? `${evidence.tag}=${evidence.value}`.slice(0, 120) : null,
    taxonomyHierarchy: [],
    basicCategory: null,
    confidence: null,
    positionMethod:
      record.metodo_posicion === 'nodo_osm'
        ? 'nodo_osm_original'
        : 'centro_bbox_objeto_osm_no_es_entrada',
    dataLevel: reachable ? 'CONTACTO_Y_DIRECCION_PUBLICADOS' : 'NOMBRE_ACTIVIDAD_Y_COORDENADAS',
    phones,
    emails,
    websites,
    socials,
    warnings: [],
    sourceDatasetUrl: null,
    sourceRecordUrl: record.source_url ?? null,
    snapshotTakenAt: record.fecha_snapshot_fuente ?? null,
    sourceTags: writtenTags(tags),
    openingHours: stated(tags.opening_hours, 400),
    resemblesHeldPlace: resemblance,
    licence: record.licencia,
    observationId: record.id,
  };
}

/** Lo que hay que avisar de una farmacia, medido y no supuesto. */
function pharmacyWarnings(record) {
  const warnings = ['registro_sanitario_no_verifica_local_abierto'];
  const decimals = Math.max(
    String(record.latitud).split('.').at(-1)?.length ?? 0,
    String(record.longitud).split('.').at(-1)?.length ?? 0,
  );
  // Doce decimales son nanometros. Nadie declara eso: la calculo una maquina.
  if (decimals >= 12) warnings.push('coordenada_calculada_precision_no_declarable');
  if (!stated(record.municipio, 160)) warnings.push('sin_municipio_declarado');
  if (!stated(record.resolucion_fuente, 80)) warnings.push('sin_numero_de_resolucion_publicado');
  return warnings;
}

/**
 * Una farmacia del registro sanitario.
 *
 * La resolucion y su fecha son lo que convierte esta fila en un registro y no
 * en un punto en un mapa: dicen que un regulador habilito ese establecimiento
 * y cuando. Van con las palabras del publicador, en `sourceTags`, que es donde
 * el corpus guarda lo que el publicador dijo de los suyos.
 */
export function toPharmacyPlace(record, family, resemblance) {
  const municipality = stated(record.municipio, 160);
  return {
    placeId: record.id,
    publisherRecordId: `${record.raw_locator.url_archivo_fuente.split('/').at(-1)}:fila:${record.source_row}`,
    publisher: 'AGEMED',
    name: record.nombre.trim().slice(0, 300),
    locality: municipality ? inTitleCase(municipality) : null,
    department: inTitleCase(record.departamento),
    address: stated(record.direccion, 300),
    latitude: record.latitud,
    longitude: record.longitud,
    entityGroup: family.group,
    entityFamily: record.familia_codigo,
    commercialRole: family.commercialRole,
    isRegulated: family.isRegulated,
    officialValidationSource: family.officialValidationSource,
    validationPriority: family.isRegulated ? 'HIGH' : 'NORMAL',
    /*
     * El tipo lo escribe el regulador en su propia lista —«FARMACIA PRIVADA
     * UNIPERSONAL»— y de ahi sale la familia. No es una familia generica que
     * un catalogo posterior vaya a refinar: es la clase con la que se habilito.
     */
    genericFamily: false,
    classificationMethod: 'tipo_declarado_por_el_regulador_sanitario',
    categoryKey: stated(record.tipo_establecimiento_fuente, 120),
    taxonomyHierarchy: [],
    basicCategory: null,
    confidence: null,
    positionMethod: 'coordenada_publicada_por_el_regulador_no_entrada_verificada',
    dataLevel: 'REGISTRO_SANITARIO_DIRECCION_DECLARADA',
    // Sin contactos, a proposito. Ver la cabecera de este archivo.
    phones: [],
    emails: [],
    websites: [],
    socials: [],
    warnings: pharmacyWarnings(record),
    sourceDatasetUrl: record.source_url ?? null,
    sourceRecordUrl: null,
    snapshotTakenAt: record.capturado_utc ?? null,
    sourceTags: writtenTags({
      tipo_establecimiento: record.tipo_establecimiento_fuente,
      resolucion: record.resolucion_fuente,
      fecha_resolucion: record.fecha_resolucion_fuente,
      fila_excel: record.source_row,
      sha256_xlsx: record.sha256_xlsx,
    }),
    openingHours: null,
    resemblesHeldPlace: resemblance,
    licence: AGEMED_LICENCE,
    observationId: record.id,
  };
}

/** Una sede que una entidad publica en su propio directorio. */
export function toEntityPlace(record, family, resemblance) {
  const warnings = [...(record.advertencias_fuente ?? [])];
  /*
   * «Requiere revision de identidad» lo dice la propia entrega de 34 filas, y
   * quiere decir lo que dice: que la sede es la que la entidad publica, y que
   * nadie comprobo que sea un inmueble distinto de otro ya contado.
   */
  if (record.requiere_revision_identidad) warnings.push('identidad_del_local_requiere_revision');
  if (record.sede_anfitriona_no_confirmada) warnings.push('sede_anfitriona_no_confirmada');
  if (!record.geografia_por_poligono_validada) warnings.push('geografia_no_validada_por_poligono');
  const city = stated(record.ciudad_declarada, 160);
  return {
    placeId: record.id,
    publisherRecordId: String(
      record.source_id_original ?? `${record.campo_origen}:${record.indice_origen}`,
    ),
    publisher: ENTITY_PUBLISHERS.get(record.fuente),
    name: record.nombre.trim().slice(0, 300),
    locality: city ? inTitleCase(city) : null,
    department: inTitleCase(record.departamento_declarado),
    address: stated(record.direccion_publicada, 300),
    latitude: record.latitud,
    longitude: record.longitud,
    entityGroup: family.group,
    entityFamily: record.familia_codigo,
    commercialRole: family.commercialRole,
    isRegulated: family.isRegulated,
    officialValidationSource: family.officialValidationSource,
    validationPriority: family.isRegulated ? 'HIGH' : 'NORMAL',
    genericFamily: false,
    classificationMethod: 'canal_declarado_por_la_entidad_en_su_propio_directorio',
    categoryKey: stated(record.canal_fuente, 120),
    taxonomyHierarchy: [],
    basicCategory: null,
    confidence: null,
    positionMethod: 'coordenada_publicada_por_la_entidad_no_entrada_verificada',
    dataLevel: 'CONTACTO_Y_DIRECCION_PUBLICADOS',
    /*
     * Aqui el contacto si viaja: es la centralita que la propia entidad
     * publica de su sucursal en su sitio, no el numero de un particular.
     */
    phones: (record.telefonos_publicados_normalizados ?? []).filter(
      (phone) => phone.length >= 4 && phone.length <= 60,
    ),
    emails: [],
    websites: [],
    socials: [],
    warnings,
    sourceDatasetUrl: null,
    sourceRecordUrl: record.source_url ?? null,
    snapshotTakenAt: record.capturado_utc ?? null,
    sourceTags: writtenTags(record.raw),
    openingHours: stated(record.horario_publicado, 400),
    resemblesHeldPlace: resemblance,
    licence: ENTITY_LICENCE,
    observationId: record.observacion_id ?? record.id,
  };
}
