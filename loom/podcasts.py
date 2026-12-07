"""Podcasts : abonnements à des flux RSS, épisodes, téléchargement et écoute.

On s'abonne avec l'adresse du flux RSS (Apple Podcasts,_SITE web du podcast…). Le serveur lit le
flux, range les épisodes dans la base, et peut télécharger les MP3 dans `Musique/Podcasts/` pour
les écouter hors connexion. L'écoute passe par le lecteur habituel : l'épisode est un « titre
virtuel » (id `pod:<n>`) relayé en flux par le serveur, comme les titres du net.
"""
from __future__ import annotations

import logging
import re
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from . import config, db, net

log = logging.getLogger("loom.podcasts")

REFRESH_EVERY = 3600.0  # un flux est relit au plus toutes les heures (au passage sur la page)

_ITUNES = "{http://www.itunes.com/dtds/podcast-1.0.dtd}"
_ENC_MIME = re.compile(r"audio|video", re.I)


def parse_feed(xml_bytes: bytes) -> dict:
    """Un flux RSS en dictionnaire : {title, author, cover, description, url?, episodes:[…]}.

    Les épisodes : {guid, title, published (epoch), duration (s), url, size, mime}. RuntimeError
    si le flux n'est pas un RSS lisible."""
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise RuntimeError("Ce flux n'est pas un RSS lisible") from exc
    channel = root.find("channel")
    if channel is None:
        channel = root.find(".//channel")  # some feeds nest it
    if channel is None:
        raise RuntimeError("Ce flux n'est pas un RSS de podcast (canal introuvable)")

    def txt(node, tag, ns=""):
        el = node.find(tag) if not ns else node.find(f"{ns}{tag}")
        return (el.text or "").strip() if el is not None and el.text else ""

    cover = ""
    it_cover = channel.find(f"{_ITUNES}image")
    if it_cover is not None and it_cover.get("href"):
        cover = it_cover.get("href").strip()
    if not cover:
        img = channel.find("image/url")
        if img is not None and img.text:
            cover = img.text.strip()

    episodes: list[dict] = []
    for item in channel.findall("item"):
        enc = None
        for e in item.findall("enclosure"):
            if _ENC_MIME.search(e.get("type") or "audio") or (e.get("url") or "").lower().endswith(
                    (".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".mp4", ".m4b")):
                enc = e
                break
        if enc is None or not enc.get("url"):
            continue
        guid = txt(item, "guid") or enc.get("url") or ""
        title = txt(item, "title") or "Épisode"
        published = _pub_ts(txt(item, "pubDate")) if txt(item, "pubDate") else 0.0
        dur = 0
        it_dur = item.find(f"{_ITUNES}duration")
        if it_dur is not None and it_dur.text:
            dur = _duration_s(it_dur.text.strip())
        episodes.append({
            "guid": guid, "title": title, "published": published, "duration": dur,
            "url": enc.get("url", "").strip(), "size": int(enc.get("length") or 0),
            "mime": (enc.get("type") or "audio/mpeg").strip(),
        })
    return {
        "title": txt(channel, "title") or "Podcast",
        "author": txt(channel, f"{_ITUNES}author") or txt(channel, f"{_ITUNES}owner"),
        "cover": cover,
        "description": txt(channel, "description")[:400],
        "episodes": episodes,
    }


_TIME_FORMATS = ("%a, %d %b %Y %H:%M:%S %z", "%a, %d %b %Y %H:%M:%S %Z", "%Y-%m-%dT%H:%M:%S%z")
# certains flux écrivent le fuseau en toutes lettres (CET, GMT…) : strptime ne lit que UTC/GMT,
# on remplace par l'offset numérique avant la lecture
_ZONES = {"CET": "+0100", "CEST": "+0200", "EET": "+0200", "EEST": "+0300", "GMT": "+0000",
          "UT": "+0000", "EST": "-0500", "EDT": "-0400", "CST": "-0600", "CDT": "-0500",
          "MST": "-0700", "MDT": "-0600", "PST": "-0800", "PDT": "-0700"}


def _pub_ts(pub: str) -> float:
    pub = re.sub(r"\b(%s)\b" % "|".join(_ZONES), lambda m: _ZONES[m.group(1)], pub)
    for fmt in _TIME_FORMATS:
        try:
            return time.mktime(time.strptime(pub, fmt))
        except ValueError:
            continue
    return 0.0


def _duration_s(text: str) -> int:
    """« 1:02:03 » / « 37:14 » / « 3621 » -> secondes."""
    parts = text.split(":")
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return 0
    out = 0
    for n in nums:
        out = out * 60 + n
    return out


def _fetch(url: str) -> bytes:
    return net.get_bytes(url, limit=8 << 20, deadline=30.0)


def subscribe(url: str) -> dict:
    """Abonne au flux `url` : le lit tout de suite et range le podcast + ses épisodes."""
    url = url.strip()
    if not re.match(r"^https?://", url, re.I):
        raise ValueError("Il faut l'adresse du flux RSS (https://…)")
    feed = parse_feed(_fetch(url))
    now = time.time()
    with db.tx() as conn:
        row = conn.execute("SELECT id FROM podcasts WHERE url=?", (url,)).fetchone()
        if row:
            pid = row["id"]
            conn.execute("UPDATE podcasts SET title=?, author=?, cover=?, description=?, last_refresh=? WHERE id=?",
                         (feed["title"], feed["author"], feed["cover"], feed["description"], now, pid))
        else:
            cur = conn.execute(
                "INSERT INTO podcasts(url, title, author, cover, description, added_at, last_refresh) "
                "VALUES(?,?,?,?,?,?,?)",
                (url, feed["title"], feed["author"], feed["cover"], feed["description"], now, now))
            pid = cur.lastrowid
        added = _store_episodes(conn, pid, feed["episodes"])
    return {"id": pid, **{k: feed[k] for k in ("title", "author", "cover", "description")},
            "episodes": _count(pid), "added": added}


def _store_episodes(conn, pid: int, episodes: list[dict]) -> int:
    """Insère les épisodes inconnus (dédupliqués par guid). Renvoie le nombre ajouté."""
    added = 0
    for ep in episodes:
        if not ep["guid"] or not ep["url"]:
            continue
        try:
            conn.execute(
                "INSERT INTO pod_episodes(podcast_id, guid, title, published, duration, url, size, mime, added_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (pid, ep["guid"], ep["title"][:300], ep["published"], ep["duration"], ep["url"],
                 ep["size"], ep["mime"], time.time()))
            added += 1
        except Exception:
            continue  # doublon (guid déjà connu)
    return added


def _count(pid: int) -> int:
    return db.q1("SELECT COUNT(*) AS n FROM pod_episodes WHERE podcast_id=?", pid)["n"]


def list_all() -> list[dict]:
    out = []
    for row in db.q("SELECT * FROM podcasts ORDER BY title COLLATE NOCASE"):
        last_ep = db.q1("SELECT MAX(published) AS p, MAX(added_at) AS a FROM pod_episodes WHERE podcast_id=?",
                        row["id"])
        out.append({**row, "episodes": _count(row["id"]),
                    "latest": max(last_ep["p"] or 0, last_ep["a"] or 0) or row["added_at"]})
    return out


def get(pid: int) -> dict | None:
    row = db.q1("SELECT * FROM podcasts WHERE id=?", pid)
    return dict(row) if row is not None else None


def episodes(pid: int) -> list[dict]:
    return [dict(r) for r in db.q("SELECT * FROM pod_episodes WHERE podcast_id=? ORDER BY published DESC, id DESC", pid)]


def episode(eid: int) -> dict | None:
    row = db.q1("SELECT * FROM pod_episodes WHERE id=?", eid)
    return dict(row) if row is not None else None


def refresh(pid: int) -> int:
    """Relit le flux du podcast et ajoute les nouveaux épisodes. Renvoie le nombre ajoutés."""
    pod = get(pid)
    if not pod:
        raise ValueError("Podcast introuvable")
    feed = parse_feed(_fetch(pod["url"]))
    with db.tx() as conn:
        conn.execute("UPDATE podcasts SET title=?, author=?, cover=?, description=?, last_refresh=? WHERE id=?",
                     (feed["title"], feed["author"], feed["cover"], feed["description"], time.time(), pid))
        added = _store_episodes(conn, pid, feed["episodes"])
    return added


def refresh_stale(max_age: float = REFRESH_EVERY) -> None:
    """Relit les flux pas lus depuis longtemps (appelé au passage sur la page, sans bloquer)."""
    old = [r["id"] for r in db.q(
        "SELECT id FROM podcasts WHERE last_refresh IS NULL OR last_refresh < ?", time.time() - max_age)]
    for pid in old:
        try:
            refresh(pid)
        except Exception as exc:
            log.warning("flux du podcast %d pas rafraîchi : %s", pid, exc)


def delete(pid: int) -> None:
    """Désabonne : le podcast, ses épisodes en base, et les MP3 téléchargés."""
    for ep in db.q("SELECT path FROM pod_episodes WHERE podcast_id=? AND path IS NOT NULL", pid):
        try:
            Path(ep["path"]).unlink(missing_ok=True)
        except OSError:
            pass
    with db.tx() as conn:
        conn.execute("DELETE FROM pod_episodes WHERE podcast_id=?", (pid,))
        conn.execute("DELETE FROM podcasts WHERE id=?", (pid,))


def download_dir(pod_title: str) -> Path:
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", pod_title).strip() or "Podcast"
    return config.MUSIC_DIR / "Podcasts" / safe


def download(eid: int) -> dict:
    """Télécharge l'épisode dans `Musique/Podcasts/<podcast>/` (pour l'écoute hors connexion)."""
    ep = episode(eid)
    if not ep:
        raise ValueError("Épisode introuvable")
    pod = get(ep["podcast_id"])
    if ep["path"] and Path(ep["path"]).is_file():
        return {"ok": True, "path": ep["path"], "already": True}
    dest_dir = download_dir(pod["title"])
    dest_dir.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", ep["title"]).strip()[:120] or f"episode-{eid}"
    ext = ".m4a" if "mp4" in (ep["mime"] or "") or "m4a" in (ep["url"] or "").lower() else ".mp3"
    dest = dest_dir / f"{safe}{ext}"
    tmp = dest.with_suffix(dest.suffix + ".part")
    with net.stream(ep["url"], read_timeout=30.0) as resp:
        with open(tmp, "wb") as fh:
            for chunk in resp.iter_bytes(1 << 20):
                fh.write(chunk)
    tmp.replace(dest)
    with db.tx() as conn:
        conn.execute("UPDATE pod_episodes SET path=? WHERE id=?", (str(dest), eid))
    log.info("épisode téléchargé : %s", dest.name)
    return {"ok": True, "path": str(dest)}


def remove_download(eid: int) -> None:
    ep = episode(eid)
    if not ep:
        return
    if ep["path"]:
        try:
            Path(ep["path"]).unlink(missing_ok=True)
        except OSError:
            pass
    with db.tx() as conn:
        conn.execute("UPDATE pod_episodes SET path=NULL WHERE id=?", (eid,))
