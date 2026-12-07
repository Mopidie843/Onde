"""Titres du net « souhaités » : la recherche trouve un titre qui n'est pas encore dans la
bibliothèque, et un simple like ou un ajout en playlist suffit — le téléchargement part tout
seul en arrière-plan, puis l'action demandée est appliquée (le like rejoint les titres likés,
l'ajout rejoint la playlist). Un même titre peut être liké ET présent dans plusieurs playlists :
chaque demande est indépendante, mais le téléchargement lui-même ne se fait qu'une fois (les
demandes suivantes retrouvent le titre déjà importé et se contentent d'appliquer l'action)."""
from __future__ import annotations

import logging
import queue
import threading
import time

from . import db, downloader, notify, users

log = logging.getLogger("loom")

ACTIONS = ("like", "playlist", "download")
_queue: "queue.Queue[int]" = queue.Queue()
_worker: threading.Thread | None = None
_lock = threading.Lock()


def request(action: str, title: str, artist: str = "", playlist_id: int | None = None,
            background: bool = True) -> dict:
    """Enregistre la demande et lance le téléchargement. Sans `background` (tests), tout se fait
    avant de répondre."""
    title, artist = title.strip(), artist.strip()
    query = f"{artist} - {title}" if artist else title
    uid = users.uid()
    existing = db.q1("""SELECT id, status FROM net_wants WHERE user_id=? AND action=? AND query=?
                        AND (playlist_id IS ? OR playlist_id=?) AND status='pending'""",
                     uid, action, query, playlist_id, playlist_id)
    if existing:
        return {"id": existing["id"], "status": existing["status"]}
    cur = db.x("""INSERT INTO net_wants(user_id, action, playlist_id, query, title, artist, status, created)
                  VALUES(?,?,?,?,?,?, 'pending', ?)""",
               uid, action, playlist_id, query, title, artist, time.time())
    row_id = cur.lastrowid
    if background:
        _enqueue(row_id)
    else:
        _process(row_id)
    row = db.q1("SELECT id, status, track_id, error FROM net_wants WHERE id=?", row_id)
    return dict(row) if row else {"id": row_id, "status": "pending"}


def for_user(uid: int | None = None, limit: int = 60) -> list[dict]:
    """Les demandes du profil (en cours et terminées récemment) : l'interface s'en sert pour
    remettre les cœurs « en téléchargement » après un rechargement de page."""
    uid = users.uid() if uid is None else uid
    return [dict(r) for r in db.q("""SELECT id, action, playlist_id, title, artist, status, track_id, error, created
                                     FROM net_wants WHERE user_id=? ORDER BY id DESC LIMIT ?""",
                                   uid, max(1, min(limit, 200)))]


def _enqueue(row_id: int) -> None:
    global _worker
    _queue.put(row_id)
    with _lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_loop, name="net-wants", daemon=True)
            _worker.start()


def _loop() -> None:
    while True:
        row_id = _queue.get()
        try:
            _process(row_id)
        except Exception:
            log.exception("titre du net (demande %s)", row_id)
        finally:
            _queue.task_done()


def _process(row_id: int) -> None:
    row = db.q1("SELECT * FROM net_wants WHERE id=?", row_id)
    if not row or row["status"] != "pending":
        return
    # déjà téléchargé pour une demande précédente du même titre : on réutilise, sans y retourner
    prev = db.q1("""SELECT track_id FROM net_wants WHERE query=? AND status='done'
                     AND track_id IS NOT NULL AND id<? ORDER BY id DESC LIMIT 1""",
                  row["query"], row_id)
    if prev and db.q1("SELECT id FROM tracks WHERE id=?", prev["track_id"]):
        _apply(row, prev["track_id"])
        db.x("UPDATE net_wants SET status='done', track_id=? WHERE id=?", prev["track_id"], row_id)
        return
    try:
        res = downloader.search_download(row["query"])
        if res.get("status") != "error":
            track = res.get("track") or next(iter(res.get("tracks") or []), None)
            if not track or not track.get("id"):
                raise RuntimeError("titre introuvable")
            _apply(row, track["id"])
            if res.get("status") == "added":
                name = db.q1("SELECT name FROM users WHERE id=?", row["user_id"])
                users.log_activity("download", f"{track.get('artist', '')} — {track.get('title', '')}",
                                   user_id=row["user_id"], name=name["name"] if name else None)
                notify.downloaded(track, user_id=row["user_id"])
            db.x("UPDATE net_wants SET status='done', track_id=? WHERE id=?", track["id"], row_id)
            return
        msg = str(res.get("error") or "téléchargement impossible")
    except Exception as exc:
        msg = str(exc)
    db.x("UPDATE net_wants SET status='error', error=? WHERE id=?", msg[:300], row_id)
    log.info("téléchargement du net impossible (%s) : %s", row["query"][:120], msg)


def _apply(row: dict, tid: int) -> None:
    if row["action"] == "like":
        db.x("INSERT OR IGNORE INTO likes(user_id, track_id, liked_at) VALUES(?,?,?)",
             row["user_id"], tid, time.time())
    elif row["action"] == "playlist":
        pid = row["playlist_id"]
        if pid and not db.q1("SELECT id FROM playlist_tracks WHERE playlist_id=? AND track_id=?", pid, tid):
            pos = db.q1("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM playlist_tracks WHERE playlist_id=?", pid)["p"]
            db.x("INSERT INTO playlist_tracks(playlist_id, track_id, position, added_at, added_by) VALUES(?,?,?,?,?)",
                 pid, tid, pos, time.time(), row["user_id"])
            db.x("UPDATE playlists SET updated_at=? WHERE id=?", time.time(), pid)
