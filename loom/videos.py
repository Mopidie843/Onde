"""Vidéos YouTube : recherche et lecture dans Loom, sans rien enregistrer.

La recherche utilise yt-dlp (déjà présent pour les téléchargements) en mode « plat » : rapide,
sans résoudre chaque vidéo. La lecture renvoie au navigateur une URL de flux vidéo progressif
(MP4 lu nativement par <video>) : le serveur la résout à la demande et la garde en mémoire un
moment. Pour garder une vidéo en audio dans la bibliothèque, on passe par le téléchargement
habituel (bouton « Télécharger l'audio », qui réutilise l'import par lien).
"""
from __future__ import annotations

import logging
import re
import threading
import time

from . import net

log = logging.getLogger("loom.videos")

_TTL = 900.0
_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()

# YouTube ne fournit plus de MP4 progressif : on passe par le flux HLS (morceaux audio+vidéo
# muxés), lu par hls.js dans le navigateur (Chrome) ou nativement (Safari). On choisit la
# variante la plus haute <= 720p et on relaie les morceaux par le serveur.
_PROXY_HOSTS = ("googlevideo.com", "youtube.com", "ytimg.com")

_COOKIES_NAME = "cookies.txt"


def cookies_path():
    """Le fichier cookies du compte YouTube, s'il est déposé dans le dossier data."""
    from . import config
    return config.DATA_DIR / _COOKIES_NAME


def account() -> dict:
    """État de la connexion YouTube : {connected, valid} (valid = fichier au bon format ?)."""
    p = cookies_path()
    if not p.exists():
        return {"connected": False, "valid": True}
    return {"connected": True, "valid": _cookies_looks_valid(p)}


