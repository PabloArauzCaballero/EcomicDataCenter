import {
  OFFICIAL_CLASSIFICATION_METHODS,
  OFFICIAL_DATA_LEVELS,
  OFFICIAL_POSITION_METHODS,
} from './bolivia-national-poi.official-sources';

/** The closed vocabularies a place declares about how it was classified, placed and sourced. */

export const CLASSIFICATION_METHODS = [
  'clave_exacta_catalogo_v3',
  'puente_semantico_osm_catalogo_v3',
  'puente_explicito_tags_osm_a_codigos_existentes',
  'puente_explicito_tags_osm_a_catalogo_2330',
  /*
   * El puente que clasifica salud contra las seis familias que ningun
   * catalogo traia — `POSTA_SANITARIA`, `PUESTO_DE_SALUD`, `CLINICA_PRIVADA`,
   * `POLICONSULTORIO`, `CAJA_DE_SALUD`, `CONSULTORIO_ODONTOLOGICO` — y que
   * este corpus anoto a mano el 2026-09-23. Un lugar de salud que cayo en un
   * codigo que el anexo o el catalogo de 2.330 ya decidian sigue marcado
   * `puente_explicito_tags_osm_a_codigos_existentes`; este valor es solo para
   * los seis que no tenian donde caer.
   */
  'puente_explicito_tags_osm_a_catalogo_salud_manual_2026',
  /*
   * La etiqueta de OpenStreetMap llevo a una familia que ningun catalogo
   * entregado definia y que el observatorio anadio para esta carga —mina,
   * cantera, cultivo, matadero—. Se distingue de las otras dos para que
   * quien lea un `is_regulated` sepa que lo decidio el propio observatorio.
   */
  'puente_explicito_tags_osm_a_familias_ampliadas',
  'respaldo_generico_objeto_social_no_confirma_actividad_del_local',
  /*
   * Las dos formas en que la clasificacion no la hizo nadie aqui: la
   * escribio el propio publicador. El regulador sanitario habilita cada
   * farmacia bajo un tipo —«FARMACIA PRIVADA UNIPERSONAL»— y una entidad
   * nombra el canal de su sede —«AGENCIA»—. Es la clasificacion mas firme
   * cuando el publicador es quien licencia, y la mas interesada cuando el
   * publicador es el propio sujeto; el campo dice cual de las dos es.
   */
  'tipo_declarado_por_el_regulador_sanitario',
  'canal_declarado_por_la_entidad_en_su_propio_directorio',
  // Ver `scripts/places/build_overture_refresh_seed.py`.
  'categoria_overture_por_familia_ya_asignada_en_el_corpus',
  ...OFFICIAL_CLASSIFICATION_METHODS,
] as const;

export const POSITION_METHODS = [
  'original_osm_node',
  'centroid_main_ring_inside_area',
  'original_outer_boundary_vertex',
  'nodo_osm_original',
  'centro_bbox_objeto_osm_no_es_entrada',
  'coordenada_declarada_en_registro_no_entrada_verificada',
  /*
   * Publicada, que no es declarada ni medida. La lista de farmacias trae
   * la coordenada en la propia hoja del regulador y 3.371 de las 5.011
   * llevan doce decimales o mas: nadie declara nanometros, asi que el
   * punto salio de un calculo que la hoja no explica. Lo mismo vale para
   * el mapa que un banco pone en su buscador de sucursales.
   */
  'coordenada_publicada_por_el_regulador_no_entrada_verificada',
  'coordenada_publicada_por_la_entidad_no_entrada_verificada',
  ...OFFICIAL_POSITION_METHODS,
] as const;

export const DATA_LEVELS = [
  'A_MAYOR_CONFIANZA_Y_CONTACTO_PUBLICADO',
  'B_REGISTRO_CARTOGRAFICO',
  'CONTACTO_Y_DIRECCION_PUBLICADOS',
  'NOMBRE_ACTIVIDAD_Y_COORDENADAS',
  'NOMBRE_CATEGORIA_Y_COORDENADAS',
  'REGISTRO_PUBLICO_UBICACION_DECLARADA',
  /*
   * Un registro sanitario dice mas que un registro mercantil y menos que
   * una visita: nombra el establecimiento, la direccion, el numero de la
   * resolucion que lo habilito y la fecha de esa resolucion. Lo que no
   * dice —y la propia agencia lo advierte— es que siga abierto hoy.
   */
  'REGISTRO_SANITARIO_DIRECCION_DECLARADA',
  ...OFFICIAL_DATA_LEVELS,
] as const;
