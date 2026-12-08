"""Los archivos revisados de la foto de transporte carretero y su huella."""

from __future__ import annotations

import hashlib
from pathlib import Path
import re
import unicodedata


RETRIEVED_AT = '2026-10-03T00:00:00Z'
INE_PAGE = 'https://www.ine.gob.bo/index.php/estadisticas-economicas/transportes/parque-automotor-cuadros-estadisticos/'

FILES = {
    'FLEET_DEPARTMENT_SERVICE': (
        'fleet-department-service.xlsx', 'Instituto Nacional de Estadística / RUAT',
        'Bolivia parque automotor según departamento y tipo de servicio, 2003–2025',
        'https://nube.ine.gob.bo/index.php/s/w8kgTAQaj0mkXrz/download', 'LOADED', None,
    ),
    'FLEET_SERVICE_CLASS': (
        'fleet-service-class.xlsx', 'Instituto Nacional de Estadística / RUAT',
        'Bolivia parque automotor por tipo de servicio y clase, 2003–2025',
        'https://nube.ine.gob.bo/index.php/s/3719r540c6SBqi1/download', 'LOADED', None,
    ),
    'FLEET_CAPACITY': (
        'fleet-capacity.xlsx', 'Instituto Nacional de Estadística / RUAT',
        'Bolivia parque automotor por servicio, clase y capacidad, 2003–2025',
        'https://nube.ine.gob.bo/index.php/s/F1KAkKLlf8XzrGn/download', 'LOADED', None,
    ),
    'FLEET_MODEL': (
        'fleet-model.xlsx', 'Instituto Nacional de Estadística / RUAT',
        'Bolivia parque automotor por servicio, clase y modelo, 2003–2025',
        'https://nube.ine.gob.bo/index.php/s/jlXVWWo0rtDU3kB/download',
        'EMPTY_OFFICIAL_WORKBOOK', 'El libro descargado no contiene celdas de datos.',
    ),
    'FLEET_CYLINDER': (
        'fleet-cylinder.xlsx', 'Instituto Nacional de Estadística / RUAT',
        'Bolivia parque automotor por servicio, clase y cilindrada, 2003–2025',
        'https://nube.ine.gob.bo/index.php/s/klGBNQVYvPYbMOK/download',
        'EMPTY_OFFICIAL_WORKBOOK', 'El libro descargado no contiene celdas de datos.',
    ),
    'GNV_QUARTER': (
        'gnv-quarter.xlsx', 'Instituto Nacional de Estadística / EEC-GNV',
        'Conversiones a GNV por año, trimestre y departamento, 2010–2025',
        'https://nube.ine.gob.bo/index.php/s/wmW5MXJJdTBtme0/download', 'LOADED', None,
    ),
    'GNV_TYPE': (
        'gnv-type.xlsx', 'Instituto Nacional de Estadística / EEC-GNV',
        'Conversiones a GNV por departamento y tipo de vehículo, 2017–2025',
        'https://nube.ine.gob.bo/index.php/s/HwaJ6hXpYmfmgTN/download', 'LOADED', None,
    ),
    'GNV_REQUAL_QUARTER': (
        'gnv-requalification-quarter.xlsx', 'Instituto Nacional de Estadística / EEC-GNV',
        'Recalificaciones de cilindros GNV por año, trimestre y departamento, 2011–2025',
        'https://nube.ine.gob.bo/index.php/s/MCE8FHTGVukGg8g/download', 'LOADED', None,
    ),
    'GNV_REQUAL_TYPE': (
        'gnv-requalification-type.xlsx', 'Instituto Nacional de Estadística / EEC-GNV',
        'Recalificaciones de cilindros GNV por departamento y tipo, 2017–2025',
        'https://nube.ine.gob.bo/index.php/s/7QXSILj5eD6oinM/download', 'LOADED', None,
    ),
    'ATT_2013_ARCHIVE': (
        'att-2013-archive.html', 'Bolivia es Turismo (transcripción de ATT)',
        'Banda tarifaria de la resolución ATT-DJ-RA TR 0178/2013',
        'https://boliviaesturismo.com/tarifario-de-transporte-interdepartamental-y-local-en-bolivia/',
        'LOADED', 'La tarifa máxima se contrasta con el afiche oficial de la ATT.',
    ),
    'ATT_2013_PDF': (
        'att-2013-tariff.pdf', 'Autoridad de Regulación y Fiscalización de Telecomunicaciones y Transportes',
        'Afiche oficial de tarifas máximas de la resolución 0178/2013',
        'https://www.att.gob.bo/sites/default/files/archivos_portada/2021-08/Tarifario%20ATT%20T.%20Transporte.pdf',
        'REFERENCE_ONLY', 'El afiche oficial publica máximos; el archivo histórico aporta mínimos y máximos.',
    ),
    'ATT_2025_PDF': (
        'att-2025-tariff.pdf', 'Autoridad de Regulación y Fiscalización de Telecomunicaciones y Transportes',
        'Resolución ATT-DJ-RAR-TR LP 32/2025 y anexo tarifario',
        'https://www.att.gob.bo/sites/default/files/comunicados/2025-12/ATT-DJ-RAR-TR-LP-32-2025.pdf',
        'LOADED', None,
    ),
    'ATT_2025_ONLINE': (
        'att-2025-online.html', 'Autoridad de Regulación y Fiscalización de Telecomunicaciones y Transportes',
        'Tarifas Online: transporte terrestre interdepartamental',
        'https://tarifas.att.gob.bo/index.php/tarifaspizarra/tarifasRutasDepartamentalesTerrestre',
        'REFERENCE_ONLY', 'La página seguía mostrando la resolución 32/2025 al recuperar el snapshot.',
    ),
}


def fold(value: object) -> str:
    text = re.sub(r'⁽[^⁾]*⁾', '', str(value or '')).replace('-', ' ')
    text = unicodedata.normalize('NFD', text)
    text = ''.join(char for char in text if unicodedata.category(char) != 'Mn')
    return ' '.join(re.sub(r'[^A-Za-z0-9,]+', ' ', text).upper().split())


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sources(root: Path) -> list[dict]:
    output = []
    for key, (filename, publisher, title, url, status, note) in FILES.items():
        path = root / filename
        if not path.is_file(): raise FileNotFoundError(path)
        output.append({'key': key, 'publisher': publisher, 'title': title, 'url': url,
                       'sha256': digest(path), 'retrievedAt': RETRIEVED_AT,
                       'status': status, 'note': note})
    return output
