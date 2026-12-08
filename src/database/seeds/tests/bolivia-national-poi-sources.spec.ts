import { boliviaNationalPoiSchema } from '../schemas/bolivia-national-poi.schema';
import { placeWith, seedWith } from './bolivia-national-poi.fixtures';

/** The publishers added after the first delivery, each held to the shape it arrived in. */
describe('bolivia national place seed, later sources', () => {
  /*
   * Una farmacia habilitada dice mas que un domicilio declarado al registro
   * mercantil y menos que una visita: nombra el establecimiento, la direccion,
   * la resolucion que lo habilito y su fecha. No dice que siga abierto.
   */
  it('files a licensed pharmacy as a register and not as cartography', () => {
    const pharmacy = placeWith({
      placeId: 'agemed:farmacia:f229668f4ac0a234cab3db98',
      publisher: 'AGEMED',
      name: '24 DE SEPTIEMBRE',
      entityGroup: 'SALUD_COMERCIO',
      entityFamily: 'FARMACIA',
      commercialRole: 'SELLER',
      officialValidationSource: 'AGEMED',
      genericFamily: false,
      classificationMethod: 'tipo_declarado_por_el_regulador_sanitario',
      categoryKey: 'FARMACIA PRIVADA UNIPERSONAL',
      basicCategory: null,
      positionMethod: 'coordenada_publicada_por_el_regulador_no_entrada_verificada',
      dataLevel: 'REGISTRO_SANITARIO_DIRECCION_DECLARADA',
      warnings: ['registro_sanitario_no_verifica_local_abierto'],
      // Las claves son las etiquetas que publica AGEMED: un dato, no un identificador.
      sourceTags: { resolucion: 'R-602', ['fecha_resolucion']: '1972-09-04' },
      licence: 'sin_licencia_abierta_expresa_verificada; lista publica de farmacias AGEMED',
      observationId: 'agemed:farmacia:f229668f4ac0a234cab3db98',
    });
    const seed = boliviaNationalPoiSchema.parse(seedWith(pharmacy));
    expect(seed.places[0]?.dataLevel).toBe('REGISTRO_SANITARIO_DIRECCION_DECLARADA');
    // El contacto del registro no viaja, como en el registro mercantil.
    expect(seed.places[0]?.phones).toEqual([]);
  });

  /*
   * La ampliacion por rubros: una mina que ningun catalogo entregado
   * clasificaba, situada por el area del departamento en OpenStreetMap. El
   * metodo dice que la familia la anadio el observatorio y no una entrega.
   */
  it('accepts a place classified into a family the observatory added', () => {
    const mine = placeWith({
      placeId: 'osm:way:123456789',
      publisherRecordId: '123456789',
      name: 'Mina Huanuni',
      department: 'Oruro',
      entityGroup: 'MINERIA',
      entityFamily: 'MINA',
      commercialRole: 'PRODUCTION',
      isRegulated: true,
      officialValidationSource: 'AJAM - Autoridad Jurisdiccional Administrativa Minera',
      genericFamily: false,
      classificationMethod: 'puente_explicito_tags_osm_a_familias_ampliadas',
      categoryKey: 'industrial=mine',
      basicCategory: null,
      positionMethod: 'centro_bbox_objeto_osm_no_es_entrada',
      dataLevel: 'NOMBRE_ACTIVIDAD_Y_COORDENADAS',
      warnings: [],
      sourceDatasetUrl: null,
      sourceRecordUrl: 'https://www.openstreetmap.org/way/123456789',
      sourceTags: { industrial: 'mine', name: 'Mina Huanuni' },
      observationId: 'osm:way:123456789',
    });
    const seed = boliviaNationalPoiSchema.parse(seedWith(mine));
    expect(seed.places[0]?.classificationMethod).toBe(
      'puente_explicito_tags_osm_a_familias_ampliadas',
    );
  });

  // Santa Cruz: departamento fijo por área administrativa, no declarado.
  it('accepts a Santa Cruz commerce place geofenced by the municipal area', () => {
    const shop = placeWith({
      department: 'Santa Cruz',
      locality: 'Santa Cruz de la Sierra',
      entityGroup: 'ENTRETENIMIENTO',
      entityFamily: 'DISCOTECA_NIGHTCLUB',
      classificationMethod: 'puente_explicito_tags_osm_a_codigos_existentes',
    });
    const seed = boliviaNationalPoiSchema.parse(seedWith(shop));
    expect(seed.places[0]?.department).toBe('Santa Cruz');
  });

  // Barrido del 2026-10-27: identificadores y publicadores que entran por primera vez.
  it('accepts the identifiers and publishers of the 2026-10-27 sweep', () => {
    const cases: ReadonlyArray<[string, string, string]> = [
      [
        'estado:segip_oficinas:0123456789abcdef01234567',
        'SEGIP',
        'canal_declarado_por_la_entidad_en_su_propio_directorio',
      ],
      [
        'gamlp:lpm_restaurantes:0123456789abcdef01234567',
        'GAMLP (SIT La Paz)',
        'capa_del_geoportal_municipal_a_familia_existente',
      ],
      [
        'gamscs:farmacia:0123456789abcdef01234567',
        'GAMSCS (Guia Urbana)',
        'capa_del_geoportal_municipal_a_familia_existente',
      ],
      [
        'yango:3268223',
        'Yango Deli',
        'categoria_de_la_plataforma_a_familia_existente_por_tabla_escrita',
      ],
      [
        'facebook:100108545496507',
        'Facebook (paginas publicas)',
        'categoria_de_la_plataforma_a_familia_existente_por_tabla_escrita',
      ],
      [
        'osm:node:213270537',
        'OpenStreetMap contributors',
        'etiqueta_osm_por_familia_ya_asignada_en_el_corpus',
      ],
      [
        'anh:estacion:ANH05397-CGNES01',
        'ANH',
        'actividad_declarada_por_el_regulador_en_su_registro',
      ],
    ];
    for (const [placeId, publisher, classificationMethod] of cases) {
      expect(() =>
        boliviaNationalPoiSchema.parse(
          seedWith(placeWith({ placeId, publisher, classificationMethod })),
        ),
      ).not.toThrow();
    }
    expect(() =>
      boliviaNationalPoiSchema.parse(
        seedWith(placeWith({ placeId: 'facebook:pagina-sin-numero' })),
      ),
    ).toThrow();
  });
});
