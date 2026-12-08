import { historical } from './manifest.historical';
import type { SeedPackageDeclaration } from './schemas/seed-manifest.schema';

/**
 * The national places package, apart from `manifest.ts` because its list of
 * deliveries and the history of its versions grow with every one of them.
 */
export const NATIONAL_PLACES_PACKAGE: SeedPackageDeclaration = historical(
  'bolivia-national-poi',
  'Lugares del país',
  [
    'boot/bolivia-national-poi/',
    'boot/bolivia-expansion-poi/',
    'boot/bolivia-registry-poi/',
    'boot/bolivia-registry-additional-poi/',
    'boot/bolivia-establishments-poi/',
    'boot/bolivia-establishments-registry-poi/',
    'boot/bolivia-health-poi/',
    'boot/bolivia-sie-poi/',
    'boot/bolivia-anh-poi/',
    'boot/bolivia-cajeros-poi/',
    'boot/bolivia-osm-expansion-poi/',
    'boot/bolivia-transport-poi/',
    'boot/bolivia-scz-enrichment-poi/',
    'boot/bolivia-overture-refresh-poi/',
    'boot/bolivia-osm-sweep-poi/',
    'boot/bolivia-asfi-poi/',
    'boot/bolivia-snis-health-poi/',
    'boot/bolivia-agemed-pharmacies-poi/',
    'boot/bolivia-fsq-health-poi/',
    'boot/bolivia-fsq-poi/',
    'boot/bolivia-overture-2610-poi/',
    'boot/bolivia-osm-2610-poi/',
    'boot/bolivia-official-2610-poi/',
    'boot/bolivia-yango-poi/',
    'boot/bolivia-facebook-poi/',
    'boot/bolivia-geoportal-poi/',
    'boot/bolivia-facebook-nacional-poi/',
    'boot/bolivia-gamlp-restaurant-poi/',
    'boot/bolivia-place-municipality/',
  ],
  // 2026-09-21: el catálogo de 2.330 familias clasificó las 40.482 filas que
  // esperaban, y entraron las 6.584 de la entrega de establecimientos.
  // 2026-09-23: se anota a mano la sexta familia de salud sin catálogo y se
  // suma el corpus de salud leído y clasificado de OpenStreetMap; entran
  // además tres fuentes oficiales propias — unidades educativas del SIE,
  // estaciones de servicio de la ANH y cajeros de Tel.bo — con la familia
  // CENTRO_EDUCACION_ALTERNATIVA_ESPECIAL nueva en el catálogo; la
  // ampliación por rubros (agro, industria, minería, cultura y deporte)
  // descargada de OpenStreetMap, con jerarquía de familias; y los lugares de
  // transporte leídos en vivo de OpenStreetMap (puertos, aeropuertos,
  // terminales, paradas, ferrocarril), con tres familias nuevas (puerto
  // fluvial, puerto seco, zona franca).
  // 2026-09-23 (segunda entrega): 89 lugares de comercio y servicios de
  // Santa Cruz de la Sierra leídos en vivo de OpenStreetMap (minoristas,
  // gastronomía, oficios y comercio especializado), ninguno en familia
  // genérica. Del 34% que la entrega nacional dejó en `OTRA_ENTIDAD` /
  // `OV_SERVICES_AND_BUSINESS`, el 96% de lo que Overpass devuelve para
  // esas mismas etiquetas ya estaba cargado por el mismo identificador de
  // OpenStreetMap (medido: 4.373 de 4.535 elementos leídos, ver
  // `docs/runbooks/santa-cruz-commerce-enrichment.md`); sin familias
  // nuevas en el catálogo.
  // 2026-09-24: 51.690 lugares nuevos —35.463 de Overture 2026-09-23.0 con
  // confianza 0,3 o más (19.282 bajo 0,5, marcadas como confianza baja),
  // 4.072 del barrido completo de OpenStreetMap y 12.155
  // puntos de atención de la ASFI, con la familia CORRESPONSAL_FINANCIERO
  // nueva— y el municipio, por polígono, de las filas que no declaran
  // localidad (migración 0084). Santa Cruz de la Sierra tenía 7.821 lugares
  // cargados en «Sin localidad declarada».
  // 2026-09-27: la red de salud que faltaba — 2.719 establecimientos del
  // registro del Ministerio (SNIS-VE, gestión 2026: 1.540 centros y 1.051
  // puestos de salud, cajas y hospitales), la mayoría con la coordenada del
  // mapa del SUS del Ministerio y 310 ubicados en su comunidad, marcados como
  // aproximados; y 695 farmacias de AGEMED que la entrega del 2026-09-21 dejó
  // fuera, entre ellas las primeras públicas, municipales y de las cajas.
  // 2026-09-28: 835 lugares de salud de Foursquare Open Source Places que el
  // corpus no tenía; los 585 que nadie actualiza desde antes de 2020 entran
  // marcados como confianza baja.
  // 2026-09-28 (segunda): 11.540 lugares más de Foursquare fuera de salud
  // —gastronomía, comercio, hospedaje, servicios—, con la familia que el
  // corpus ya daba a esos mismos locales; 8.706 sin actualizar desde antes
  // de 2020, marcados. Sin bancos, cajeros ni colegios: ASFI y SIE ya los
  // enumeran todos.
  // 2026-10-29: el barrido del 2026-10-27 — 8.429 lugares que el corpus no tenía, cruzados
  // por identificador y por nombre a menos de 150 m: 2.690 nuevos de Overture 2026-10-21.0,
  // 389 de OpenStreetMap (26-oct), 1.143 oficiales (oficinas del Estado, mercados de La Paz,
  // aeropuertos de NAABOL, 103 estaciones de GNV de la ANH y 682 puntos nuevos de la ASFI),
  // 1.365 de Yango Deli, 197 páginas de Facebook y 2.645 de los geoportales de La Paz y Santa
  // Cruz. Sin teléfonos ni correos.
  // 2026-10-30: segunda tanda — 868 restaurantes del padrón del GAMLP que se llaman con un
  // nombre comercial (fuera todo lo que lleva un nombre de pila o es solo la razón social de
  // una persona) y 31 páginas de Facebook del lector nacional. Sin teléfonos ni correos.
  '1.11.0',
);
