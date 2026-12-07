"""Écoute immédiate des titres du net : la recherche trouve un titre pas encore téléchargé, on le
lit quand même en entier — le serveur va chercher le meilleur flux audio disponible (YouTube, puis
SoundCloud), le garde en mémoire quelques minutes et le retransmet au navigateur. Rien n'est
enregistré dans la bibliothèque : pour garder un titre, on le like (voir net_wants)."""
from __future__ import annotations

import logging
import threading
import time

from . import db, downloader

log = logging.getLogger("loom")

_TTL = 1800.0  # un flux résolu reste utilisable un moment ; au-delà, on en redemande un
_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()


def resolve(title: str, artist: str = "") -> dict:
    """Flux audio direct pour « Artiste - Titre » : {url, dur, title}. RuntimeError si rien trouvé."""
    query = f"{artist} - {title}" if artist else title
    key = db.norm(query)
    now = time.monotonic()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < _TTL:
            return hit[1]
    info = _extract(query)
    with _lock:
        if len(_cache) > 64:
            _cache.clear()
        _cache[key] = (now, info)
    return info


def forget(title: str, artist: str = "") -> None:
    """Oublie le flux résolu (il ne répond plus : on en redemanderà un autre au prochain passage)."""
    query = f"{artist} - {title}" if artist else title
    with _lock:
        _cache.pop(db.norm(query), None)


def _extract(query: str) -> dict:
    """Résout la recherche en un flux audio réel (extraction complète d'UNE entrée : son URL, sa durée)."""
    import yt_dlp

    last: Exception | None = None
    for prefix in ("ytsearch1:", "scsearch1:"):
        try:
            with yt_dlp.YoutubeDL(downloader._base_opts()) as ydl:
                info = ydl.extract_info(f"{prefix}{query}", download=False)
        except Exception as exc:
            last = exc
            log.info("flux %s%r impossible : %s", prefix, query, exc)
            continue
        entry = info if info and info.get("url") else \
            next((e for e in (info or {}).get("entries", []) if e and e.get("url")), None)
        if entry:
            return {"url": entry["url"], "dur": round(entry.get("duration") or 0),
                    "title": entry.get("title") or query}
    raise RuntimeError(str(last) or "titre introuvable en ligne")
