"""Entrega 6 del barrido: capas de establecimientos de los geoportales municipales."""

from __future__ import annotations

import hashlib
from pathlib import Path
from health_sources import folded

from oct27_common import Builder, generic_name, in_bolivia, rows, sha256, tags, text, verify


# ----------------------------------------------------------------------------- 6. Geoportales

# Solo capas de establecimientos con nombre comercial. Fuera, a propósito: `sit:restaurantes`
# (la «razón social» del padrón municipal es muchas veces el nombre de una persona), tiendas de
# barrio y consultorios dentales de la Guía Urbana (ídem), casas de acogida y centros de
# drogodependientes (lugares que no se publican en un mapa), números de puerta, puestos de venta
# sin nombre, toponimia y Wikidata (rasgos naturales).
GAMLP_LAYERS = {
    'lpm__restaurantes': ('lpm:restaurantes', 'RESTAURANTE'),
    'lpm__hospedajes': ('lpm:hospedajes', 'HOSPEDAJE'),
    'sit__hoteleshostales': ('sit:hoteleshostales', 'HOSPEDAJE'),
    'lpm__empresasturismo': ('lpm:empresasturismo', 'AGENCIA_VIAJES'),
    'sit__farmacias_smde': ('sit:farmacias_smde', 'FARMACIA'),
    'sit__supermercados': ('sit:supermercados', 'SUPERMERCADO'),
}
GAMSCS_LAYERS = {
    'FARMACIA': 'FARMACIA', 'CLINICAS PRIVADA': 'CLINICA_PRIVADA', 'LABORATORIOS CLINICOS': 'LABORATORIO_CLINICO',
    'CLINICAS VETERINARIA': 'VETERINARIA', 'COLEGIO PRIVADO': 'COLEGIO_ESCUELA',
    'CENTRO ABASTECIMIENTO MERCADO MINORISTA': 'MERCADO', 'CENTRO ABASTECIMIENTO MERCADO MAYORISTA': 'MERCADO',
    'INSTITUCIONES GUBERNAMENTALES': 'OFICINA_GOBIERNO', 'SUPERMERCADOS': 'SUPERMERCADO', 'PARQUEOS': 'ESTACIONAMIENTO',
    'PUESTOS POLICIALES': 'POLICIA', 'ESTACION POLICIAL INTEGRAL DISTRITAL': 'POLICIA', 'INSTITUTOS': 'INSTITUTO_TECNICO',
    'CENTRO MEDICO': 'CLINICA', 'UNIVERSIDADES': 'UNIVERSIDAD', 'BALNEARIOS PISCINAS': 'PISCINA',
    'CENTROS CULTURALES': 'CENTRO_CULTURAL', 'MEDIOS DE COMUNICACION': 'MEDIOS_COMUNICACION',
    'COLISEOS DISTRITALES': 'CENTRO_DEPORTIVO', 'POLI CONSULTORIO': 'POLICONSULTORIO', 'BIBLIOTECAS': 'BIBLIOTECA',
    'INSTITUCIONES NO GUBERNAMENTALES': 'ONG_FUNDACION', 'CENTROS COMERCIALES': 'CENTRO_COMERCIAL', 'MALL': 'CENTRO_COMERCIAL',
    'CLUB PRIVADOS': 'CLUB_DEPORTIVO', 'LIBRERIA PAPELERIA': 'LIBRERIA', 'SUB ALCALDIA': 'ALCALDIA_SUBALCALDIA',
    'CENTRO DE ADULTO MAYOR': 'CENTRO_ADULTO_MAYOR', 'TEATRO': 'TEATRO', 'MICRO MERCADO': 'MINIMARKET',
    'HOSPITAL 3ER NIVEL': 'HOSPITAL', 'HOSPITAL 4TO NIVEL': 'HOSPITAL', 'CINE': 'CINE', 'MUSEO': 'MUSEO',
    'ESTADIOS': 'ESTADIO', 'MINI ESTADIOS': 'ESTADIO', 'ZOOLOGICO': 'ZOO_ACUARIO', 'PARQUES URBANOS': 'PARQUE',
    'PLAZAS': 'PLAZA', 'CANCHAS POLIFUNCIONALES': 'CANCHA', 'CANCHAS DE FUTBOL': 'CANCHA',
    'CANCHAS DE PASTO SINTETICO FUTBOL': 'CANCHA',
}
GAMSCS_FILE = 'gamscs-guia-urbana-santa-cruz/gamscs-guia-urbana.ndjson.gz'


