"""Entrega 3 del barrido: directorios de entidades del Estado, ANH y ASFI."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path
from health_sources import folded

from oct27_common import Builder, in_bolivia, municipality_names, rows, sha256, tags, text, verify


# ----------------------------------------------------------------------------- 3. Oficiales

# Cada directorio de oficinas: quién lo publica y en qué familia caen sus sedes.
OFFICES = {
    'abc_oficinas': ('ABC', 'OFICINA_GOBIERNO'),
    'aduana_oficinas': ('Aduana Nacional', 'ADUANA'),
    'ajam_oficinas': ('AJAM', 'OFICINA_GOBIERNO'),
    'asfi_oficinas': ('ASFI', 'OFICINA_GOBIERNO'),
    'att_oficinas': ('ATT', 'OFICINA_GOBIERNO'),
    'correos_agbc': ('AGBC (Correos de Bolivia)', 'CORREOS'),
    'entel_multicentros': ('ENTEL', 'TIENDA_OPERADOR_TELECOM'),
    'ibmetro_oficinas': ('IBMETRO', 'OFICINA_GOBIERNO'),
    'impuestos_oficinas': ('SIN (Impuestos Nacionales)', 'IMPUESTOS'),
    'insa_oficinas': ('INSO', 'OFICINA_GOBIERNO'),
    'lapaz_mercados': ('GAMLP (SIT La Paz)', 'MERCADO'),
    'mintrabajo_oficinas': ('Ministerio de Trabajo', 'OFICINA_GOBIERNO'),
    'naabol': ('NAABOL', 'AEROPUERTO'),
    'segip_oficinas': ('SEGIP', 'OFICINA_SEGIP'),
    'senarecom_oficinas': ('SENARECOM', 'OFICINA_GOBIERNO'),
    'seprec_oficinas': ('SEPREC', 'OFICINA_SEPREC'),
    'ylb_oficinas': ('YLB', 'OFICINA_GOBIERNO'),
}
# Solo las estaciones: las demás actividades de la lista de la ANH son importadores,
# instaladores de redes de gas y puestos de garrafas, muchas veces personas.
ANH_STATION_FAMILY = {'CLES': 'SURTIDOR', 'CGNES': 'SURTIDOR_GNV'}
ASFI_OFFICE_FAMILY_BY_ENTITY_TYPE = {1: 'BANCO_MULTIPLE', 3: 'COOPERATIVA_FINANCIERA', 10: 'BANCO_DESARROLLO_PRODUCTIVO',
                                     27: 'INSTITUCION_FINANCIERA_DESARROLLO', 74: 'BANCO_PYME',
                                     75: 'ENTIDAD_FINANCIERA_VIVIENDA', 9: 'CASA_CAMBIO', 55: 'REMESAS_PAGOS'}


def official(deliveries: Path) -> None:
    delivery = deliveries / 'oficiales'
    files = [f'{name}/{name}.ndjson.gz' for name in OFFICES] + [
        'anh_operadores/anh_operadores.ndjson.gz', 'asfi_puntos_atencion/asfi_puntos_atencion.ndjson.gz']
    manifest = verify(delivery, files)
    b = Builder('bolivia-official-2610-poi')
    names = municipality_names()
    upstream = set()

    for source, (publisher, family) in OFFICES.items():
        for row in rows(delivery / f'{source}/{source}.ndjson.gz'):
            if not in_bolivia(row['lat'], row['lon']):
                b.dropped['sin_coordenada'] += 1
                continue
            digest = hashlib.sha1(f"{source}:{row['source_id']}".encode()).hexdigest()[:24]
            place_id = f'estado:{source}:{digest}'
            ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
            if not ok:
                continue
            name = row['name'] if source in ('lapaz_mercados', 'naabol', 'entel_multicentros') \
                else f"{publisher} - {row['name']}"
            upstream.add(row['source_url'])
            b.place(
                family=family, placeId=place_id, publisherRecordId=str(row['source_id'])[:200], publisher=publisher,
                name=text(name, 300), locality=text(row.get('municipality'), 160) if row.get('municipality') else None,
                department=text(row.get('department'), 80), address=text(row.get('address'), 300),
                latitude=row['lat'], longitude=row['lon'], genericFamily=False,
                classificationMethod='canal_declarado_por_la_entidad_en_su_propio_directorio',
                categoryKey=text(row['category_raw'], 120),
                positionMethod='coordenada_publicada_por_la_entidad_no_entrada_verificada',
                dataLevel='CONTACTO_Y_DIRECCION_PUBLICADOS',
                websites=[row['website']] if row.get('website') and 4 <= len(row['website']) <= 2000 else [],
                warnings=['directorio_de_la_propia_entidad'], sourceDatasetUrl=text(row['source_url'], 400),
                snapshotTakenAt=row['retrieved_at'],
                sourceTags=tags({'fuente': source, 'categoria': row['category_raw'],
                                 'actualizado': row.get('source_updated_at')}),
                openingHours=text(row.get('hours'), 400), resemblesHeldPlace=resembles,
                licence='Informacion publica de la entidad, sin licencia abierta declarada',
            )

    for row in rows(delivery / 'anh_operadores/anh_operadores.ndjson.gz'):
        code = row['source_id'].split(':', 1)[1]
        kind = re.sub(r'\d+$', '', code.split('-')[-1]) if code.startswith('ANH') else None
        if kind not in ANH_STATION_FAMILY:
            b.dropped['anh_no_es_estacion'] += 1
            continue
        if not in_bolivia(row['lat'], row['lon']):
            b.dropped['sin_coordenada'] += 1
            continue
        place_id = f'anh:estacion:{code}'
        ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
        if not ok:
            continue
        upstream.add(row['source_url'])
        raw = row.get('raw') or {}
        b.place(
            family=ANH_STATION_FAMILY[kind], placeId=place_id, publisherRecordId=code, publisher='ANH',
            name=text(row['name'], 300), department=text(row.get('department'), 80),
            address=text(row.get('address'), 300), latitude=row['lat'], longitude=row['lon'], genericFamily=False,
            classificationMethod='actividad_declarada_por_el_regulador_en_su_registro',
            categoryKey=text(row['category_raw'], 120),
            positionMethod='coordenada_publicada_por_el_regulador_no_entrada_verificada',
            dataLevel='REGISTRO_DEL_REGULADOR_DIRECCION_DECLARADA',
            warnings=['licencia_del_regulador_no_verifica_estacion_abierta'],
            sourceDatasetUrl=text(row['source_url'], 400), snapshotTakenAt=row['retrieved_at'],
            sourceTags=tags({'actividad': row['category_raw'], 'licencia': raw.get('licencia'),
                             'productos': raw.get('productos')}),
            resemblesHeldPlace=resembles,
            licence='lista publica de operadores de la ANH; redistribucion no verificada',
        )

    for row in rows(delivery / 'asfi_puntos_atencion/asfi_puntos_atencion.ndjson.gz'):
        raw = row.get('raw') or {}
        if not raw.get('estado', True):
            b.dropped['asfi_punto_inactivo'] += 1
            continue
        if not in_bolivia(row['lat'], row['lon']):
            b.dropped['sin_coordenada'] += 1
            continue
        group = (raw.get('cgrupo') or '').strip()
        if group == 'CA':
            family = 'CAJERO_ATM'
        elif group == 'OE' and not folded(row['name']).startswith(folded(raw.get('entidad'))[:12]):
            # «Oficina externa» con nombre de comercio: un corresponsal, como en `bolivia-asfi-poi`.
            family = 'CORRESPONSAL_FINANCIERO'
        else:
            family = ASFI_OFFICE_FAMILY_BY_ENTITY_TYPE.get(raw.get('centidadTipo'), 'OV_FINANCIAL_SERVICE')
        place_id = f"asfi:paf:{row['source_id']}"
        ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
        if not ok:
            continue
        upstream.add(row['source_url'])
        b.place(
            family=family, placeId=place_id, publisherRecordId=str(row['source_id']), publisher='ASFI',
            name=text(row['name'], 300), department=text(row.get('department'), 80),
            address=text(row.get('address'), 300), latitude=row['lat'], longitude=row['lon'],
            classificationMethod='actividad_declarada_por_el_regulador_en_su_registro',
            categoryKey=text(row['category_raw'], 120),
            positionMethod='coordenada_publicada_por_el_regulador_no_entrada_verificada',
            dataLevel='REGISTRO_DEL_REGULADOR_DIRECCION_DECLARADA',
            warnings=['punto_nuevo_en_la_api_de_la_asfi_2026_10_27'],
            sourceDatasetUrl=text(row['source_url'], 400), snapshotTakenAt=row['retrieved_at'],
            sourceTags=tags({'entidad': raw.get('entidad'), 'sigla': raw.get('tentidadSigla'),
                             'grupo': raw.get('desGrupo'), 'tipo': raw.get('tdescripcion'),
                             'modificado': raw.get('fechaModificacion')}),
            openingHours=text(row.get('hours'), 400), resemblesHeldPlace=resembles,
            licence='Informacion publica de la ASFI, sin licencia abierta declarada. Fuente: ASFI',
        )
    b.write('official-2610-poi', {
        'publishers': sorted({p['publisher'] for p in b.places}), 'release': '2026-10-27',
        'extractionDate': '2026-10-27', 'deliverySha256': manifest,
        'deliveryReportSha256': sha256(delivery / 'anh_operadores/anh_operadores.ndjson.gz'),
        'deliveryUri': 'https://github.com/PabloArauzCaballero/EcomicDataCenter/tree/datos/2026-10-27-oficiales',
        'upstreamDatasets': sorted(u for u in upstream if u)[:40] or ['https://www.anh.gob.bo/']})
