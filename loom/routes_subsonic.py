"""API Subsonic (`/rest/...`) : CarPlay avec l'appli Amperfy, et tout client Subsonic (Symfonium,
DSub, play:Sub…).

Le protocole est un standard : le client envoie `u` (pseudo) + `t`/`s` (token md5 + sel) ou `p`
(mot de passe), et lit la bibliothèque en XML ou JSON. CarPlay d'Apple vient avec : une fois
Amperfy connectée à Onde, la musique apparaît dans CarPlay.

Endpoints couverts : ping, getLicense, getMusicFolders, getArtists, getArtist, getAlbum,
getAlbumList2, search3, getStarred2, getRandomSongs, getGenres, getPlaylists, getPlaylist,
getUser, stream, download, getCoverArt, scrobble, star, unstar, getScanStatus, startScan,
getPlayQueue, savePlayQueue, getOpenSubsonicExtensions.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import time

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, Response

from . import api_models as M
from . import config, covers, db, library, subsonic, users
from .web import J, _404

router = APIRouter()
VERSION = "1.16.1"

# Balises que le JSON officiel rend toujours comme des listes (convention Subsonic).
LIST_TAGS = {"artist", "album", "song", "index", "entry", "child", "playlist", "genre", "musicFolder",
             "folder", "user", "share", "bookmark", "channel"}


# --------------------------------------------------------------------------- réponse (XML et JSON)
class N:
    """Nœud XML : balise + attributs + enfants. Rendu en XML ou en JSON selon `f`."""

    def __init__(self, tag: str, text: str | None = None, **attrs):
        self.tag = tag
        self.text = text
        self.attrs = {k: v for k, v in attrs.items() if v is not None}
        self.kids: list[N] = []

    def add(self, *kids: "N") -> "N":
        self.kids.extend(kids)
        return self

    def xml(self) -> str:
        attrs = "".join(f' {k.replace("_", "-")}="{html.escape(str(v), quote=True)}"' for k, v in self.attrs.items())
        if not self.kids and self.text is None:
            return f"<{self.tag}{attrs}/>"
        inner = self.text if self.text is not None else "".join(k.xml() for k in self.kids)
        return f"<{self.tag}{attrs}>{inner}</{self.tag}>"

    def json(self):
        obj = dict(self.attrs)
        if self.text is not None:
            obj["value"] = self.text
        for kid in self.kids:
            val = kid.json()
            always_list = kid.tag in LIST_TAGS or (kid.tag in obj and not isinstance(obj[kid.tag], list))
            if always_list:
                if kid.tag in obj and isinstance(obj[kid.tag], list):
                    obj[kid.tag].append(val)
                else:
                    obj[kid.tag] = [val]
            else:
                obj[kid.tag] = val
        return obj


def _respond(request: Request, body: N | None) -> Response:
    f = (request.query_params.get("f") or "xml").lower()
    top = N("subsonic-response", xmlns="http://subsonic.org/restapi", status="ok", version=VERSION,
            type="loom", serverVersion=config.VERSION)
    if body:
        top.add(body)
    if f == "json":
        data = {k: v for k, v in top.attrs.items()}
        for kid in top.kids:
            data[kid.tag] = kid.json()  # entité principale : objet (listes seulement à l'intérieur)
        return J({"subsonic-response": data})
    cb = request.query_params.get("callback")
    xml = f'<?xml version="1.0" encoding="UTF-8"?>{top.xml()}'
    if cb:
        return Response(f"{cb}({json.dumps(xml)});", media_type="text/javascript")
    return Response(xml, media_type="text/xml; charset=utf-8")


def _error(request: Request, code: int, message: str) -> Response:
    f = (request.query_params.get("f") or "xml").lower()
    top = N("subsonic-response", xmlns="http://subsonic.org/restapi", status="failed", version=VERSION)
    top.add(N("error", code=code, message=message))
    if f == "json":
        return J({"subsonic-response": {**top.json(), "status": "failed", "version": VERSION}})
    return Response(f'<?xml version="1.0" encoding="UTF-8"?>{top.xml()}', media_type="text/xml; charset=utf-8")


# --------------------------------------------------------------------------- authentification
def _auth(request: Request) -> tuple[dict | None, Response | None]:
    """Vérifie `u` + (`p` ou `t`/`s`). Renvoie (profil, erreur). En accès libre : tout le monde est admin."""
    q = request.query_params
    name = (q.get("u") or "").strip()
    if not name:
        return None, _error(request, 10, "Paramètre requis manquant : u")
    if not users.accounts_enabled():
        return users.admin_cached(), None
    row = db.q1("SELECT * FROM users WHERE name=? COLLATE NOCASE", name)
    if not row or not row["pw"]:
        return None, _error(request, 40, "Pseudo ou mot de passe incorrect")
    plain = q.get("p")
    if plain is not None:
        if plain.startswith("enc:"):
            try:
                plain = bytes.fromhex(plain[4:]).decode("utf-8", "replace")
            except ValueError:
                plain = ""
        if plain and users.check_password(plain, row["pw"]):
            subsonic.remember(row["id"], plain)  # le client l'a envoyée : mémorisée pour les tokens ensuite
            return users._public(row), None
        return None, _error(request, 40, "Pseudo ou mot de passe incorrect")
    tok, salt = (q.get("t") or "").lower(), q.get("s") or ""
    if tok and salt:
        remembered = subsonic.recall(row["id"])
        if remembered:
            for base in (remembered, remembered.encode("utf-8", "replace").hex()):
                if hashlib.md5((base + salt).encode("utf-8")).hexdigest() == tok:
                    return users._public(row), None
        return None, _error(request, 40, "Pseudo ou mot de passe incorrect "
                                         "(si le mot de passe date d'avant la mise à jour, réenregistre-le dans Onde)")
    return None, _error(request, 10, "Mot de passe requis : envoie p, ou t et s")


def _current(request: Request) -> tuple[dict | None, Response | None]:
    user, err = _auth(request)
    if err:
        return None, err
    db.current_uid.set(user["id"])
    return user, None


# --------------------------------------------------------------------------- identifiants
def _tid(value: str) -> int | None:
    try:
        return int(str(value).split("-")[-1]) if value else None
    except ValueError:
        return None


def _artist_row_id(name: str) -> str:
    """Identifiant d'artiste : empreinte stable du nom (pas d'identifiant numérique en base)."""
    return hashlib.md5(db.norm(name).encode("utf-8")).hexdigest()[:12]


def _artist_rows() -> list:
    return db.q("""SELECT a.artist AS name, COUNT(a.id) AS album_count,
                          MIN(COALESCE(t.cover_id, a.cover_id)) AS cover
                   FROM albums a JOIN tracks t ON t.album_id = a.id
                   GROUP BY a.artist COLLATE NOCASE ORDER BY a.artist COLLATE NOCASE""")


def _artist_name(rid: str) -> str | None:
    for a in _artist_rows():
        if _artist_row_id(a["name"]) == rid:
            return a["name"]
    return None


def _iso(ts: float | None) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(ts or 0))


def _song(t: dict, parent: str = "") -> N:
    tid = t["id"]
    aid = t["albumId"]
    return N("song", id=f"tr-{tid}", parent=parent or f"al-{aid}", isDir="false",
             title=t["title"], album=t["album"], artist=t["artist"], track=t["no"], year=t["year"],
             genre=t["genre"] or None, size=t["size"], contentType=config.AUDIO_TYPES.get(f".{t['ext']}", "audio/mpeg"),
             suffix=t["ext"] or "mp3", duration=round(t["dur"] or 0), bitRate=t["bitrate"],
             path=f"{t['artist']}/{t['album']}/{t['title']}.{t['ext']}",
             albumId=f"al-{aid}", playCount=t["plays"] or 0, discNumber=t["disc"],
             created=_iso(t.get("added")), coverArt=f"tr-{tid}" if t["cover"] else None, type="music")


def _album_node(a: dict, with_songs: list[dict] | None = None) -> N:
    rid = _artist_row_id(a["artist"])
    node = N("album", id=f"al-{a['id']}", name=a["name"], album=a["name"], title=a["name"],
             artist=a["artist"], artistId=f"ar-{rid}", year=a["year"], duration=round(a["dur"] or 0),
             songCount=a["count"], isDir="true", created=_iso(a.get("added")),
             coverArt=f"al-{a['id']}" if a["cover"] else None, parent=f"ar-{rid}")
    if with_songs is not None:
        for t in with_songs:
            node.add(_song(t, parent=f"al-{a['id']}"))
    return node


# --------------------------------------------------------------------------- endpoints lecture
@router.get("/rest/ping")
@router.get("/rest/ping.view")
def ping(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, N("ping"))


@router.get("/rest/getLicense")
@router.get("/rest/getLicense.view")
def get_license(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, N("license", valid="true", email=f"{user['name']}@onde.local",
                               licenseExpires="3000-01-01T00:00:00.000Z"))


@router.get("/rest/getMusicFolders")
@router.get("/rest/getMusicFolders.view")
def get_music_folders(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, N("musicFolders").add(N("musicFolder", id="1", name="Onde")))


@router.get("/rest/getOpenSubsonicExtensions")
@router.get("/rest/getOpenSubsonicExtensions.view")
def get_open_subsonic_extensions(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, N("openSubsonicExtensions"))


@router.get("/rest/getUser")
@router.get("/rest/getUser.view")
def get_user(request: Request):
    user, err = _current(request)
    if err:
        return err
    q = request.query_params
    if q.get("username") and q["username"].lower() != user["name"].lower():
        return _error(request, 50, "Profil inconnu")
    return _respond(request, N("user", username=user["name"],
                               adminRole="true" if user["role"] == "admin" else "false",
                               settingsRole="true", downloadRole="true", uploadRole="true", playlistRole="true",
                               coverArtRole="true", commentRole="false", podcastRole="false", streamRole="true",
                               jukeboxRole="false", shareRole="false", videoConversionRole="false",
                               scrobblingEnabled="true"))


@router.get("/rest/getArtists")
@router.get("/rest/getArtists.view")
def get_artists(request: Request):
    user, err = _current(request)
    if err:
        return err
    idx: dict[str, N] = {}
    for a in _artist_rows():
        letter = (db.norm(a["name"])[0] if a["name"] else "#").upper()
        if not letter.isalpha():
            letter = "#"
        g = idx.get(letter)
        if g is None:
            g = idx[letter] = N("index", name=letter)
        g.add(N("artist", id=f"ar-{_artist_row_id(a['name'])}", name=a["name"],
                coverArt=f"al-{a['cover']}" if a["cover"] else None, albumCount=a["album_count"]))
    root = N("artists", ignoredArticles="The El La Le Les")
    for g in idx.values():
        root.add(g)
    return _respond(request, root)


@router.get("/rest/getArtist")
@router.get("/rest/getArtist.view")
def get_artist(request: Request):
    user, err = _current(request)
    if err:
        return err
    rid = (request.query_params.get("id") or "").removeprefix("ar-")
    name = _artist_name(rid)
    if name is None:
        return _error(request, 70, "Artiste introuvable")
    albums = M.albums("a.artist = ? COLLATE NOCASE", name, order="COALESCE(a.year, 9999), a.name COLLATE NOCASE")
    node = N("artist", id=f"ar-{_artist_row_id(name)}", name=name, albumCount=len(albums))
    for a in albums:
        node.add(_album_node(a))
    return _respond(request, node)


@router.get("/rest/getAlbum")
@router.get("/rest/getAlbum.view")
def get_album(request: Request):
    user, err = _current(request)
    if err:
        return err
    aid = _tid(request.query_params.get("id") or "")
    rows = M.albums("a.id = ?", aid)
    if not rows:
        return _error(request, 70, "Album introuvable")
    return _respond(request, _album_node(rows[0], with_songs=M.album_tracks(aid)))


def _album_list(kind: str, size: int, offset: int, genre: str = "", from_year: int = 0, to_year: int = 0) -> list[dict]:
    order = {"newest": "added DESC", "alphabeticalByName": "name COLLATE NOCASE",
             "alphabeticalByArtist": "artist COLLATE NOCASE, name COLLATE NOCASE",
             "frequent": "plays DESC", "recent": "played DESC", "random": "RANDOM()"}.get(kind, "added DESC")
    where, args = "", []
    if kind == "byYear":
        where, args = "a.year BETWEEN ? AND ?", [from_year or 1900, to_year or 3000]
    elif genre:
        where, args = "a.id IN (SELECT album_id FROM tracks WHERE genre = ? COLLATE NOCASE)", [genre]
    return M.albums(where, *args, order=order, limit=size)[offset:offset + size]


@router.get("/rest/getAlbumList2")
@router.get("/rest/getAlbumList2.view")
def get_album_list2(request: Request):
    user, err = _current(request)
    if err:
        return err
    q = request.query_params
    try:
        size = min(int(q.get("size") or 10), 500)
        offset = max(int(q.get("offset") or 0), 0)
    except ValueError:
        size, offset = 10, 0
    root = N("albumList2")
    for a in _album_list(q.get("type") or "newest", size, offset, q.get("genre") or "",
                         int(q.get("fromYear") or 0), int(q.get("toYear") or 0)):
        root.add(_album_node(a))
    return _respond(request, root)


@router.get("/rest/getStarred2")
@router.get("/rest/getStarred2.view")
def get_starred2(request: Request):
    user, err = _current(request)
    if err:
        return err
    root = N("starred2")
    with users.use(user):
        for t in M.tracks("l.track_id IS NOT NULL", order="l.liked_at DESC", limit=500):
            root.add(_song(t))
    return _respond(request, root)


@router.get("/rest/search3")
@router.get("/rest/search3.view")
def search3(request: Request):
    user, err = _current(request)
    if err:
        return err
    q = request.query_params
    query = (q.get("query") or "").strip().strip('"')
    try:
        size = min(int(q.get("songCount") or 20), 500)
        asize = min(int(q.get("albumCount") or 20), 500)
        rsize = min(int(q.get("artistCount") or 20), 500)
    except ValueError:
        size, asize, rsize = 20, 20, 20
    root = N("searchResult3")
    if query:
        like = "%" + "".join(f"{t}%" for t in query.split() if t)
        for a in _artist_rows():
            if len([k for k in root.kids if k.tag == "artist"]) >= rsize:
                break
            if db.norm(like.strip("%")) in db.norm(a["name"]) or like.strip("%") in a["name"]:
                root.add(N("artist", id=f"ar-{_artist_row_id(a['name'])}", name=a["name"],
                           coverArt=f"al-{a['cover']}" if a["cover"] else None, albumCount=a["album_count"]))
        for a in M.albums("a.search LIKE ?", like, order="name COLLATE NOCASE", limit=asize):
            root.add(_album_node(a))
        for t in M.tracks("t.search LIKE ?", like, order="t.title COLLATE NOCASE", limit=size):
            root.add(_song(t))
    return _respond(request, root)


@router.get("/rest/getRandomSongs")
@router.get("/rest/getRandomSongs.view")
def get_random_songs(request: Request):
    user, err = _current(request)
    if err:
        return err
    try:
        size = min(int(request.query_params.get("size") or 10), 500)
    except ValueError:
        size = 10
    root = N("randomSongs")
    for t in M.tracks("1=1", order="RANDOM()", limit=size):
        root.add(_song(t))
    return _respond(request, root)


@router.get("/rest/getGenres")
@router.get("/rest/getGenres.view")
def get_genres(request: Request):
    user, err = _current(request)
    if err:
        return err
    root = N("genres")
    for r in db.q("SELECT genre, COUNT(*) AS n FROM tracks WHERE genre != '' GROUP BY genre COLLATE NOCASE ORDER BY genre"):
        n_alb = db.q1("SELECT COUNT(DISTINCT album_id) AS n FROM tracks WHERE genre = ? COLLATE NOCASE", r["genre"])
        root.add(N("genre", songCount=r["n"], albumCount=n_alb["n"] if n_alb else 0, value=r["genre"]))
    return _respond(request, root)


@router.get("/rest/getPlaylists")
@router.get("/rest/getPlaylists.view")
def get_playlists(request: Request):
    user, err = _current(request)
    if err:
        return err
    root = N("playlists")
    args: tuple = (user["id"],) if user["role"] != "admin" else ()
    where = "p.owner_id = ?" if args else "1=1"
    for r in db.q(f"""SELECT p.id, p.name, p.owner_id, COUNT(pt.id) AS n, p.created_at, p.updated_at
                      FROM playlists p LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
                      WHERE {where} GROUP BY p.id ORDER BY p.name COLLATE NOCASE""", *args):
        owner = db.q1("SELECT name FROM users WHERE id=?", r["owner_id"])
        root.add(N("playlist", id=f"pl-{r['id']}", name=r["name"], songCount=r["n"],
                   owner=owner["name"] if owner else "", public="false", created=_iso(r["created_at"]),
                   changed=_iso(r["updated_at"])))
    return _respond(request, root)


@router.get("/rest/getPlaylist")
@router.get("/rest/getPlaylist.view")
def get_playlist(request: Request):
    user, err = _current(request)
    if err:
        return err
    pid = _tid(request.query_params.get("id") or "")
    row = db.q1("SELECT * FROM playlists WHERE id=?", pid)
    if not row:
        return _error(request, 70, "Playlist introuvable")
    if user["role"] != "admin" and row["owner_id"] != user["id"]:
        return _error(request, 50, "Playlist d'un autre profil")
    owner = db.q1("SELECT name FROM users WHERE id=?", row["owner_id"])
    node = N("playlist", id=f"pl-{row['id']}", name=row["name"], songCount=0,
             owner=owner["name"] if owner else "", public="false",
             created=_iso(row["created_at"]), changed=_iso(row["updated_at"]))
    total = 0
    for r in db.q("""SELECT t.id FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
                     WHERE pt.playlist_id = ? ORDER BY pt.position, pt.id""", row["id"]):
        tr = M.track_by_id(r["id"])
        if tr:
            node.add(_song(tr))
            total += round(tr["dur"] or 0)
    node.attrs["songCount"] = len(node.kids)
    node.attrs["duration"] = total
    return _respond(request, node)


# --------------------------------------------------------------------------- lecture
def _track_file(tid: int, download: bool) -> FileResponse:
    row = db.q1("SELECT * FROM tracks WHERE id=?", tid)
    if not row or not os.path.exists(row["path"]):
        _404("Titre introuvable")
    ctype = config.AUDIO_TYPES.get(row["ext"], "application/octet-stream")
    headers = {"Cache-Control": "no-cache", "Accept-Ranges": "bytes"}
    if download:
        name = library.safe_name(f'{row["artist"]} - {row["title"]}', "titre")
        headers["Content-Disposition"] = f'attachment; filename="{name}.{row["ext"]}"'
    return FileResponse(row["path"], media_type=ctype, headers=headers)


@router.get("/rest/stream")
@router.get("/rest/stream.view")
def stream(request: Request):
    user, err = _current(request)
    if err:
        return err
    tid = _tid(request.query_params.get("id") or "")
    if tid is None:
        return _error(request, 10, "Paramètre requis manquant : id")
    return _track_file(tid, download=False)


@router.get("/rest/download")
@router.get("/rest/download.view")
def download(request: Request):
    user, err = _current(request)
    if err:
        return err
    tid = _tid(request.query_params.get("id") or "")
    if tid is None:
        return _error(request, 10, "Paramètre requis manquant : id")
    return _track_file(tid, download=True)


@router.get("/rest/getCoverArt")
@router.get("/rest/getCoverArt.view")
def get_cover_art(request: Request):
    user, err = _current(request)
    if err:
        return err
    raw = request.query_params.get("id") or ""
    tid = _tid(raw)
    row = None
    if raw.startswith("tr-") and tid:
        row = db.q1("""SELECT COALESCE(cover_id, (SELECT cover_id FROM albums WHERE id = album_id)) AS cid
                       FROM tracks WHERE id=?""", tid)
    if row is None and tid:
        row = db.q1("SELECT cover_id AS cid FROM albums WHERE id=?", tid)
    if not row or not row["cid"]:
        return _error(request, 70, "Pochette introuvable")
    try:
        size = min(int(request.query_params.get("size") or 300), 1200)
    except ValueError:
        size = 300
    path = covers.thumb_file(row["cid"], size)
    if path:
        return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "public, max-age=86400"})
    data = covers.embed_bytes(row["cid"])
    if not data:
        return _error(request, 70, "Pochette introuvable")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/rest/scrobble")
@router.get("/rest/scrobble.view")
def scrobble(request: Request):
    user, err = _current(request)
    if err:
        return err
    tid = _tid(request.query_params.get("id") or "")
    if tid is None:
        return _error(request, 10, "Paramètre requis manquant : id")
    with users.use(user):
        library.record_play(tid, source="subsonic")
    return _respond(request, N("scrobbleResponse"))


@router.get("/rest/star")
@router.get("/rest/star.view")
def star(request: Request):
    return _set_star(request, True)


@router.get("/rest/unstar")
@router.get("/rest/unstar.view")
def unstar(request: Request):
    return _set_star(request, False)


def _set_star(request: Request, on: bool):
    user, err = _current(request)
    if err:
        return err
    tid = _tid(request.query_params.get("id") or "")
    if tid is None:
        return _error(request, 10, "Paramètre requis manquant : id")
    with users.use(user):
        if on:
            db.x("INSERT OR IGNORE INTO likes(user_id, track_id, liked_at) VALUES(?,?,?)",
                 user["id"], tid, time.time())
        else:
            db.x("DELETE FROM likes WHERE user_id=? AND track_id=?", user["id"], tid)
    return _respond(request, None)


@router.get("/rest/getScanStatus")
@router.get("/rest/getScanStatus.view")
def get_scan_status(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, N("scanStatus", scanning="false" if library.status.get("done") else "true",
                               count=db.q1("SELECT COUNT(*) AS n FROM tracks")["n"]))


@router.get("/rest/startScan")
@router.get("/rest/startScan.view")
def start_scan(request: Request):
    user, err = _current(request)
    if err:
        return err
    library.request_scan()
    return get_scan_status(request)


@router.get("/rest/getPlayQueue")
@router.get("/rest/getPlayQueue.view")
def get_play_queue(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, N("playQueue"))


@router.get("/rest/savePlayQueue")
@router.get("/rest/savePlayQueue.view")
def save_play_queue(request: Request):
    user, err = _current(request)
    if err:
        return err
    return _respond(request, None)
