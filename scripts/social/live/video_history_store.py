"""Cuentas a leer y lo ya guardado de cada una en `artifacts/video-history/`."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'artifacts' / 'video-history'
PROFILES = ROOT / 'artifacts' / 'video-raw' / '2026-10-06' / 'profiles.jsonl'
LIVE_RAW = ROOT / 'artifacts' / 'live-raw'


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def log(msg: str) -> None:
    print(f'{datetime.now().strftime("%H:%M:%S")} {msg}', flush=True)


def iso_day(ts: int | None) -> str | None:
    return datetime.fromtimestamp(ts, timezone.utc).strftime('%Y-%m-%d') if ts else None


def load_accounts(only: list[str] | None) -> list[dict]:
    accounts: dict[str, dict] = {}
    if PROFILES.exists():
        for line in PROFILES.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            p = json.loads(line)
            accounts[p['handle']] = {'handle': p['handle'], 'declared': p.get('videoCount'),
                                     'followers': p.get('followers'), 'src': 'profiles'}
    cands: dict[str, dict] = {}
    for f in sorted(LIVE_RAW.glob('*/candidates.jsonl')):
        for line in f.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            try:
                c = json.loads(line)
            except ValueError:
                continue
            h = c.get('handle')
            if not h or h in accounts:
                continue
            # comerciales / gastronomía (kindOf != null) con título o bio
            if (c.get('commerce') or 0) <= 0 and (c.get('food') or 0) <= 0:
                continue
            if not (c.get('title') or c.get('bio')):
                continue
            prev = cands.get(h)
            score = (c.get('bolivia') or 0, c.get('viewers') or 0)
            if not prev or score > prev['score']:
                cands[h] = {'handle': h, 'declared': None, 'followers': None, 'src': 'candidates', 'score': score}
    ordered = sorted(accounts.values(), key=lambda a: -(a['declared'] or 0))
    ordered += sorted(cands.values(), key=lambda a: a['score'], reverse=True)
    if only:
        by = {a['handle']: a for a in ordered}
        return [by.get(h, {'handle': h, 'declared': None, 'followers': None, 'src': 'manual'}) for h in only]
    return ordered


def read_state(d: Path) -> dict:
    p = d / 'state.json'
    if p.exists():
        try:
            return json.loads(p.read_text(encoding='utf-8'))
        except ValueError:
            pass
    return {}


def write_state(d: Path, st: dict) -> None:
    tmp = d / 'state.json.tmp'
    tmp.write_text(json.dumps(st, ensure_ascii=False), encoding='utf-8')
    tmp.replace(d / 'state.json')


def read_saved(d: Path) -> tuple[set[str], int, list[dict]]:
    ids: set[str] = set()
    rows: list[dict] = []
    nwin = 0
    for f in sorted(d.glob('win-*.jsonl')):
        nwin = max(nwin, int(f.stem.split('-')[1]))
        for line in f.read_text(encoding='utf-8').splitlines():
            if line.strip():
                r = json.loads(line)
                ids.add(r['id'])
                rows.append(r)
    return ids, nwin, rows


def slim(e: dict) -> dict:
    return {
        'id': str(e.get('id')), 'ts': e.get('timestamp'), 'views': e.get('view_count'),
        'likes': e.get('like_count'), 'comments': e.get('comment_count'), 'shares': e.get('repost_count'),
        'dur': e.get('duration'), 'desc': e.get('description') or e.get('title'),
    }
