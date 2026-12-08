"""Lo común a las siembras del barrido del 2026-10-27 (`build_oct27_places_seeds.py`)."""

from __future__ import annotations

import collections
import gzip
import hashlib
import json
import re
from pathlib import Path
from health_sources import folded
from held_index import read_held, tokens


ROOT = Path(__file__).resolve().parents[2]
BOOT = ROOT / 'src' / 'database' / 'seeds' / 'boot'
CATALOGUE = Path(__file__).resolve().parent / 'catalogue' / 'bolivia-place-families.json'
MUNICIPALITIES = Path(__file__).resolve().parent / 'catalogue' / 'bolivia-municipalities.json'
PIECE = 1200
ORDER = ['bolivia-overture-2610-poi', 'bolivia-osm-2610-poi', 'bolivia-official-2610-poi',
         'bolivia-yango-poi', 'bolivia-facebook-poi', 'bolivia-geoportal-poi',
         'bolivia-facebook-nacional-poi', 'bolivia-gamlp-restaurant-poi']
TWIN_M = 50
NOT_A_VOTE = {'OTRA_ENTIDAD', 'OV_SERVICES_AND_BUSINESS', 'LUGAR_SIN_TAXONOMIA'}
GENERIC = {'RESTAURANTE', 'RESTAURANT', 'TIENDA', 'MERCADO', 'IGLESIA', 'PLAZA', 'CANCHA', 'OFICINA',
           'PARQUEO', 'PARADA', 'COLEGIO', 'ESCUELA', 'BANCO', 'CAFE', 'BAR', 'HOTEL', 'HOSTAL', 'PARQUE',
           'PELUQUERIA', 'TALLER', 'MECANICO', 'LAVADERO', 'PANADERIA', 'POLLERIA', 'PENSION', 'KIOSCO',
           'KIOSKO', 'CASA', 'DE', 'DEL', 'LA', 'EL', 'LOS', 'LAS', 'Y', 'EN', 'CENTRO', 'SALON', 'EVENTOS',
           'FERIA', 'ALMACEN', 'MINIMARKET', 'SUPERMERCADO', 'LIBRERIA', 'FARMACIA', 'FOTOCOPIAS',
           'INTERNET', 'GARAJE', 'GARAGE', 'UNIVERSIDAD', 'GIMNASIO', 'GYM', 'HOSPITAL', 'CLINICA',
           'CONSULTORIO', 'DENTAL', 'BOLIVIA', 'SANTA', 'CRUZ', 'PAZ', 'COCHABAMBA'}


# ----------------------------------------------------------------------------- comunes

def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def rows(path: Path):
    with gzip.open(path, 'rt', encoding='utf-8') as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


def verify(delivery: Path, files: list[str]) -> str:
    """Comprueba cada archivo contra el manifiesto de su entrega; devuelve el sha del manifiesto."""
    manifest = delivery / 'manifest.json'
    text = manifest.read_text('utf-8')
    for name in files:
        digest = sha256(delivery / name)
        if digest not in text:
            raise SystemExit(f'{delivery.name}/{name}: el sha256 {digest} no está en manifest.json')
    return sha256(manifest)


def catalogue() -> dict[str, dict]:
    return {row['code']: row for row in json.loads(CATALOGUE.read_text('utf-8'))['familias']}


def municipality_names() -> dict[str, str]:
    names = collections.defaultdict(set)
    for row in json.loads(MUNICIPALITIES.read_text('utf-8'))['municipalities']:
        names[folded(row['name'])].add(row['name'])
        names[folded(row['officialName'])].add(row['name'])
    # Seis nombres se repiten en dos departamentos: ahí decide el polígono.
    return {key: next(iter(value)) for key, value in names.items() if len(value) == 1}


def generic_name(name: str) -> bool:
    plain = folded(name)
    return not plain or set(plain.split()) <= GENERIC


def text(value, limit: int) -> str | None:
    value = re.sub(r'\s+', ' ', str(value or '')).strip()
    return value[:limit] or None


PHONE = re.compile(r'(?:\b(?:CEL|CELULAR|TEL|TELF|TELEFONO|WHATSAPP|WSP)\b\.?:?\s*)?'
                   r'(?:\(?\+?\s*5\s*[19]\s*[19]\s*\)?[\s-]*)?(?:\(?\d\)?[\s-]*)?\d{7,8}(?!\d)', re.IGNORECASE)


def without_phones(value) -> str | None:
    """La dirección sin los números de teléfono que a veces trae escritos, ni el relleno «S/N»."""
    if not value:
        return None
    value = PHONE.sub(' ', str(value))
    value = re.sub(r'(?:\s*S/N\b)+', ' S/N', value, flags=re.IGNORECASE)
    value = re.sub(r'(?:\s*S/N\s*)+$|[\s,;:-]+$', '', value.strip())
    return value.strip(' ,;:-') or None


