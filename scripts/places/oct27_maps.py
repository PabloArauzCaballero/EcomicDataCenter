"""Entregas 1 y 2 del barrido: Overture y OpenStreetMap."""

from __future__ import annotations

import collections
import json
import re
from pathlib import Path

from oct27_common import Builder, NOT_A_VOTE, generic_name, rows, sha256, tags, text, verify


# ----------------------------------------------------------------------------- 1. Overture

OVERTURE_RELEASE = '2026-10-21.0'
OVERTURE_URI = f's3://overturemaps-us-west-2/release/{OVERTURE_RELEASE}/theme=places/type=place/'
OVERTURE_FILE = 'overture-places-bolivia-2026-10-21.0.ndjson.gz'
DROPPED_CATEGORIES = {'historic_site'}  # en Bolivia son sobre todo condominios y edificios
# Donde el voto del corpus se equivoca a la vista: un consultorio no es un centro de imágenes.
OVERTURE_WRITTEN = {'doctors_office': 'CONSULTORIO_MEDICO'}


def overture(deliveries: Path) -> None:
    delivery = deliveries / 'overture'
    manifest = verify(delivery, [OVERTURE_FILE])
    b = Builder('bolivia-overture-2610-poi')
    votes: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for row in rows(delivery / OVERTURE_FILE):
        family = b.held.ids.get(f"overture:{row['source_id']}")
        if family and row['category_raw'] and family not in NOT_A_VOTE:
            votes[row['category_raw']][family] += 1

    def family_for(category: str, hierarchy: list[str]) -> tuple[str | None, bool]:
        if category in OVERTURE_WRITTEN:
            return OVERTURE_WRITTEN[category], False
        for depth, key in enumerate([category, *reversed(hierarchy[:-1])]):
            if key in votes:
                return votes[key].most_common(1)[0][0], depth > 0
            if f'OV_{key.upper()}' in b.catalogue:
                return f'OV_{key.upper()}', depth > 0
        return None, False

    for row in rows(delivery / OVERTURE_FILE):
        if (row.get('compare_prev') or {}).get('status') != 'nuevo':
            continue
        b.dropped['nuevos_frente_a_2026_09_23'] += 1
        confidence = row['confidence'] or 0
        category = row['category_raw']
        hierarchy = row.get('category_hierarchy') or []
        if confidence < 0.3:
            b.dropped['confianza_menor_a_0_3'] += 1
            continue
        if not category:
            b.dropped['sin_categoria_nativa'] += 1
            continue
        if category in DROPPED_CATEGORIES or (hierarchy and hierarchy[0] == 'geographic_entities'):
            b.dropped['no_es_un_establecimiento'] += 1
            continue
        if generic_name(row['name']):
            b.dropped['nombre_es_solo_la_actividad'] += 1
            continue
        family, from_parent = family_for(category, hierarchy)
        if family is None:
            b.dropped['categoria_sin_familia'] += 1
            continue
        place_id = f"overture:{row['source_id']}"
        ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
        if not ok:
            continue
        b.place(
            family=family, placeId=place_id, publisherRecordId=row['source_id'],
            publisher='Overture Maps Foundation', name=text(row['name'], 300), locality=text(row['locality'], 160),
            address=text(row['address'], 300), latitude=row['lat'], longitude=row['lon'],
            genericFamily=from_parent or family.startswith('OV_'),
            classificationMethod='categoria_overture_por_familia_ya_asignada_en_el_corpus',
            categoryKey=category[:120], taxonomyHierarchy=[h[:120] for h in hierarchy][:6],
            basicCategory=text(row.get('basic_category'), 120), confidence=round(confidence, 4),
            dataLevel='B_REGISTRO_CARTOGRAFICO',
            websites=[w for w in (row.get('websites') or []) if 4 <= len(w) <= 2000][:5],
            socials=[s for s in (row.get('socials') or []) if 4 <= len(s) <= 500][:5],
            warnings=['nuevo_en_overture_2026_10_21',
                      'confianza_overture_baja_0_3_a_0_5' if confidence < 0.5
                      else 'confianza_overture_entre_0_5_y_0_6' if confidence < 0.6
                      else 'confianza_overture_0_6_o_mas'],
            sourceDatasetUrl=OVERTURE_URI, snapshotTakenAt=row['retrieved_at'],
            sourceTags=tags({'taxonomyPrimary': category, 'basicCategory': row.get('basic_category'),
                             'brand': row.get('brand_name'), 'actualizado': row.get('source_updated_at'),
                             'fuentes': ','.join(row.get('source_datasets') or [])}),
            resemblesHeldPlace=resembles, licence='CDLA-Permissive-2.0',
        )
    b.write('overture-2610-poi', {
        'publishers': ['Overture Maps Foundation'], 'release': OVERTURE_RELEASE, 'extractionDate': '2026-10-27',
        'deliverySha256': sha256(delivery / OVERTURE_FILE), 'deliveryReportSha256': manifest,
        'deliveryUri': OVERTURE_URI, 'upstreamDatasets': [OVERTURE_URI]})


