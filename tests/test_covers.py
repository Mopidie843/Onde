"""Pochettes : téléchargement d'image (réseau simulé), enregistrement, miniatures, et couleur
dominante utilisée comme fond de l'interface."""
from __future__ import annotations

import asyncio
import colorsys
import io
import re

import httpx
import pytest
from PIL import Image

from loom import config, covers, db, net

IMG_URL = "https://img.example.com/cover.jpg"


def jpeg(color=(200, 30, 30), size=(300, 300), fmt="JPEG") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, fmt)
    return buf.getvalue()


def split(colors: list[tuple[tuple[int, int, int], float]], size=100) -> Image.Image:
    """Image en bandes verticales : [(couleur, part de la largeur)]."""
    im = Image.new("RGB", (size, size))
    x = 0
    for color, share in colors:
        w = round(size * share)
        im.paste(color, (x, 0, min(size, x + w), size))
        x += w
    return im


def hls(hex_color: str) -> tuple[float, float, float]:
    r, g, b = (int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return colorsys.rgb_to_hls(r, g, b)


@pytest.fixture
def covers_dirs(fresh_db, tmp_path, monkeypatch):
    monkeypatch.setattr(config, "COVERS_DIR", tmp_path / "covers")
    monkeypatch.setattr(config, "THUMBS_DIR", tmp_path / "thumbs")
    config.COVERS_DIR.mkdir()
    config.THUMBS_DIR.mkdir()
    return tmp_path


# --------------------------------------------------------------------------- téléchargement simulé
def test_fetch_image(http):
    raw = jpeg()
    http.routes[IMG_URL] = httpx.Response(200, headers={"content-type": "image/jpeg"}, content=raw)
    assert covers.fetch_image(IMG_URL) == raw
    req = http.requests[0]
    assert req.headers["user-agent"] == net.UA and "image/" in req.headers["accept"]


def test_fetch_image_rejects_non_images(http):
    http.routes[IMG_URL] = httpx.Response(200, headers={"content-type": "text/html"}, content=b"<html>pub</html>")
    with pytest.raises(ValueError, match="pas vers une image"):
        covers.fetch_image(IMG_URL)


def test_fetch_image_size_limit(http, monkeypatch):
    monkeypatch.setattr(covers, "IMAGE_LIMIT", 1000)
    http.routes[IMG_URL] = httpx.Response(200, content=jpeg(size=(800, 800)))
    with pytest.raises(net.TooLarge):
        covers.fetch_image(IMG_URL)


def test_fetch_image_retries_transient_errors(http):
    answers = iter([httpx.Response(503), httpx.Response(200, content=jpeg())])
    http.routes[IMG_URL] = lambda request: next(answers)
    assert covers.fetch_image(IMG_URL)[:2] == b"\xff\xd8"
    assert len(http.requests) == 2


def test_fetch_image_never_blocks_the_event_loop(http):
    """Appel bloquant refusé dans la boucle asyncio ; la version asynchrone passe par un thread."""
    raw = jpeg()
    http.routes[IMG_URL] = httpx.Response(200, content=raw)

    async def scenario():
        with pytest.raises(RuntimeError):
            covers.fetch_image(IMG_URL)
        return await net.aget_bytes(IMG_URL)

    assert asyncio.run(scenario()) == raw


# --------------------------------------------------------------------------- enregistrement
def test_store_cover_records_color_and_thumbnails(covers_dirs, http):
    http.routes[IMG_URL] = httpx.Response(200, content=jpeg((200, 30, 30)))
    cid = covers.store_cover(covers.fetch_image(IMG_URL))
    assert re.fullmatch(r"[0-9a-f]{24}", cid) and covers.cover_path(cid).is_file()
    row = db.q1("SELECT color, w, h FROM covers WHERE id=?", cid)
    assert (row["w"], row["h"]) == (300, 300) and re.fullmatch(r"#[0-9a-f]{6}", row["color"])
    assert covers.store_cover(jpeg((200, 30, 30))) == cid  # même image : même identifiant
    thumb = covers.thumb_file(cid, 192)
    with Image.open(thumb) as im:
        assert im.size == (192, 192) and im.format == "WEBP"


def test_store_cover_ignores_garbage(covers_dirs):
    assert covers.store_cover(None) is None
    assert covers.store_cover(b"x" * 500) is None
    assert covers.store_cover(jpeg(size=(8, 8))) is None  # trop petite pour une pochette


def test_store_cover_png_with_transparency(covers_dirs):
    buf = io.BytesIO()
    Image.new("RGBA", (64, 64), (0, 0, 255, 0)).save(buf, "PNG")
    cid = covers.store_cover(buf.getvalue())
    with Image.open(covers.cover_path(cid)) as im:
        assert im.format == "JPEG" and im.mode == "RGB"


# --------------------------------------------------------------------------- couleur dominante
def test_dominant_color_format_and_clamping():
    color = covers.dominant_color(Image.new("RGB", (64, 64), (255, 0, 0)))
    assert re.fullmatch(r"#[0-9a-f]{6}", color)
    h, l, s = hls(color)
    assert h < 0.02 or h > 0.98                 # reste rouge
    assert 0.29 <= l <= 0.47 and s <= 0.73      # assombrie et adoucie : lisible sous du texte blanc


def test_dominant_color_prefers_vivid_over_grey():
    color = covers.dominant_color(split([((40, 90, 220), 0.3), ((128, 128, 128), 0.7)]))
    h, _l, s = hls(color)
    assert 0.55 < h < 0.7 and s > 0.4           # le bleu l'emporte sur le gris pourtant majoritaire


def test_dominant_color_ignores_black_borders():
    color = covers.dominant_color(split([((240, 140, 20), 0.2), ((0, 0, 0), 0.8)]))
    h, _l, _s = hls(color)
    assert 0.05 < h < 0.12                      # orange, pas noir


def test_dominant_color_black_cover_stays_usable():
    _h, l, s = hls(covers.dominant_color(Image.new("RGB", (64, 64), (0, 0, 0))))
    assert l >= 0.29 and s < 0.05               # gris foncé, jamais du noir pur


# --------------------------------------------------------------------------- recherche en ligne
def test_search_online_survives_one_source_down(http):
    http.routes["https://itunes.apple.com/search"] = httpx.Response(200, json={"results": [
        {"collectionName": "Album", "artistName": "Artiste",
         "artworkUrl100": "https://is1.mzstatic.com/a/100x100bb.jpg"}]})
    http.routes["https://api.deezer.com/search/album"] = httpx.Response(500)
    out = covers.search_online("Artiste Album")
    assert len(out["results"]) == 1
    assert out["errors"] and out["errors"][0].startswith("Deezer")


def test_search_meta_returns_preview_and_dedupes(http):
    http.routes["https://itunes.apple.com/search"] = httpx.Response(200, json={"results": [
        {"trackName": "Alors on danse", "artistName": "Stromae", "collectionName": "Cheese",
         "artworkUrl100": "https://is1.mzstatic.com/a/100x100bb.jpg",
         "previewUrl": "https://audio.example.com/itunes.m4a", "trackTimeMillis": 210000}]})
    http.routes["https://api.deezer.com/search/track"] = httpx.Response(200, json={"data": [
        {"title": "Alors On Danse", "duration": 209,
         "artist": {"name": "Stromae"}, "album": {"title": "Cheese",
         "cover_medium": "https://e-cdns-images.example.com/medium.jpg",
         "cover_xl": "https://e-cdns-images.example.com/xl.jpg"},
         "preview": "https://cdns-preview.example.com/doublon.mp3"},
        {"title": "Ta Fête", "duration": 191,
         "artist": {"name": "Stromae"}, "album": {"title": "Racine carrée",
         "cover_medium": "https://e-cdns-images.example.com/medium2.jpg",
         "cover_xl": "https://e-cdns-images.example.com/xl2.jpg"},
         "preview": "https://cdns-preview.example.com/deezer.mp3"}]})
    out = covers.search_meta("stromae")
    # le doublon Apple/Deezer (même titre, artiste et album) ne compte qu'une fois
    assert [r["source"] for r in out["results"]] == ["Apple Music", "Deezer"]
    assert out["results"][0]["preview"] == "https://audio.example.com/itunes.m4a"
    assert out["results"][1]["preview"] == "https://cdns-preview.example.com/deezer.mp3"
    assert out["results"][1]["duration"] == 191


def test_search_meta_caches_queries(http):
    http.routes["https://itunes.apple.com/search"] = httpx.Response(200, json={"results": []})
    http.routes["https://api.deezer.com/search/track"] = httpx.Response(200, json={"data": []})
    http.routes["https://api.deezer.com/search/artist"] = httpx.Response(200, json={"data": []})
    covers.search_meta("Stromae")
    covers.search_meta("stromae")
    assert len(http.requests) == 3  # 3 sources, une seule fois : la deuxième frappe sert le cache


def test_search_meta_returns_artists(http):
    http.routes["https://itunes.apple.com/search"] = httpx.Response(200, json={"results": []})
    http.routes["https://api.deezer.com/search/track"] = httpx.Response(200, json={"data": []})
    http.routes["https://api.deezer.com/search/artist"] = httpx.Response(200, json={"data": [
        {"name": "Ninho", "nb_fan": 4200000, "picture_medium": "https://e-cdns.example.com/artist/med.jpg",
         "picture_xl": "https://e-cdns.example.com/artist/xl.jpg"},
        {"name": "Ninho", "nb_fan": 4200000}]})
    out = covers.search_meta("ninho")
    # les artistes remontent à part, sans doublon, avec leur photo de profil
    assert [a["name"] for a in out["artists"]] == ["Ninho"]
    assert out["artists"][0]["cover"].endswith("med.jpg")


def test_deezer_quota_is_retried(http, monkeypatch):
    monkeypatch.setattr(covers, "DEEZER_QUOTA_WAIT", 0.0)
    answers = iter([httpx.Response(200, json={"error": {"code": 4, "message": "Quota limit exceeded"}}),
                    httpx.Response(200, json={"data": [{"id": 1}]})])
    http.routes["https://api.deezer.com/search/album"] = lambda request: next(answers)
    assert covers.deezer_api("https://api.deezer.com/search/album?q=x") == {"data": [{"id": 1}]}


# --------------------------------------------------------------------------- fiche artiste du net
def test_net_artist_fiche(http):
    covers._net_artist_cache.clear()
    http.routes["https://api.deezer.com/search/artist"] = httpx.Response(200, json={"data": [
        {"id": 4050205, "name": "XXXTentacion", "nb_fan": 24000000,
         "picture_medium": "https://e-cdns.example.com/a/med.jpg", "picture_xl": "https://e-cdns.example.com/a/xl.jpg"}]})
    http.routes["https://api.deezer.com/artist/4050205/albums"] = httpx.Response(200, json={"data": [
        {"id": 1, "title": "17", "cover_big": "https://e-cdns.example.com/17.jpg", "release_date": "2017-08-25", "record_type": "album"},
        {"id": 2, "title": "A GHETTO CHRISTMAS CAROL!", "cover_big": "https://e-cdns.example.com/ep.jpg", "release_date": "2017-12-11", "record_type": "ep"},
        {"id": 3, "title": "Look At Me!", "cover_big": "https://e-cdns.example.com/s.jpg", "release_date": "2017-01-01", "record_type": "single"},
    ]})
    http.routes["https://api.deezer.com/artist/4050205/top"] = httpx.Response(200, json={"data": [
        {"id": 10, "title": "SAD!", "duration": 165, "preview": "https://e-cdns.example.com/p.mp3",
         "artist": {"name": "XXXTentacion"}, "album": {"title": "17", "cover_medium": "https://e-cdns.example.com/med.jpg", "cover_xl": "https://e-cdns.example.com/xl.jpg"}},
    ]})
    d = covers.net_artist("xxxtentacion")
    assert d["fans"] == 24000000
    assert d["picture"].endswith("xl.jpg")
    assert [a["kind"] for a in d["albums"]] == ["album", "ep", "single"]
    assert [t["title"] for t in d["tracks"]] == ["SAD!"]


def test_net_artist_inconnu_reste_vide(http):
    covers._net_artist_cache.clear()
    http.routes["https://api.deezer.com/search/artist"] = httpx.Response(200, json={"data": []})
    assert covers.net_artist("artiste totalement inconnu") == {}


def test_net_album_renvoie_la_tracklist(http, monkeypatch):
    """Un album du net cliqué dans la discographie ouvre une vraie page : fiche + titres jouables."""
    monkeypatch.setattr(covers, "net_artist", lambda name: {"name": name, "albums": [
        {"title": "So Close to What", "cover": "https://img.example.com/c.jpg", "year": "2025", "kind": "album", "id": 123},
        {"title": "Titre qui n'a rien à voir", "cover": "", "year": "2024", "kind": "single", "id": 9},
    ]})
    http.routes["https://api.deezer.com/album/123"] = httpx.Response(200, json={
        "title": "So Close to What", "label": "RCA", "release_date": "2025-02-21",
        "cover_xl": "https://img.example.com/xl.jpg", "artist": {"name": "Tate McRae"},
        "genres": {"data": [{"name": "Pop"}]},
        "tracks": {"data": [
            {"title": "Sports car", "duration": 178, "preview": "https://p.example/1.mp3",
             "track_position": 3, "disk_number": 1, "artist": {"name": "Tate McRae"},
             "album": {"cover_medium": "https://img.example.com/m.jpg"}},
            {"title": "It's ok I'm ok", "duration": 165, "preview": "", "track_position": 4,
             "disk_number": 1, "artist": {"name": "Tate McRae"}},
        ]},
    })
    out = covers.net_album("Tate McRae", "so close to what")
    assert out["name"] == "So Close to What"
    assert out["artist"] == "Tate McRae" and out["year"] == "2025" and out["label"] == "RCA"
    assert out["kind"] == "album" and out["cover"] == "https://img.example.com/xl.jpg"
    assert [t["title"] for t in out["tracks"]] == ["Sports car", "It's ok I'm ok"]
    assert out["tracks"][0]["preview"] == "https://p.example/1.mp3"
    assert out["tracks"][0]["album"] == "So Close to What"


def test_net_album_inconnu_reste_vide(http, monkeypatch):
    monkeypatch.setattr(covers, "net_artist", lambda name: {"name": name, "albums": []})
    assert covers.net_album("Personne", "Nulle part") == {}
    assert covers.net_album("", "") == {}
