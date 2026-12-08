"""Bandas tarifarias interdepartamentales de la ATT (2013 y 2025)."""

from __future__ import annotations

from html.parser import HTMLParser
from pathlib import Path
import re

from road_transport_sources import fold


# Snapshot read from the ATT table on 2026-10-03. Zeroes in the publisher's
# table mean that the class is not offered; ``fare`` converts them to None.
ATT_2025_ROWS = [
    ['COCHABAMBA', 'SANTA CRUZ (n)', 70, 90, 92, 125, 148, 183],
    ['COCHABAMBA', 'SANTA CRUZ (a)', 87, 106, 106, 143, 162, 207],
    ['COCHABAMBA', 'ORURO', 29, 43, 36, 56, 85, 95],
    ['COCHABAMBA', 'SUCRE', 67, 94, 78, 123, 148, 192],
    ['COCHABAMBA', 'POTOSI', 67, 87, 106, 129, 162, 186],
    ['COCHABAMBA', 'TARIJA', 155, 183, 190, 246, 288, 358],
    ['COCHABAMBA', 'UYUNI', 95, 140, 141, 203, 211, 291],
    ['LA PAZ', 'ORURO', 27, 39, 36, 53, 78, 85],
    ['LA PAZ', 'COCHABAMBA', 55, 73, 78, 102, 120, 148],
    ['LA PAZ', 'SANTA CRUZ (n)', 113, 153, 176, 224, 232, 308],
    ['LA PAZ', 'SANTA CRUZ (a)', 127, 161, 190, 234, 246, 319],
    ['LA PAZ', 'POTOSI', 67, 88, 106, 129, 148, 181],
    ['LA PAZ', 'SUCRE', 91, 126, 120, 175, 183, 252],
    ['LA PAZ', 'TARIJA', 155, 185, 190, 248, 295, 363],
    ['LA PAZ', 'VILLAZON', 155, 185, 190, 248, 274, 351],
    ['LA PAZ', 'UYUNI', 95, 133, 140, 192, 211, 276],
    ['ORURO', 'POTOSI', 38, 53, 57, 74, 85, 105],
    ['ORURO', 'SUCRE', 64, 88, 78, 118, 127, 175],
    ['ORURO', 'UYUNI', 55, 69, 98, 106, 148, 154],
    ['ORURO', 'VILLAZON', 115, 143, 0, 0, 0, 0],
    ['ORURO', 'TARIJA', 118, 144, 0, 0, 0, 0],
    ['POTOSI', 'SUCRE', 18, 29, 29, 43, 43, 60],
    ['POTOSI', 'TARIJA', 78, 102, 92, 134, 127, 186],
    ['SANTA CRUZ', 'TRINIDAD', 69, 87, 106, 127, 169, 188],
    ['SANTA CRUZ', 'YACUIBA', 66, 85, 106, 127, 148, 176],
    ['SANTA CRUZ', 'SUCRE', 106, 134, 120, 176, 148, 238],
    ['SANTA CRUZ', 'TARIJA', 143, 183, 211, 266, 258, 356],
    ['SUCRE', 'UYUNI', 64, 83, 92, 116, 141, 167],
    ['TARIJA', 'VILLAZON', 52, 63, 0, 0, 0, 0],
    ['TARIJA', 'SUCRE', 111, 139, 0, 0, 0, 0],
]


class TableRows(HTMLParser):
    def __init__(self) -> None:
        super().__init__(); self.in_cell = False; self.cell = []; self.row = []; self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag in ('td', 'th'): self.in_cell = True; self.cell = []

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.in_cell:
            self.row.append(' '.join(''.join(self.cell).split())); self.in_cell = False
        if tag == 'tr' and self.row: self.rows.append(self.row); self.row = []

    def handle_data(self, data):
        if self.in_cell: self.cell.append(data)


def clean_route(value: str) -> tuple[str, str]:
    road = 'NEW' if '(N)' in value.upper() else 'OLD' if '(A)' in value.upper() else 'DEFAULT'
    return fold(re.sub(r'\s*\([naNA]\)\s*$', '', value)), road


def fare(row, regulation: str, source_key: str) -> dict:
    destination, road = clean_route(str(row[1]))
    numbers = [int(value or 0) for value in row[2:8]]
    optional = lambda value: value if value > 0 else None
    return {
        'regulation': regulation,
        'publishedOn': '2013-10-21' if regulation == 'ATT_0178_2013' else '2025-12-31',
        'effectiveFrom': '2014-01-02' if regulation == 'ATT_0178_2013' else '2026-01-02',
        'effectiveUntil': None if regulation == 'ATT_0178_2013' else '2026-06-30',
        'origin': fold(row[0]), 'destination': destination, 'road': road, 'currency': 'BOB',
        'normalMin': numbers[0], 'normalMax': numbers[1],
        'semicamaMin': optional(numbers[2]), 'semicamaMax': optional(numbers[3]),
        'camaMin': optional(numbers[4]), 'camaMax': optional(numbers[5]), 'sourceKey': source_key,
    }


def fares_2013(path: Path) -> list[dict]:
    parser = TableRows(); parser.feed(path.read_text(encoding='utf-8', errors='replace'))
    rows = [row for row in parser.rows if len(row) == 8 and row[0] != 'Origen']
    return [fare(row, 'ATT_0178_2013', 'ATT_2013_ARCHIVE') for row in rows]
