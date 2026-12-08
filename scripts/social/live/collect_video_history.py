"""Lectura histórica de videos de TikTok por cuenta, sin sesión (F1/F2 de PLAN-RETROSPECTIVA-VIDEOS).

Usa la API de Python de yt_dlp con suplantación de navegador (curl_cffi) y pagina el listado plano del perfil
(`creator/item_list`, de más nuevo a más viejo). Es la misma vía pública que usa un visitante sin cuenta:
nunca usa cookies ni sesión y, si ve captcha o pedido de login, PARA esa cuenta y lo registra.

Reanudable: el cursor del paginador (marca de tiempo del último video de la última página guardada) se guarda
en `<cuenta>/state.json`; cada ventana de ~200 videos va a `<cuenta>/win-NNN.jsonl` al terminar. Al reanudar se
pide desde ese cursor (no desde el principio) y se deduplica por id.

Salida (fuera de Git): artifacts/video-history/
  <cuenta>/win-NNN.jsonl   una línea por video (id, timestamp, vistas, likes, comentarios, compartidos, descripción…)
  <cuenta>/state.json      cursor y estado (done = motivo terminal)
  coverage.jsonl           un resumen por cuenta y corrida; motivo: FIN | ERROR | CAPTCHA | LOGIN | TECHO
    FIN     = la lista se agotó antes del tope de 5 años (la cuenta no tiene más videos públicos)
    TECHO   = se alcanzó el tope de 5 años (timestamp < 2021-10-08) -> cuenta completa para el análisis
    ERROR   = la paginación se cortó tras agotar reintentos (reanudable)
    PAUSA   = detenida por --max-seconds (reanudable)
    CAPTCHA = el servicio devolvió verificación; no se reintenta antes de 24 h
    LOGIN   = perfil privado / pide sesión; no se intenta saltar

Uso (siempre con el venv del proyecto y -I):
  python -I collect_video_history.py --handles zonanoob,unitel.bo      # F1: cuentas elegidas
  python -I collect_video_history.py --all                             # F2: todas, de mayor a menor videoCount
  python -I collect_video_history.py --all --retry-error               # reanudar cuentas cortadas por ERROR
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

# `python -I` no añade la carpeta del script a la ruta de importación.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from video_history_extractor import CAPTCHA_RE, Captcha, LoginWall, build_extractor  # noqa: E402
from video_history_store import (
    OUT,
    iso_day,
    load_accounts,
    log,
    now_iso,
    read_saved,
    read_state,
    slim,
    write_state,
)  # noqa: E402


CUTOFF = int(datetime(2021, 10, 8, tzinfo=timezone.utc).timestamp())
WINDOW = 200
MAX_RETRIES = 6
BACKOFF = [5, 10, 20, 40, 80, 120]


def collect_account(acc: dict, ydl, ie, ExtractorError, args) -> dict:
    handle = acc['handle']
    d = OUT / handle
    d.mkdir(parents=True, exist_ok=True)
    st = read_state(d)
    t0 = time.time()
    if st.get('done') in ('FIN', 'TECHO') and not args.force:
        return {'handle': handle, 'skipped': st['done']}
    if st.get('done') in ('CAPTCHA', 'LOGIN') and not args.retry_blocked:
        return {'handle': handle, 'skipped': st['done']}
    if st.get('done') == 'ERROR' and not args.retry_error and args.skip_error:
        return {'handle': handle, 'skipped': 'ERROR'}

    ids, nwin, rows = read_saved(d)
    cursor = st.get('cursor') if ids else None
    errors: list[str] = []
    motive = 'ERROR'
    buf: list[dict] = []
    fails = 0
    done_flag = False
    paused = False

    def flush():
        nonlocal buf, nwin
        if not buf:
            return
        nwin += 1
        path = d / f'win-{nwin:03d}.jsonl'
        tmp = d / f'win-{nwin:03d}.jsonl.tmp'
        tmp.write_text(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in buf), encoding='utf-8')
        tmp.replace(path)
        for r in buf:
            ids.add(r['id'])
        rows.extend(buf)
        buf = []

    while True:
        ie.start_cursor = cursor
        progressed = False
        try:
            info = ie.extract(f'https://www.tiktok.com/@{handle}')
            for page in info['entries']:
                if not page.get('_page'):
                    continue
                progressed = True
                fails = 0
                for e in page['items']:
                    s = slim(e)
                    if s['id'] in ids or any(b['id'] == s['id'] for b in buf):
                        continue
                    if s['ts'] and s['ts'] < CUTOFF:
                        continue
                    buf.append(s)
                cursor = page['cursor']
                last = page['lastTs']
                if len(buf) >= WINDOW:
                    flush()
                    write_state(d, {'cursor': cursor, 'updated': now_iso()})
                    log(f'  {handle}: ventana {nwin:03d} escrita, {len(ids)} videos, hasta {iso_day(last)}')
                if args.max_seconds and time.time() - t0 > args.max_seconds:
                    flush()
                    write_state(d, {'cursor': cursor, 'updated': now_iso()})
                    motive, done_flag = 'PAUSA', False
                    paused = True
                    break
                if page['end']:
                    motive = 'FIN'
                    done_flag = True
                    break
                if (last and last < CUTOFF) or (cursor and cursor < CUTOFF * 1000):
                    motive = 'TECHO'
                    done_flag = True
                    break
            else:
                motive = 'FIN'
                done_flag = True
            if done_flag or paused:
                break
            # el generador terminó sin marcar fin (no debería ocurrir)
            motive, done_flag = 'FIN', True
            break
        except Captcha as exc:
            motive, done_flag = 'CAPTCHA', True
            errors.append(f'CAPTCHA: {exc}'[:200])
            break
        except LoginWall as exc:
            motive, done_flag = 'LOGIN', True
            errors.append(f'LOGIN: {exc}'[:200])
            break
        except ExtractorError as exc:
            msg = str(exc).replace('\n', ' ')[:300]
            if CAPTCHA_RE.search(msg):
                motive, done_flag = 'CAPTCHA', True
                errors.append(f'CAPTCHA: {msg}')
                break
            if 'private' in msg.lower() or 'log into' in msg.lower() or 'login' in msg.lower():
                motive, done_flag = 'LOGIN', True
                errors.append(f'LOGIN: {msg}')
                break
            if 'does not have any videos' in msg:
                motive, done_flag = 'FIN', True
                break
            fails += 0 if progressed else 1
            if progressed:
                fails = 1
            errors.append(msg or '(vacío)')
        except Exception as exc:  # corte de red/SSL de curl_cffi, etc.
            msg = f'{type(exc).__name__}: {exc}'.replace('\n', ' ')[:300]
            if CAPTCHA_RE.search(msg):
                motive, done_flag = 'CAPTCHA', True
                errors.append(f'CAPTCHA: {msg}')
                break
            fails += 0 if progressed else 1
            if progressed:
                fails = 1
            errors.append(msg)
        # corte: guardar lo leído hasta aquí y reintentar desde el cursor
        flush()
        write_state(d, {'cursor': cursor, 'updated': now_iso()})
        if fails > MAX_RETRIES:
            motive = 'ERROR'
            break
        wait = BACKOFF[min(fails - 1, len(BACKOFF) - 1)] if fails > 0 else 2
        log(f'  {handle}: corte ({errors[-1][:120]}); reintento {fails}/{MAX_RETRIES} en {wait}s, '
            f'{len(ids) + len(buf)} videos, cursor {iso_day(int(cursor / 1000)) if cursor else "inicio"}')
        time.sleep(wait)

    flush()
    write_state(d, {'cursor': cursor, 'updated': now_iso(), 'done': motive if done_flag else ('PAUSA' if paused else 'ERROR')})
    all_ts = [r['ts'] for r in rows if r.get('ts')]
    years: dict[str, int] = {}
    for r in rows:
        if r.get('ts'):
            y = str(datetime.fromtimestamp(r['ts'], timezone.utc).year)
            years[y] = years.get(y, 0) + 1
    return {
        'handle': handle, 'declared': acc.get('declared'), 'listed': len(rows),
        'oldest': iso_day(min(all_ts)) if all_ts else None, 'newest': iso_day(max(all_ts)) if all_ts else None,
        'motive': motive, 'windows': nwin, 'byYear': dict(sorted(years.items())),
        'errors': len(errors), 'lastError': errors[-1] if errors else None,
        'seconds': round(time.time() - t0), 'at': now_iso(),
    }


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--handles', help='lista separada por comas (F1)')
    ap.add_argument('--all', action='store_true', help='todas las cuentas, de mayor a menor videoCount (F2)')
    ap.add_argument('--max-seconds', type=int, default=0, help='pausa la cuenta (reanudable) tras N s; 0 = sin tope')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--force', action='store_true', help='releer también las ya terminadas')
    ap.add_argument('--retry-error', action='store_true', help='(por defecto ya se reintentan las cortadas por ERROR)')
    ap.add_argument('--skip-error', action='store_true', help='no reintentar las cortadas por ERROR')
    ap.add_argument('--retry-blocked', action='store_true', help='reintentar CAPTCHA/LOGIN (esperar 24 h antes)')
    args = ap.parse_args()
    if not args.handles and not args.all:
        ap.error('indicar --handles o --all')
    OUT.mkdir(parents=True, exist_ok=True)
    accounts = load_accounts(args.handles.split(',') if args.handles else None)
    if args.limit:
        accounts = accounts[:args.limit]
    ydl, ie, ExtractorError = build_extractor()
    log(f'cuentas: {len(accounts)}; tope {iso_day(CUTOFF)}; salida {OUT}')
    captchas = 0
    for i, acc in enumerate(accounts, 1):
        log(f'[{i}/{len(accounts)}] @{acc["handle"]} declarados={acc.get("declared")}')
        try:
            res = collect_account(acc, ydl, ie, ExtractorError, args)
        except KeyboardInterrupt:
            log('interrumpido; lo escrito queda y se reanuda solo')
            return 130
        if res.get('skipped'):
            log(f'  omitida ({res["skipped"]})')
            continue
        with (OUT / 'coverage.jsonl').open('a', encoding='utf-8') as fh:
            fh.write(json.dumps(res, ensure_ascii=False) + '\n')
        log(f'  => {res["motive"]} listados={res["listed"]} declarados={res["declared"]} '
            f'más viejo={res["oldest"]} errores={res["errors"]} {res["seconds"]}s')
        captchas = captchas + 1 if res['motive'] == 'CAPTCHA' else 0
        if captchas >= 3:
            log('3 cuentas seguidas con CAPTCHA: se detiene la corrida (esperar 24 h)')
            return 3
    log('fin de la corrida')
    return 0


if __name__ == '__main__':
    sys.exit(main())
