"""Entregas 4, 5 y 7 del barrido: Yango Deli y páginas públicas de Facebook."""

from __future__ import annotations

import hashlib
from pathlib import Path
from health_sources import folded

from oct27_common import Builder, generic_name, in_bolivia, rows, sha256, tags, text, verify, without_phones


# ----------------------------------------------------------------------------- 4. Yango Deli

YANGO_FILE = 'yango.ndjson.gz'
YANGO_URI = 'https://food.yango.com/api/v2/catalog'
YANGO_CUISINE = [  # la primera cocina que nombra decide; si ninguna, restaurante
    ('HELADO', 'HELADERIA'), ('SALTENA', 'SALTENERIA'), ('PANADERIA', 'PANADERIA_PASTELERIA'),
    ('POSTRES', 'PANADERIA_PASTELERIA'), ('CAFE', 'CAFE'), ('COMIDA RAPIDA', 'COMIDA_RAPIDA'),
    ('HAMBURGUESAS', 'COMIDA_RAPIDA'), ('PIZZA', 'COMIDA_RAPIDA'), ('POLLO', 'COMIDA_RAPIDA'),
    ('SANDWICHES', 'COMIDA_RAPIDA'), ('SHAWARMA', 'COMIDA_RAPIDA'),
]
YANGO_SHOP = [('FLORES', 'FLORERIA'), ('ALCOHOL', 'BEBIDAS'), ('BEBIDAS', 'BEBIDAS'), ('VIVERES', 'MINIMARKET'),
              ('FARMACIA', 'FARMACIA')]


def yango(deliveries: Path) -> None:
    delivery = deliveries / 'delivery'
    manifest = verify(delivery, [YANGO_FILE])
    b = Builder('bolivia-yango-poi')
    for row in rows(delivery / YANGO_FILE):
        if not in_bolivia(row['lat'], row['lon']):
            b.dropped['sin_coordenada'] += 1
            continue
        business, _, cuisines = (row['category_raw'] or '').partition(';')
        plain = folded(cuisines)
        table = YANGO_SHOP if business.strip() == 'shop' else YANGO_CUISINE
        found = sorted((plain.find(word), fam) for word, fam in table if word in plain)
        family = found[0][1] if found else ('MINIMARKET' if business.strip() == 'shop' else 'RESTAURANTE')
        if business.strip() == 'shop' and not found:
            b.dropped['tienda_sin_rubro'] += 1
            continue
        place_id = f"yango:{row['source_id']}"
        ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
        if not ok:
            continue
        raw = row.get('raw') or {}
        b.place(
            family=family, placeId=place_id, publisherRecordId=str(row['source_id']), publisher='Yango Deli',
            name=text(row['name'], 300), locality=text(row.get('municipality'), 160),
            department=text(row.get('department'), 80), latitude=row['lat'], longitude=row['lon'],
            # La dirección de Yango es la calle del local, sin número; el resto del pie de página es del
            # vendedor legal (una persona en muchos casos) y no viaja.
            address=text((row.get('address') or '').split(',', 1)[-1], 300), genericFamily=False,
            classificationMethod='categoria_de_la_plataforma_a_familia_existente_por_tabla_escrita',
            categoryKey=text(row['category_raw'], 120),
            positionMethod='coordenada_publicada_por_un_directorio_privado_no_entrada_verificada',
            dataLevel='DIRECTORIO_PRIVADO_DIRECCION_DECLARADA',
            warnings=['catalogo_de_delivery_no_confirma_local_a_la_calle'],
            sourceDatasetUrl=YANGO_URI, sourceRecordUrl=f"https://food.yango.com/restaurant/{raw.get('slug')}"
            if raw.get('slug') else None, snapshotTakenAt=row['retrieved_at'],
            sourceTags=tags({'categoria': row['category_raw'], 'cadena': row.get('chain'),
                             'calificacion': row.get('rating'), 'resenas': row.get('reviews')}),
            openingHours=text(row.get('hours'), 400), resemblesHeldPlace=resembles,
            licence='Catalogo publico de Yango Deli, sin licencia abierta declarada',
        )
    b.write('yango-poi', {
        'publishers': ['Yango Deli'], 'release': '2026-10-27', 'extractionDate': '2026-10-27',
        'deliverySha256': sha256(delivery / YANGO_FILE), 'deliveryReportSha256': manifest,
        'deliveryUri': YANGO_URI, 'upstreamDatasets': [YANGO_URI]})


# ----------------------------------------------------------------------------- 5. Facebook

FACEBOOK_FILES = [('facebook-lapaz', 'facebook-lapaz.ndjson.gz'),
                  ('facebook-santacruz', 'facebook-santacruz.ndjson.gz'),
                  ('facebook-resto', 'facebook-resto.ndjson.gz')]
