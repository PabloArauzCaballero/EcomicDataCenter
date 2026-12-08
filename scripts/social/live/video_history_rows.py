"""Lectura de la historia profunda de videos y su unión con las corridas recientes."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Iterable


TAG = re.compile(r"#([^\s#.,;:!?()\[\]{}\"'«»]+)")


# ------------------------------------------------------------------ lectura de la historia profunda


def _int(value: object) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def normalise_history_row(handle: str, row: dict) -> dict | None:
    """Una fila de `video-history/<cuenta>/win-NNN.jsonl` en la forma de `video-raw`.

    Acepta los dos nombres de campo: los del recolector (`ts`, `views`, `shares`, `dur`, `desc`) y los de
    yt-dlp (`timestamp`, `view_count`, `like_count`, `comment_count`, `repost_count`, `description`/`title`).
    """
    video_id = row.get("id")
    created = _int(row.get("ts", row.get("timestamp", row.get("createTime"))))
    if video_id is None or not created:
        return None
    first = lambda *names: next((row[n] for n in names if row.get(n) is not None), None)  # noqa: E731
    text = first("desc", "description", "title") or ""
    return {
        "handle": handle,
        "origin": "HISTORIA",
        "id": str(video_id),
        "createTime": created,
        "desc": text if isinstance(text, str) else "",
        "duration": _int(first("dur", "duration")),
        "plays": _int(first("views", "view_count", "plays")),
        "likes": _int(first("likes", "like_count")),
        "comments": _int(first("comments", "comment_count")),
        "shares": _int(first("shares", "repost_count")),
        "saves": None,
        "isAd": False,
        "imagePost": False,
        "hashtags": [m.group(1) for m in TAG.finditer(text if isinstance(text, str) else "")],
    }


def load_history(history_dir: Path) -> tuple[list[dict], dict[str, dict]]:
    """Videos de `video-history/` y el último resumen por cuenta de `coverage.jsonl` (si existen)."""
    videos: list[dict] = []
    coverage: dict[str, dict] = {}
    if not history_dir.exists():
        return videos, coverage
    for account in sorted(path for path in history_dir.iterdir() if path.is_dir()):
        for window in sorted(account.glob("win-*.jsonl")):
            for line in window.read_text(encoding="utf-8").split("\n"):
                if not line.strip():
                    continue
                try:
                    row = normalise_history_row(account.name, json.loads(line))
                except json.JSONDecodeError:
                    continue
                if row:
                    videos.append(row)
    summary = history_dir / "coverage.jsonl"
    if summary.exists():
        for line in summary.read_text(encoding="utf-8").split("\n"):
            if line.strip():
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(row, dict) and row.get("handle"):
                    coverage[str(row["handle"])] = row  # la última línea de la cuenta manda
    return videos, coverage


def merge_videos(raw: Iterable[dict], history: Iterable[dict]) -> dict[str, dict]:
    """Une `video-raw` y `video-history` por id. La lectura de `video-raw` manda (trae hashtags, guardados y
    anuncio); de la historia se completa lo que falte. Entre dos historias, la de más vistas (más reciente)."""
    merged: dict[str, dict] = {}
    for row in history:
        old = merged.get(row["id"])
        if old is None or (row.get("plays") or 0) > (old.get("plays") or 0):
            merged[row["id"]] = {**(old or {}), **{k: v for k, v in row.items() if v is not None}}
    for row in raw:
        old = merged.get(str(row["id"]), {})
        filled = {k: v for k, v in old.items() if v not in (None, "", [])}
        merged[str(row["id"])] = {**filled, **{k: v for k, v in row.items() if v is not None}, "id": str(row["id"])}
    return merged