def _cookies_looks_valid(p) -> bool:
    """Format Netscape attendu : des lignes domaine + 6 champs séparés par des tabulations."""
    try:
        with open(p, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                return len(line.split("\t")) >= 6
    except OSError:
        pass
    return False


def _cookies_opts() -> dict:
    """Les cookies du compte Google, pour les vidéos privées / limite d'âge / abonnements."""
    p = cookies_path()
    return {"cookiefile": str(p)} if p.exists() else {}


def _extract(what: str, opts: dict):
    """extract_info yt-dlp ; si les cookies sont invalides, on réessaie sans (la recherche
    normale doit marcher quoi qu'il arrive) et on prévient avec un message clair."""
    import yt_dlp

    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            return ydl.extract_info(what, download=False), True
    except Exception as exc:
        if not opts.get("cookiefile") or "cookie" not in str(exc).lower():
            raise
        clean = {k: v for k, v in opts.items() if k != "cookiefile"}
        with yt_dlp.YoutubeDL(clean) as ydl:
            info = ydl.extract_info(what, download=False)
        raise ValueError("Ton fichier cookies.txt n\'est pas au bon format (Netscape attendu) : "
                         "la recherche marche sans compte. Ré-exporte-le avec l\'extension "
                         "« Get cookies.txt LOCALLY » (bouton Export).") from exc


def _pick_hls_pair(formats: list[dict]):
    """Le couple (vidéo, audio) HLS.

    Les variantes HLS de YouTube sont séparées : la vidéo seule (itag 229-625) et le son
    à part (itag 233/234). On prend la meilleure vidéo h264 <= 720p (lisible partout) et
    la meilleure piste audio. Si l'app n'a pas de piste audio séparée, video seul revient."""
    cands = [f for f in formats if f.get("protocol") == "m3u8_native" and f.get("url")]
    vids = [f for f in cands if f.get("vcodec") and f.get("vcodec") != "none"]
    auds = [f for f in cands if f.get("vcodec") == "none"]
    if not vids:
        return None, None
    low = [f for f in vids if (f.get("height") or 0) and f["height"] <= 720]
    pool = low or vids
    # h264 (avc1) en préférence : lisible par tous les navigateurs, puis la plus haute qualité
    pool.sort(key=lambda f: (str(f.get("vcodec", "")).startswith("avc1"),
                             f.get("height") or 0, f.get("tbr") or 0))
    video = pool[-1]
    audio = max(auds, key=lambda f: (f.get("tbr") or 0)) if auds else None
    return video, audio


def _clean_video_id(vid: str) -> str:
    vid = (vid or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", vid):
        raise ValueError("Identifiant de vidéo invalide")
    return vid


def search(query: str, n: int = 16) -> list[dict]:
    """Résultats de recherche YouTube : [{id, title, channel, dur, thumb}] (sans résoudre les flux)."""
    query = (query or "").strip()
    if not query:
        raise ValueError("Recherche vide")
    opts = {
        "quiet": True, "no_warnings": True, "noplaylist": True, "skip_download": True,
        "extract_flat": "in_playlist", "playlistend": max(4, min(int(n), 30)),
        "socket_timeout": 15, **_cookies_opts(),
    }
    info, _ = _extract(f"ytsearch{max(4, min(int(n), 30))}:{query}", opts)
    out = []
    for e in (info or {}).get("entries") or []:
        if not e or not e.get("id"):
            continue
        out.append({
            "id": e["id"],
            "title": (e.get("title") or "Vidéo")[:200],
            "channel": (e.get("channel") or e.get("uploader") or "")[:120],
            "dur": int(e.get("duration") or 0),
            "thumb": e.get("thumbnail") or f"https://i.ytimg.com/vi/{e['id']}/mqdefault.jpg",
        })
    return out


def resolve(vid: str) -> dict:
    """Flux HLS de la vidéo (<= 720p) : {url, title, dur}. RuntimeError si introuvable."""
    vid = _clean_video_id(vid)
    now = time.monotonic()
    with _lock:
        hit = _cache.get(vid)
        if hit and now - hit[0] < _TTL:
            return hit[1]
    opts = {
        "quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True,
        "socket_timeout": 15, **_cookies_opts(),
    }
    info, _ = _extract(f"https://www.youtube.com/watch?v={vid}", opts)
    video, audio = _pick_hls_pair(info.get("formats") or [])
    if not video:
        raise RuntimeError("Flux HLS indisponible pour cette vidéo")
    data = {"url": video["url"], "audio_url": (audio or {}).get("url", ""),
            "title": (info.get("title") or vid)[:200],
            "dur": int(info.get("duration") or 0), "channel": (info.get("channel") or "")[:120]}
    with _lock:
        if len(_cache) > 64:
            _cache.clear()
        _cache[vid] = (now, data)
    return data


def _proxy_url(url: str) -> str:
    """Les morceaux video passent par le serveur (les adresses googlevideo sont liées à l'IP
    qui les a demandées : derrière une redirection ou un tunnel, le navigateur seul ne peut pas)."""
    from urllib.parse import quote, urlsplit
    host = (urlsplit(url).hostname or "").lower()
    if not any(host == h or host.endswith("." + h) for h in _PROXY_HOSTS):
        raise ValueError("Hôte de flux vidéo inattendu")
    return f"/api/videos/proxy?u={quote(url, safe='')}"


def _rewrite_playlist(url: str) -> str:
    """Une playlist HLS YouTube, chaque morceau pointant vers le relais du serveur."""
    from urllib.parse import urljoin
    text = net.get_text(url, deadline=20.0)
    out = []
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            out.append(line)
            continue
        out.append(_proxy_url(urljoin(url, s)))
    return "\n".join(out) + "\n"


def playlist(vid: str) -> str:
    """Le manifeste maître de la vidéo : vidéo + piste audio combinées (le son est
    dans une playlist séparée chez YouTube), chaque flux passant par le serveur."""
    from urllib.parse import quote
    info = resolve(vid)
    body = _rewrite_playlist(info["url"])
    audio_url = info.get("audio_url") or ""
    if not audio_url:
        return body  # pas de piste audio séparée : la playlist vidéo telle quelle
    audio_uri = "/api/videos/proxy?u=" + quote(audio_url, safe="")
    video_uri = "/api/videos/proxy?u=" + quote(info["url"], safe="")
    return "\n".join([
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="'
        + audio_uri + '"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="aud"',
        video_uri,
    ]) + "\n"


def relay(u: str, level: int = 0):
    """Sert une (sous-)playlist réécrite ou un morceau vidéo, hébergé par YouTube."""
    from urllib.parse import urlsplit
    host = (urlsplit(u).hostname or "").lower()
    if not any(host == h or host.endswith("." + h) for h in _PROXY_HOSTS):
        raise ValueError("Hôte de flux vidéo inattendu")
    if level < 3 and (u.lower().endswith(".m3u8") or "hls_playlist" in u or "mime=m3u8" in u):
        text = net.get_text(u, deadline=20.0)
        from urllib.parse import urljoin, quote
        lines = []
        for line in text.splitlines():
            s = line.strip()
            if s and not s.startswith("#"):
                absu = urljoin(u, s)
                if absu.lower().endswith(".m3u8"):
                    lines.append(f"/api/videos/playlist?u={quote(absu, safe='')}")
                else:
                    lines.append(_proxy_url(absu))
            else:
                lines.append(line)
        return ("m3u8", "\n".join(lines) + "\n")
    return ("media", u)


def watch_url(vid: str) -> str:
    return f"https://www.youtube.com/watch?v={_clean_video_id(vid)}"