def tags(values: dict) -> dict[str, str]:
    return {key: (value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))[:2000]
            for key, value in values.items() if value not in (None, '', [], {})}


def in_bolivia(lat, lon) -> bool:
    return lat is not None and lon is not None and -23 <= lat <= -9 and -70 <= lon <= -57


class Builder:
    """Lo común a las seis: el índice de lo guardado, la dedup y la escritura."""

    def __init__(self, directory: str) -> None:
        self.directory = directory
        self.catalogue = catalogue()
        self.held = read_held(BOOT, skip=ORDER[ORDER.index(directory):])
        self.dropped: collections.Counter = collections.Counter()
        self.places: list[dict] = []
        self.own: dict[tuple[int, int], list[tuple]] = collections.defaultdict(list)
        self.already: list[dict] = []

    def novel(self, place_id: str, name: str, lon: float, lat: float) -> tuple[bool, dict | None]:
        """Si el lugar no está ya guardado, y el parecido a marcar si lo hay."""
        if place_id in self.held.ids:
            self.dropped['ya_estaba_por_identificador'] += 1
            return False, None
        twin = self.held.twin(name, lon, lat)
        if twin:
            self.dropped['ya_estaba_por_nombre_y_distancia_150m'] += 1
            self.already.append({'placeId': place_id, 'nombre': name, 'guardado': twin[1][0],
                                 'metros': round(twin[0])})
            return False, None
        key = self.held.key(lon, lat)
        mine = tokens(name)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for other in self.own.get((key[0] + dx, key[1] + dy), ()):
                    if mine and mine == other[1] and abs(other[2] - lon) < 0.0006 and abs(other[3] - lat) < 0.0006:
                        self.dropped['repetido_dentro_de_la_entrega'] += 1
                        return False, None
        self.own[key].append((place_id, mine, lon, lat))
        return True, self.held.resembles(name, lon, lat)

    def place(self, **values) -> None:
        family = values.pop('family')
        entry = self.catalogue[family]
        base = {
            'placeId': None, 'publisherRecordId': None, 'publisher': None, 'name': None, 'locality': None,
            'department': None, 'address': None, 'latitude': None, 'longitude': None,
            'entityGroup': entry['group'], 'entityFamily': family, 'commercialRole': entry['commercial_role'],
            'isRegulated': bool(entry['is_regulated']),
            'officialValidationSource': entry['official_validation_source'],
            'validationPriority': 'HIGH' if entry['is_regulated'] else 'NORMAL',
            'genericFamily': family.startswith('OV_'), 'classificationMethod': None, 'categoryKey': None,
            'taxonomyHierarchy': [], 'basicCategory': None, 'confidence': None, 'positionMethod': None,
            'dataLevel': None, 'phones': [], 'emails': [], 'websites': [], 'socials': [], 'warnings': [],
            'sourceDatasetUrl': None, 'sourceRecordUrl': None, 'snapshotTakenAt': None, 'sourceTags': None,
            'openingHours': None, 'resemblesHeldPlace': None, 'licence': None, 'observationId': None,
        }
        base.update(values)
        base['latitude'] = round(base['latitude'], 7)
        base['longitude'] = round(base['longitude'], 7)
        base['observationId'] = base['observationId'] or base['placeId'][:80]
        self.places.append(base)

    def write(self, prefix: str, provenance: dict) -> None:
        out = BOOT / self.directory
        out.mkdir(parents=True, exist_ok=True)
        for old in out.glob('*.json'):
            old.unlink()
        self.places.sort(key=lambda place: place['placeId'])
        provenance = {**provenance, 'geofenceMethod': provenance.get('geofenceMethod', 'country_polygon'),
                      'countryCode': 'BO', 'catalogueFamilies': len(self.catalogue),
                      'licences': sorted({place['licence'] for place in self.places})}
        for index in range(0, len(self.places), PIECE):
            (out / f'{prefix}-{index // PIECE:03d}.json').write_text(
                json.dumps({'dataset': 'bolivia-national-poi-v3', 'provenance': provenance,
                            'places': self.places[index:index + PIECE]}, ensure_ascii=False, indent=1) + '\n',
                'utf-8', newline='\n')
        report = ROOT / 'artifacts' / f'{self.directory}-ya-guardados.json'
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps(self.already, ensure_ascii=False, indent=1) + '\n', 'utf-8', newline='\n')
        print(json.dumps({
            'carpeta': self.directory, 'lugares': len(self.places), 'descartados': dict(self.dropped),
            'parecidos_marcados': sum(1 for p in self.places if p['resemblesHeldPlace']),
            'familias': len({p['entityFamily'] for p in self.places}),
            'familias_top': collections.Counter(p['entityFamily'] for p in self.places).most_common(12),
        }, ensure_ascii=False))
