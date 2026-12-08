"""El extractor de yt_dlp que pagina un perfil desde un cursor propio, y sus paradas."""

from __future__ import annotations

import itertools
import json
import re
import time

from video_history_store import log


EMPTY_END = 12
CAPTCHA_RE = re.compile(r'captcha|verif(?:y|ication)|are you human|security check', re.I)
LOGIN_RE = re.compile(r'log ?in|private|sign ?in|requires? authentication', re.I)


class Captcha(Exception):
    pass


class LoginWall(Exception):
    pass


def build_extractor():
    """TikTokUserIE con el paginador reanudable desde un cursor propio."""
    import yt_dlp
    from yt_dlp.extractor.tiktok import TikTokUserIE, TikTokIE
    from yt_dlp.networking.impersonate import ImpersonateTarget
    from yt_dlp.utils import ExtractorError

    class Quiet:
        def debug(self, m): pass
        def info(self, m): pass
        def warning(self, m): log(f'  yt-dlp aviso: {m}'[:300])
        def error(self, m): log(f'  yt-dlp error: {m}'[:300])

    ydl = yt_dlp.YoutubeDL({
        'quiet': True, 'no_warnings': False, 'logger': Quiet(),
        'extract_flat': True,
        'impersonate': ImpersonateTarget('chrome'),
        'extractor_retries': 10,
        'sleep_interval_requests': 1,
        'socket_timeout': 30,
    })

    class ResumableUser(TikTokUserIE):
        start_cursor: int | None = None
        next_cursor: int | None = None

        def _entries(self, sec_uid, user_name, fail_early=False):
            display_id = user_name or sec_uid
            seen_ids: set[str] = set()
            empty_streak = 0
            cursor = self.start_cursor or int(time.time() * 1e3)
            for page in itertools.count(1):
                response = self._download_json(
                    self._API_BASE_URL, display_id, f'Downloading page {page}',
                    query=self._build_web_query(sec_uid, cursor))
                text = json.dumps(response)[:2000] if isinstance(response, dict) else str(response)[:2000]
                items = [v for v in (response.get('itemList') or []) if isinstance(v, dict) and v.get('id')] \
                    if isinstance(response, dict) else []
                if not items and CAPTCHA_RE.search(text) and 'hasMorePrevious' not in text:
                    raise Captcha(text[:200])
                batch = []
                for video in items:
                    vid = video['id']
                    if vid in seen_ids:
                        continue
                    seen_ids.add(vid)
                    url = self._create_url(display_id, vid)
                    batch.append(self.url_result(url, TikTokIE, **self._parse_aweme_video_web(
                        video, url, vid, extract_flat=True)))
                old_cursor = cursor
                last_ct = items[-1].get('createTime') if items else None
                cursor = int(last_ct * 1e3) if last_ct else None
                if not cursor or old_cursor == cursor:
                    cursor = old_cursor - 7 * 86_400_000
                more = bool(response.get('hasMorePrevious')) if isinstance(response, dict) else False
                # `hasMorePrevious` llega en False de forma espuria a mitad de historia (medido: alexsg__oficial
                # cortaba en dic-2022 con 726 de 1.702 y la API seguía devolviendo páginas). Solo se acepta el fin
                # tras EMPTY_END páginas vacías seguidas retrocediendo 7 días cada vez.
                empty_streak = 0 if items else empty_streak + 1
                end = cursor < 1472706000000 or empty_streak >= EMPTY_END
                yield {'_page': True, 'items': batch, 'cursor': cursor, 'end': end,
                       'lastTs': int(last_ct) if last_ct else None}
                if end:
                    if fail_early and not seen_ids:
                        raise LoginWall('perfil privado o sin videos visibles')
                    return

    return ydl, ResumableUser(ydl), ExtractorError
