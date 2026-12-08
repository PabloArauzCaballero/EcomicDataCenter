#!/usr/bin/env python3
"""Build the traceable road-transport snapshot used by the observatory.

The INE workbooks are the source of registered-vehicle and GNV readings.  The
2013 fare table is an archived transcription of ATT resolution 0178/2013 and
the 2025 rows are the table exposed by ATT's current tariff page and annex to
resolution 32/2025.  Every input digest travels into the seed; this script
never downloads a source implicitly, so an operator knows exactly which files
were reviewed before generating a new snapshot.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import openpyxl

from road_transport_fares import ATT_2025_ROWS, fare, fares_2013
from road_transport_sources import FILES, RETRIEVED_AT, fold, sources


DEPARTMENTS = {
    'BOLIVIA': 'BOLIVIA', 'TOTAL': 'BOLIVIA', 'CHUQUISACA': 'CHUQUISACA',
    'LA PAZ': 'LA_PAZ', 'COCHABAMBA': 'COCHABAMBA', 'ORURO': 'ORURO',
    'POTOSI': 'POTOSI', 'TARIJA': 'TARIJA', 'SANTA CRUZ': 'SANTA_CRUZ',
    'BENI': 'BENI', 'PANDO': 'PANDO',
}
SERVICES = {'TOTAL': 'TOTAL', 'PARTICULAR': 'PARTICULAR', 'PUBLICO': 'PUBLICO', 'OFICIAL': 'OFICIAL'}
CLASSES = {
    'TOTAL': 'TOTAL', 'AMBULANCIA': 'AMBULANCIA', 'AUTOMOVIL': 'AUTOMOVIL',
    'BUS': 'BUS', 'OMNIBUS': 'OMNIBUS', 'CAMION': 'CAMION', 'CAMIONETA': 'CAMIONETA',
    'FURGON': 'FURGON', 'JEEP': 'JEEP', 'MAQUINARIA PESADA': 'MAQUINARIA_PESADA',
    'MICROBUS': 'MICROBUS', 'MINIBUS': 'MINIBUS', 'MOTO': 'MOTO',
    'QUADRATRACK': 'QUADRATRACK', 'QUADRA TRACK': 'QUADRATRACK', 'TORPEDO': 'TORPEDO',
    'TRACTO CAMION': 'TRACTO_CAMION', 'TRIMOVIL CAMION': 'TRIMOVIL_CAMION',
    'VAGONETA': 'VAGONETA',
}
CAPACITIES = {
    'MENOR O IGUAL A 1,4': 'LE_1_4', 'MAYORES A 1,4 HASTA 3': 'GT_1_4_LE_3',
    'MAYORES A 3 HASTA 5': 'GT_3_LE_5', 'MAYORES A 5 HASTA 11': 'GT_5_LE_11',
    'MAYORES A 11 HASTA 13': 'GT_11_LE_13', 'MAYORES A 13': 'GT_13',
    'SIN ESPECIFICAR': 'UNSPECIFIED',
}


def sheet_rows(path: Path) -> list[list[object]]:
    sheet = openpyxl.load_workbook(path, data_only=True, read_only=True).worksheets[0]
    return [list(row) for row in sheet.iter_rows(values_only=True)]


def year_columns(rows: list[list[object]]) -> tuple[int, dict[int, tuple[str, bool]]]:
    for row_index, row in enumerate(rows):
        columns: dict[int, tuple[str, bool]] = {}
        for column, value in enumerate(row):
            match = re.fullmatch(r'(20\d{2})(?:\(p\))?', str(value or '').replace(' ', ''))
            if match:
                columns[column] = (match.group(1), '(p)' in str(value))
        if len(columns) >= 5:
            return row_index, columns
    raise ValueError('No annual columns found')


def add_years(target: list[dict], row: list[object], columns, base: dict) -> None:
    for column, (period, preliminary) in columns.items():
        value = row[column] if column < len(row) else None
        if isinstance(value, (int, float)):
            target.append({**base, 'period': period, 'value': int(value), 'preliminary': preliminary})


def unique_readings(points: list[dict]) -> list[dict]:
    """Keep one observation when an upstream sheet repeats the same normalized row."""
    seen: set[str] = set()
    output: list[dict] = []
    for point in points:
        key = json.dumps(point, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
        if key in seen:
            continue
        seen.add(key)
        output.append(point)
    return output


def fleet_department_service(path: Path) -> list[dict]:
    rows = sheet_rows(path); start, columns = year_columns(rows); points = []; department = None
    for row in rows[start + 1:]:
        label = fold(row[1] if len(row) > 1 else None)
        if label.startswith('FUENTE'): break
        if label == 'TOTAL':
            base = {'dimension': 'DEPARTMENT_SERVICE', 'department': 'BOLIVIA', 'service': 'TOTAL'}
        elif label in DEPARTMENTS and label != 'BOLIVIA':
            department = DEPARTMENTS[label]
            base = {'dimension': 'DEPARTMENT_SERVICE', 'department': department, 'service': 'TOTAL'}
        elif label in SERVICES and department:
            base = {'dimension': 'DEPARTMENT_SERVICE', 'department': department, 'service': SERVICES[label]}
        else:
            continue
        add_years(points, row, columns, {**base, 'vehicleClass': None, 'capacityBand': None,
                                        'sourceKey': 'FLEET_DEPARTMENT_SERVICE'})
    return points


def fleet_service_class(path: Path) -> list[dict]:
    rows = sheet_rows(path); start, columns = year_columns(rows); points = []; current_service = None
    for row in rows[start + 1:]:
        label = fold(row[1] if len(row) > 1 else None)
        if label.startswith('FUENTE'): break
        if label == 'TOTAL':
            base = {'service': 'TOTAL', 'vehicleClass': 'TOTAL'}
        elif label in SERVICES and label != 'TOTAL':
            current_service = SERVICES[label]; base = {'service': current_service, 'vehicleClass': 'TOTAL'}
        elif label in CLASSES and current_service:
            base = {'service': current_service, 'vehicleClass': CLASSES[label]}
        else:
            continue
        add_years(points, row, columns, {'dimension': 'SERVICE_CLASS', 'department': None,
                  'capacityBand': None, 'sourceKey': 'FLEET_SERVICE_CLASS', **base})
    return points


def fleet_capacity(path: Path) -> list[dict]:
    rows = sheet_rows(path); start, columns = year_columns(rows); points = []
    current_service = None; current_class = None
    for row in rows[start + 1:]:
        label = fold(row[1] if len(row) > 1 else None)
        if label.startswith('FUENTE'): break
        if label == 'TOTAL':
            base = {'service': 'TOTAL', 'vehicleClass': 'TOTAL', 'capacityBand': 'TOTAL'}
        elif label in SERVICES and label != 'TOTAL':
            current_service = SERVICES[label]; current_class = None
            base = {'service': current_service, 'vehicleClass': 'TOTAL', 'capacityBand': 'TOTAL'}
        elif label in CLASSES and current_service:
            current_class = CLASSES[label]
            base = {'service': current_service, 'vehicleClass': current_class, 'capacityBand': 'TOTAL'}
        elif label in CAPACITIES and current_service and current_class:
            base = {'service': current_service, 'vehicleClass': current_class,
                    'capacityBand': CAPACITIES[label]}
        else:
            continue
        add_years(points, row, columns, {'dimension': 'SERVICE_CLASS_CAPACITY',
                  'department': None, 'sourceKey': 'FLEET_CAPACITY', **base})
    return points


def gnv_by_class(path: Path, metric: str, source_key: str) -> list[dict]:
    rows = sheet_rows(path); start, columns = year_columns(rows); points = []; department = None
    for row in rows[start + 1:]:
        label = fold(row[1] if len(row) > 1 else None)
        if label.startswith('FUENTE'): break
        if label == 'TOTAL':
            department = 'BOLIVIA'; vehicle_class = 'TOTAL'
        elif label in DEPARTMENTS and label not in {'TOTAL', 'BOLIVIA'}:
            department = DEPARTMENTS[label]; vehicle_class = 'TOTAL'
        elif label in CLASSES and department:
            vehicle_class = CLASSES[label]
        else:
            continue
        add_years(points, row, columns, {'metric': metric, 'dimension': 'DEPARTMENT_CLASS',
                  'department': department, 'vehicleClass': vehicle_class, 'sourceKey': source_key})
    return points


def gnv_quarters(path: Path, metric: str, source_key: str) -> list[dict]:
    rows = sheet_rows(path); header = next(i for i, row in enumerate(rows) if fold(row[1]) == 'PERIODO')
    columns = {i: DEPARTMENTS[fold(value)] for i, value in enumerate(rows[header])
               if fold(value) in DEPARTMENTS}
    points = []; year = None; preliminary = False
    quarters = {'I TRIMESTRE': 1, 'II TRIMESTRE': 2, 'III TRIMESTRE': 3, 'IV TRIMESTRE': 4}
    for row in rows[header + 1:]:
        raw = str(row[1] or '').replace(' ', ''); label = fold(row[1])
        match = re.fullmatch(r'(20\d{2})(?:\(p\))?', raw)
        if match:
            year = match.group(1); preliminary = '(p)' in raw; continue
        if label not in quarters or year is None: continue
        for column, department in columns.items():
            value = row[column] if column < len(row) else None
            if isinstance(value, (int, float)):
                points.append({'metric': metric, 'dimension': 'DEPARTMENT_QUARTER',
                    'department': department, 'vehicleClass': None,
                    'period': f'{year}-Q{quarters[label]}', 'value': int(value),
                    'preliminary': preliminary, 'sourceKey': source_key})
    return points


def build(root: Path) -> dict:
    fleet = fleet_department_service(root / FILES['FLEET_DEPARTMENT_SERVICE'][0])
    fleet += fleet_service_class(root / FILES['FLEET_SERVICE_CLASS'][0])
    fleet += fleet_capacity(root / FILES['FLEET_CAPACITY'][0])
    gnv = gnv_quarters(root / FILES['GNV_QUARTER'][0], 'CONVERSION', 'GNV_QUARTER')
    gnv += gnv_by_class(root / FILES['GNV_TYPE'][0], 'CONVERSION', 'GNV_TYPE')
    gnv += gnv_quarters(root / FILES['GNV_REQUAL_QUARTER'][0], 'CYLINDER_REQUALIFICATION', 'GNV_REQUAL_QUARTER')
    gnv += gnv_by_class(root / FILES['GNV_REQUAL_TYPE'][0], 'CYLINDER_REQUALIFICATION', 'GNV_REQUAL_TYPE')
    bands = fares_2013(root / FILES['ATT_2013_ARCHIVE'][0])
    bands += [fare(row, 'ATT_0032_2025', 'ATT_2025_PDF') for row in ATT_2025_ROWS]
    fleet = unique_readings(fleet)
    gnv = unique_readings(gnv)
    bands = unique_readings(bands)
    if len(bands) != 60: raise ValueError(f'Expected 60 fare bands, got {len(bands)}')
    return {'dataset': 'bolivia-road-transport-economy', 'generatedAt': RETRIEVED_AT,
            'sources': sources(root), 'fleetPoints': fleet, 'gnvPoints': gnv, 'fareBands': bands}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--source-dir', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    payload = build(args.source_dir)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f"{len(payload['fleetPoints'])} fleet, {len(payload['gnvPoints'])} GNV, "
          f"{len(payload['fareBands'])} fare readings -> {args.output}")


if __name__ == '__main__':
    main()