# La categoría que el dueño eligió para su página (primer segmento), a una familia del catálogo.
# Lo que no está aquí —«Negocio local», «Producto/servicio», «Emprendedor(a)», «Comunidad»,
# creadores, blogs, figuras públicas— no dice qué hay en el local, o es una persona: no entra.
FACEBOOK_FAMILY = {
    'RESTAURANTE': 'RESTAURANTE', 'RESTAURANTE FAMILIAR': 'RESTAURANTE', 'RESTAURANTE DE CARNES': 'RESTAURANTE',
    'RESTAURANTE DE CARNES ASADAS': 'RESTAURANTE', 'RESTAURANTE DE MARISCOS': 'RESTAURANTE',
    'RESTAURANTE BOLIVIANO': 'RESTAURANTE', 'RESTAURANTE PERUANO': 'RESTAURANTE', 'RESTAURANTE ITALIANO': 'RESTAURANTE',
    'RESTAURANTE DE COMIDA SALUDABLE': 'RESTAURANTE', 'RESTAURANTE DE SUSHI': 'RESTAURANTE',
    'RESTAURANTE MEXICANO': 'RESTAURANTE', 'RESTAURANTE CHINO': 'RESTAURANTE', 'RESTAURANTE JAPONES': 'RESTAURANTE',
    'RESTAURANTE TEX MEX': 'RESTAURANTE', 'RESTAURANTE LATINOAMERICANO': 'RESTAURANTE',
    'RESTAURANTE BRASILENO': 'RESTAURANTE', 'RESTAURANTE INDIO': 'RESTAURANTE', 'RESTAURANTE SUIZO': 'RESTAURANTE',
    'RESTAURANTE VEGETARIANO VEGANO': 'RESTAURANTE', 'RESTAURANTE DE DESAYUNO Y BRUNCH': 'CAFE',
    'RESTAURANTE DE COMIDA RAPIDA': 'COMIDA_RAPIDA', 'RESTAURANTE DE HAMBURGUESAS': 'COMIDA_RAPIDA',
    'PIZZERIA': 'COMIDA_RAPIDA', 'PUESTO DE COMIDA': 'COMIDA_RAPIDA', 'FOOD TRUCK': 'COMIDA_RAPIDA',
    'BAR GRILL': 'BAR_PUB', 'PUB': 'BAR_PUB', 'GASTROPUB': 'BAR_PUB', 'BAR': 'BAR_PUB', 'KARAOKE': 'BAR_PUB',
    'DISCOTECA Y CLUB NOCTURNO': 'DISCOTECA_NIGHTCLUB', 'HELADERIA': 'HELADERIA', 'CAFETERIA': 'CAFE',
    'TIENDA DE CAFE': 'CAFE', 'SALON DE TE': 'CAFE', 'PANADERIA': 'PANADERIA_PASTELERIA',
    'PASTELERIA': 'PANADERIA_PASTELERIA', 'TIENDA DE POSTRES': 'PANADERIA_PASTELERIA',
    'PANADERIA AL POR MAYOR': 'PANADERIA_PASTELERIA', 'CHOCOLATERIA': 'PANADERIA_PASTELERIA',
    'CARNICERIA': 'CARNICERIA', 'FARMACIA': 'FARMACIA', 'PRODUCTOS FARMACEUTICOS': 'FARMACIA',
    'VETERINARIO': 'VETERINARIA', 'TIENDA DE MASCOTAS': 'TIENDA_MASCOTAS', 'ARTICULOS PARA MASCOTAS': 'TIENDA_MASCOTAS',
    'PELUQUERIA': 'PELUQUERIA', 'BARBERIA': 'BARBERIA', 'SALON DE BELLEZA': 'SALON_BELLEZA',
    'SALON DE UNAS': 'UNAS_ESTETICA', 'SPA': 'SPA_MASAJE', 'SERVICIO DE MASAJES': 'SPA_MASAJE',
    'TIENDA DE COSMETICOS': 'COSMETICOS_PERFUMERIA', 'GIMNASIO CENTRO DE FITNESS': 'GIMNASIO',
    'CENTRO DE GIMNASIA': 'GIMNASIO', 'LABORATORIO MEDICO': 'LABORATORIO_CLINICO', 'HOSPITAL': 'HOSPITAL',
    'CENTRO MEDICO': 'CONSULTORIO_MEDICO', 'ODONTOLOGO': 'CONSULTORIO_ODONTOLOGICO',
    'DENTISTA Y CONSULTORIO DENTAL': 'CONSULTORIO_ODONTOLOGICO', 'FISIOTERAPEUTA': 'FISIOTERAPIA_REHABILITACION',
    'PSICOLOGO': 'PSICOLOGIA_SALUD_MENTAL', 'OPTICA': 'OPTICA', 'OPTICO': 'OPTICA', 'FERRETERIA': 'FERRETERIA',
    'MATERIALES DE CONSTRUCCION': 'MATERIALES_CONSTRUCCION',
    'TIENDA DE MATERIALES PARA LA CONSTRUCCION': 'MATERIALES_CONSTRUCCION', 'EMPRESA DE CONSTRUCCION': 'CONSTRUCTORA',
    'TIENDA DE ROPA': 'ROPA_MODA', 'TIENDA DE ROPA PARA MUJERES': 'ROPA_MODA', 'TIENDA DE ROPA PARA HOMBRES': 'ROPA_MODA',
    'TIENDA DE ROPA INFANTIL Y PARA BEBES': 'ROPA_MODA', 'BOUTIQUE': 'ROPA_MODA', 'ZAPATERIA': 'CALZADOS',
    'SUPERMERCADO': 'SUPERMERCADO', 'TIENDA DE COMESTIBLES': 'MINIMARKET', 'TIENDA DE ALIMENTOS NATURALES': 'MINIMARKET',
    'TIENDA DE COMESTIBLES Y ESPECIALIDADES': 'MINIMARKET', 'LIBRERIA': 'LIBRERIA', 'HOTEL': 'HOTEL',
    'COMPLEJO HOTELERO': 'HOTEL', 'ALOJAMIENTO HOTEL': 'HOTEL', 'HOSTAL': 'HOSTAL_HOSTEL',
    'AGENCIA DE VIAJES': 'AGENCIA_VIAJES', 'AGENCIA DE TURISMO': 'OPERADOR_TURISMO',
    'TALLER DE REPARACION DE AUTOMOVILES': 'TALLER_MECANICO', 'SERVICIO AUTOMOTOR': 'TALLER_MECANICO',
    'LAVADO DE AUTOMOVILES': 'LAVADERO_AUTOS', 'TIENDA DE AUTOPARTES': 'REPUESTOS_AUTOS',
    'TIENDA DE REPUESTOS DE AUTOMOVILES': 'REPUESTOS_AUTOS', 'VENDEDOR DE NEUMATICOS Y TALLER DE REPARACION': 'LLANTERIA',
    'ELECTRODOMESTICOS': 'ELECTRODOMESTICOS', 'TIENDA DE COMPUTACION': 'COMPUTACION',
    'TIENDA DE TELEFONIA CELULAR': 'CELULARES_TELEFONIA', 'MUEBLERIA': 'MUEBLES_HOGAR', 'MUEBLES': 'MUEBLES_HOGAR',
    'TIENDA DE COLCHONES': 'MUEBLES_HOGAR', 'INMOBILIARIA': 'INMOBILIARIA', 'SERVICIO DE BIENES RAICES': 'INMOBILIARIA',
    'UNIVERSIDAD': 'UNIVERSIDAD', 'COLEGIO UNIVERSITARIO': 'UNIVERSIDAD', 'ESCUELA DE IDIOMAS': 'ACADEMIA_IDIOMAS',
    'GUARDERIA': 'GUARDERIA', 'BICICLETERIA': 'BICICLETAS_TIENDA', 'TIENDA DE BICICLETAS DE MONTANA': 'BICICLETAS_TIENDA',
    'SERVICIO DE IMPRESION': 'IMPRENTA_FOTOCOPIAS', 'AGENCIA DE PUBLICIDAD': 'PUBLICIDAD_MARKETING',
    'SERVICIO DE CATERING': 'CATERING', 'SALA DE EVENTOS Y ESPECTACULOS': 'CENTRO_EVENTOS', 'CENTRO COMERCIAL': 'CENTRO_COMERCIAL',
    'EMISORA DE RADIO': 'MEDIOS_COMUNICACION', 'CANAL DE TELEVISION': 'MEDIOS_COMUNICACION',
    'CENTRO CULTURAL': 'CENTRO_CULTURAL', 'CERRAJERO': 'CERRAJERIA', 'FLORISTA': 'FLORERIA', 'JUGUETERIA': 'JUGUETERIA',
    'JOYERIA Y RELOJERIA': 'JOYERIA_RELOJERIA', 'VENDEDOR DE JOYAS': 'JOYERIA_RELOJERIA', 'CINE': 'CINE',
    'BIBLIOTECA': 'BIBLIOTECA', 'MUSEO DE ARTE': 'MUSEO', 'ESTUDIO DE TATUAJES Y PIERCINGS': 'TATUAJE_PIERCING',
    'ESCUELA DE MANEJO': 'AUTOESCUELA', 'CONCESIONARIA': 'CONCESIONARIO_AUTOS', 'CORREDOR DE SEGUROS': 'CORREDOR_SEGUROS',
    'VINOS LICORES': 'BEBIDAS', 'PESCADERIA': 'CARNICERIA', 'TIENDA DEPARTAMENTAL': 'TIENDA_DEPARTAMENTOS',
    'GARAJE ESTACIONAMIENTO': 'ESTACIONAMIENTO', 'FABRICA DE CERVEZA': 'CERVECERIA_PLANTA',
}
FACEBOOK_STALE_BEFORE = '2024'