def geoportal(deliveries: Path) -> None:
    delivery = deliveries / 'geoportales'
    files = [f'gamlp-sit-la-paz/{name}.ndjson.gz' for name in GAMLP_LAYERS] + [GAMSCS_FILE]
    manifest = verify(delivery, files)
    b = Builder('bolivia-geoportal-poi')

    def add(row, publisher, prefix, layer, family, licence, extra):
        if not in_bolivia(row['lat'], row['lon']):
            b.dropped['sin_coordenada'] += 1
            return
        if generic_name(row['name']):
            b.dropped['nombre_es_solo_la_actividad'] += 1
            return
        digest = hashlib.sha1(f"{layer}:{row['source_id']}".encode()).hexdigest()[:24]
        place_id = f'{prefix}:{digest}'
        ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
        if not ok:
            return
        b.place(
            family=family, placeId=place_id, publisherRecordId=str(row['source_id'])[:200], publisher=publisher,
            name=text(row['name'], 300), locality=text(row.get('municipality'), 160),
            department=text(row.get('department'), 80), address=text(row.get('address'), 300),
            latitude=row['lat'], longitude=row['lon'], genericFamily=False,
            classificationMethod='capa_del_geoportal_municipal_a_familia_existente',
            categoryKey=text(row['category_raw'], 120),
            positionMethod='coordenada_publicada_por_la_entidad_no_entrada_verificada',
            dataLevel='CONTACTO_Y_DIRECCION_PUBLICADOS',
            warnings=['capa_municipal_sin_fecha_de_vigencia_del_local'],
            sourceDatasetUrl=text(row.get('source_url'), 400), snapshotTakenAt=row['retrieved_at'],
            sourceTags=tags({'capa': layer, 'categoria': row['category_raw'],
                             'actualizado': row.get('source_updated_at'), **extra}),
            resemblesHeldPlace=resembles, licence=licence,
        )

    for name, (layer, family) in GAMLP_LAYERS.items():
        for row in rows(delivery / f'gamlp-sit-la-paz/{name}.ndjson.gz'):
            plain = folded(row['name'])
            chosen = family
            if family == 'HOSPEDAJE':
                chosen = 'HOTEL' if 'HOTEL' in plain else 'HOSTAL_HOSTEL'
            elif family == 'SUPERMERCADO' and 'MICROMARKET' in folded(row['category_raw']):
                chosen = 'MINIMARKET'
            add(row, 'GAMLP (SIT La Paz)', f"gamlp:{layer.replace(':', '_').lower()}", layer, chosen,
                'Servicio publico del GAMLP (SIT), sin licencia declarada; citar GAMLP - SIT', {})
    for row in rows(delivery / GAMSCS_FILE):
        raw = row.get('raw') or {}
        family = GAMSCS_LAYERS.get(folded(raw.get('capa')))
        if family is None:
            b.dropped['capa_fuera_de_la_carga'] += 1
            continue
        add(row, 'GAMSCS (Guia Urbana)', f"gamscs:{folded(raw.get('capa')).lower().replace(' ', '_')[:40]}",
            raw.get('capa'), family, 'Guia Urbana del GAMSCS, sin licencia declarada',
            {'grupo': raw.get('grupo'), 'distrito': raw.get('distrito_municipal')})
    b.write('geoportal-poi', {
        'publishers': sorted({p['publisher'] for p in b.places}), 'release': '2026-10-27',
        'extractionDate': '2026-10-27', 'deliverySha256': manifest,
        'deliveryReportSha256': sha256(delivery / GAMSCS_FILE),
        'deliveryUri': 'https://github.com/PabloArauzCaballero/EcomicDataCenter/tree/datos/2026-10-27-geoportales',
        'upstreamDatasets': ['https://sitservicios.lapaz.bo/geoserver/ows',
                             'https://guiaurbana.gmsantacruz.gob.bo/guiaurbana/public/api/']})