# ----------------------------------------------------------------------------- 2. OpenStreetMap

OSM_FILE = 'osm-places-000.ndjson.gz'
OSM_URI = 'https://download.geofabrik.de/south-america/bolivia-latest.osm.pbf'
OSM_SNAPSHOT = '2026-10-26T21:24:46Z'
OSM_VOTE_MIN, OSM_VOTE_SHARE = 5, 0.6
# Lo que tiene un registro oficial que manda (ASFI cajeros y agencias, SIE colegios), y lo
# que no es un establecimiento aunque tenga nombre.
OSM_SKIP_KEYS = {'building', 'public_transport', 'highway', 'man_made'}
OSM_SKIP_TAGS = {'amenity=atm', 'amenity=bank', 'amenity=school', 'amenity=bureau_de_change',
                 'amenity=bench', 'amenity=parking_space', 'amenity=toilets', 'amenity=waste_disposal',
                 'amenity=shelter', 'amenity=grave_yard', 'tourism=attraction', 'tourism=viewpoint',
                 'tourism=artwork', 'tourism=information', 'leisure=garden', 'leisure=pitch'}


def osm(deliveries: Path) -> None:
    delivery = deliveries / 'osm'
    manifest = verify(delivery, [OSM_FILE])
    b = Builder('bolivia-osm-2610-poi')
    votes: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for row in rows(delivery / OSM_FILE):
        family = b.held.ids.get(f"osm:{row['source_id'].replace('/', ':')}")
        if family and family not in NOT_A_VOTE:
            votes[row['category_raw']][family] += 1
    decided = {}
    for tag, counter in votes.items():
        family, count = counter.most_common(1)[0]
        total = sum(counter.values())
        if total >= OSM_VOTE_MIN and count / total >= OSM_VOTE_SHARE and family in b.catalogue:
            decided[tag] = family

    for row in rows(delivery / OSM_FILE):
        place_id = f"osm:{row['source_id'].replace('/', ':')}"
        if place_id in b.held.ids:
            b.dropped['ya_estaba_por_identificador'] += 1
            continue
        tag = row['category_raw']
        if tag.split('=')[0] in OSM_SKIP_KEYS or tag in OSM_SKIP_TAGS:
            b.dropped['etiqueta_fuera_de_la_carga'] += 1
            continue
        if tag not in decided:
            b.dropped['etiqueta_sin_familia_clara_en_el_corpus'] += 1
            continue
        if generic_name(row['name']):
            b.dropped['nombre_es_solo_la_actividad'] += 1
            continue
        ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
        if not ok:
            continue
        raw_tags = (row.get('raw') or {}).get('tags') or {}
        safe = {k: v for k, v in raw_tags.items()
                if not re.match(r'^(phone|mobile|fax|email|contact:(phone|mobile|email|fax|whatsapp))', k)}
        b.place(
            family=decided[tag], placeId=place_id, publisherRecordId=str(row['osm_id']),
            publisher='OpenStreetMap contributors', name=text(row['name'], 300),
            locality=text(row.get('addr_city'), 160),
            # La calle inferida (la más cercana a < 50 m) no es una dirección declarada.
            address=None if row.get('address_inferred') else text(row.get('address'), 300),
            latitude=row['lat'], longitude=row['lon'], genericFamily=decided[tag].startswith('OV_'),
            classificationMethod='etiqueta_osm_por_familia_ya_asignada_en_el_corpus', categoryKey=tag[:120],
            positionMethod='nodo_osm_original' if row['osm_type'] == 'node' else 'centro_bbox_objeto_osm_no_es_entrada',
            dataLevel='NOMBRE_ACTIVIDAD_Y_COORDENADAS',
            websites=[row['website']] if row.get('website') and 4 <= len(row['website']) <= 2000 else [],
            warnings=['etiqueta_osm_a_familia_por_voto_del_corpus'],
            sourceDatasetUrl=OSM_URI, sourceRecordUrl=row['source_url'], snapshotTakenAt=OSM_SNAPSHOT,
            sourceTags=tags(safe), openingHours=text(row.get('hours'), 400), resemblesHeldPlace=resembles,
            licence='ODbL-1.0',
        )
    b.write('osm-2610-poi', {
        'publishers': ['OpenStreetMap contributors'], 'release': '2026-10-26', 'extractionDate': '2026-10-27',
        'deliverySha256': sha256(delivery / OSM_FILE), 'deliveryReportSha256': manifest,
        'deliveryUri': OSM_URI, 'upstreamDatasets': [OSM_URI]})
    print(json.dumps({'etiquetas_con_familia': len(decided)}))