def facebook(deliveries: Path, directory: str = 'bolivia-facebook-poi', files=FACEBOOK_FILES,
             release: str = '2026-10-28', delivery_uri: str = 'datos/2026-10-27-facebook-lapaz') -> None:
    b = Builder(directory)
    manifests = []
    for folder, name in files:
        delivery = deliveries / folder
        manifests.append(verify(delivery, [name]))
        for row in rows(delivery / name):
            if row.get('status') not in (None, 'OK'):
                b.dropped['pagina_no_disponible'] += 1
                continue
            if not in_bolivia(row['lat'], row['lon']):
                b.dropped['sin_coordenada'] += 1
                continue
            category = (row.get('category_raw') or '').split('·')[0].strip()
            family = FACEBOOK_FAMILY.get(folded(category))
            if family is None:
                b.dropped['categoria_que_no_dice_el_rubro_o_es_persona'] += 1
                continue
            if generic_name(row['name']):
                b.dropped['nombre_es_solo_la_actividad'] += 1
                continue
            place_id = f"facebook:{row['source_id']}"
            ok, resembles = b.novel(place_id, row['name'], row['lon'], row['lat'])
            if not ok:
                continue
            last = row.get('last_post_at') or row.get('source_updated_at') or ''
            stale = not last or last[:4] < FACEBOOK_STALE_BEFORE
            b.place(
                family=family, placeId=place_id, publisherRecordId=str(row['source_id']),
                publisher='Facebook (paginas publicas)', name=text(row['name'], 300),
                locality=text(row.get('municipality'), 160), department=text(row.get('department'), 80),
                address=text(without_phones(row.get('address')), 300), latitude=row['lat'], longitude=row['lon'], genericFamily=False,
                classificationMethod='categoria_de_la_plataforma_a_familia_existente_por_tabla_escrita',
                categoryKey=text(row['category_raw'], 120),
                positionMethod='coordenada_publicada_por_un_directorio_privado_no_entrada_verificada',
                dataLevel='DIRECTORIO_COLABORATIVO_SIN_ACTUALIZAR' if stale else 'DIRECTORIO_COLABORATIVO',
                websites=[row['website']] if row.get('website') and 4 <= len(row['website']) <= 2000 else [],
                socials=[row['source_url']] if row.get('source_url') and len(row['source_url']) <= 500 else [],
                warnings=['pagina_declarada_por_su_administrador_no_confirma_local_abierto']
                + ([f'sin_publicar_desde_antes_de_{FACEBOOK_STALE_BEFORE}'] if stale else []),
                sourceDatasetUrl='https://www.facebook.com/', sourceRecordUrl=text(row.get('source_url'), 400),
                snapshotTakenAt=row['retrieved_at'].replace('.000Z', 'Z') if row.get('retrieved_at') else None,
                sourceTags=tags({'categoriaFacebook': row.get('category_raw'), 'seguidores': row.get('followers'),
                                 'ultimaPublicacion': row.get('last_post_at')}),
                resemblesHeldPlace=resembles,
                licence='Pagina publica de Facebook, sin licencia abierta declarada',
            )
    b.write(directory.removeprefix('bolivia-'), {
        'publishers': ['Facebook (paginas publicas)'], 'release': release, 'extractionDate': release,
        'deliverySha256': hashlib.sha256(''.join(manifests).encode()).hexdigest(),
        'deliveryReportSha256': manifests[0],
        'deliveryUri': f'https://github.com/PabloArauzCaballero/EcomicDataCenter/tree/{delivery_uri}',
        'upstreamDatasets': ['https://www.facebook.com/']})


def facebook_nacional(deliveries: Path) -> None:
    """El lector nacional (2026-10-29 en adelante), con las mismas reglas que `facebook`.

    Lee los enlaces a Facebook que Overture publica para cada lugar y los descubiertos sin leer
    del 27-oct, una página por vez y sin sesión. Su entrega ya viene sin teléfonos y solo con las
    categorías de `FACEBOOK_FAMILY`; vive en `deliveries/2026-10-30`, junto a las del 27-oct.
    """
    facebook(deliveries.parent / '2026-10-30', 'bolivia-facebook-nacional-poi',
             [('facebook-nacional', 'facebook-nacional.ndjson.gz')], '2026-10-30',
             'datos/2026-10-30-facebook-nacional')
