"""Vidéos YouTube et Podcasts : lecture des flux RSS, abonnement/dédoublonnage,
et les nouvelles routes API (validation des entrées, liste des abonnements)."""
from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from loom import main, podcasts

RSS = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel>
  <title>Le Podcast du Samedi Soir</title>
  <itunes:author>Studio Test</itunes:author>
  <itunes:image href="https://cdn.example/cover.jpg"/>
  <description>Des conversations sans prise de tete.</description>
  <item>
    <guid>ep-001</guid>
    <title>Episode 1 : le debut</title>
    <pubDate>Mon, 06 Jan 2025 10:00:00 +0100</pubDate>
    <itunes:duration>1:02:03</itunes:duration>
    <enclosure url="https://cdn.example/ep1.mp3" length="54000000" type="audio/mpeg"/>
  </item>
  <item>
    <guid>ep-002</guid>
    <title>Episode 2 : la suite</title>
    <pubDate>Mon, 13 Jan 2025 10:00:00 CET</pubDate>
    <itunes:duration>35:12</itunes:duration>
    <enclosure url="https://cdn.example/ep2.mp3" length="32000000" type="audio/mpeg"/>
  </item>
  <item>
    <title>Sans fichier audio : ignore</title>
  </item>
</channel>
</rss>"""


def test_parse_feed():
    feed = podcasts.parse_feed(RSS)
    assert feed["title"] == "Le Podcast du Samedi Soir"
    assert feed["author"] == "Studio Test"
    assert feed["cover"] == "https://cdn.example/cover.jpg"
    assert len(feed["episodes"]) == 2  # l'item sans enclosure est ignoré
    ep1, ep2 = feed["episodes"]
    assert ep1["guid"] == "ep-001" and ep1["title"] == "Episode 1 : le debut"
    assert ep1["duration"] == 3723  # 1:02:03
    assert ep1["url"] == "https://cdn.example/ep1.mp3" and ep1["mime"] == "audio/mpeg"
    assert ep2["duration"] == 35 * 60 + 12
    assert ep1["published"] > 0 and ep1["published"] > ep2["published"] - 10**9


def test_parse_feed_rejects_junk():
    with pytest.raises(RuntimeError):
        podcasts.parse_feed(b"<html><body>ce n'est pas un flux</body></html>")
    with pytest.raises(RuntimeError):
        podcasts.parse_feed(b"pas du xml")


def test_subscribe_then_refresh_no_duplicates(fresh_db, monkeypatch):
    monkeypatch.setattr(podcasts, "_fetch", lambda url: RSS)
    out = podcasts.subscribe("https://feeds.example/lepodcast.rss")
    assert out["title"] == "Le Podcast du Samedi Soir"
    assert out["episodes"] == 2 and out["added"] == 2

    # re-souscription + refresh : rien ne se duplique (dédoublonnage par guid)
    again = podcasts.subscribe("https://feeds.example/lepodcast.rss")
    assert again["id"] == out["id"] and again["added"] == 0 and again["episodes"] == 2
    assert podcasts.refresh(out["id"]) == 0
    assert len(podcasts.episodes(out["id"])) == 2


def test_podcast_api_routes(fresh_db, monkeypatch):
    monkeypatch.setattr(main, "_check_public_url", lambda url: None)  # pas de DNS en test
    monkeypatch.setattr(podcasts, "_fetch", lambda url: RSS)
    c = TestClient(main.app)  # accès libre : tout le monde admin

    r = c.post("/api/podcasts", json={"url": "pas une url"})
    assert r.status_code == 400

    r = c.post("/api/podcasts", json={"url": "https://feeds.example/lepodcast.rss"})
    assert r.status_code == 200 and r.json()["added"] == 2, r.text
    pid = r.json()["id"]

    r = c.get("/api/podcasts")
    assert r.status_code == 200 and r.json()["podcasts"][0]["id"] == pid

    r = c.get(f"/api/podcasts/{pid}/episodes")
    eps = r.json()["episodes"]
    assert len(eps) == 2 and eps[0]["guid"] == "ep-002"  # le plus récent en premier

    r = c.get(f"/api/podcasts/episodes/{eps[0]['id']}")
    assert r.status_code == 200 and r.json()["show"] == "Le Podcast du Samedi Soir"

    r = c.post(f"/api/podcasts/{pid}/refresh")
    assert r.status_code == 200 and r.json()["added"] == 0

    r = c.delete(f"/api/podcasts/{pid}")
    assert r.status_code == 200
    assert c.get(f"/api/podcasts/{pid}/episodes").status_code == 404


def test_videos_bad_id_is_rejected(fresh_db):
    c = TestClient(main.app)
    r = c.get("/api/videos/../../etc/stream")
    assert r.status_code in (400, 404)
    r = c.get("/api/videos/search")  # recherche vide
    assert r.status_code == 400


# ----------------------------------------------------------------- podcasts : recherche
def test_podcasts_search_route(fresh_db, monkeypatch):
    from loom import net
    monkeypatch.setattr(net, "get_json", lambda url, **kw: {"results": [
        {"trackName": "Transfert", "artistName": "Slate.fr", "feedUrl": "https://feeds.example/transfert.xml",
         "artworkUrl600": "https://img.example/t.jpg", "trackCount": 740},
        {"trackName": "Sans flux", "artistName": "X"},  # pas de feedUrl : ignoré
    ]})
    c = TestClient(main.app)
    r = c.get("/api/podcasts/search")
    assert r.status_code == 400  # recherche vide
    r = c.get("/api/podcasts/search", params={"q": "transfert"})
    assert r.status_code == 200, r.text
    out = r.json()["podcasts"]
    assert len(out) == 1 and out[0]["title"] == "Transfert"
    assert out[0]["url"] == "https://feeds.example/transfert.xml" and out[0]["count"] == 740


# ----------------------------------------------------------------- vidéos : playlist HLS
def test_video_playlist_is_rewritten(fresh_db, monkeypatch):
    from loom import net, videos
    monkeypatch.setattr(videos, "resolve", lambda vid: {"url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1/ei/x/itag/232", "title": "T", "dur": 10})
    m3u8 = "\n".join([
        "#EXTM3U", "#EXT-X-VERSION:3", "#EXTINF:4.0,",
        "https://rr4---sn-a5mlrnek.googlevideo.com/videoplayback/id/abc/itag/232/seg.ts",
        "#EXTINF:4.0,",
        "/relative/seg2.ts",
    ]) + "\n"
    monkeypatch.setattr(net, "get_text", lambda url, **kw: m3u8)
    c = TestClient(main.app)
    r = c.get("/api/videos/8nW4jypamrA/stream")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/vnd.apple.mpegurl")
    lines = r.text.splitlines()
    assert lines[3].startswith("/api/videos/proxy?u=")  # segment absolu → relais
    assert "videoplayback" in lines[3]
    from urllib.parse import parse_qs, urlsplit, unquote
    u = parse_qs(urlsplit(lines[3]).query)["u"][0]
    assert u == "https://rr4---sn-a5mlrnek.googlevideo.com/videoplayback/id/abc/itag/232/seg.ts"
    assert lines[5].startswith("/api/videos/proxy?u=")  # segment relatif → absolu puis relais
    u2 = parse_qs(urlsplit(lines[5]).query)["u"][0]
    assert u2.startswith("https://manifest.googlevideo.com/relative/seg2.ts")


def test_video_relay_rejects_foreign_hosts(fresh_db):
    from loom import videos
    with pytest.raises(ValueError):
        videos.relay("https://evil.example.com/seg.ts")
    with pytest.raises(ValueError):
        videos._proxy_url("https://evil.example.com/seg.ts")
    # les sous-domaines googlevideo sont acceptés
    kind, data = videos.relay("https://rr4---sn-a5mlrnek.googlevideo.com/videoplayback/x")
    assert kind == "media" and data.endswith("/videoplayback/x")


def test_video_proxy_forwards_range(fresh_db, monkeypatch):
    """Le Range demandé par le lecteur (hls.js) doit être transmis à Google."""
    from urllib.parse import quote

    from loom import net

    captured = {}

    class FakeResp:
        status_code = 206
        headers = {"Content-Type": "video/mp2t", "Content-Range": "bytes 0-99/1000"}

        def iter_bytes(self, n):
            yield b"x" * 100

    class FakeCtx:
        def __enter__(self):
            return FakeResp()

        def __exit__(self, *a):
            return False

    def fake_stream(url, *, read_timeout=20.0, headers=None):
        captured["url"] = url
        captured["headers"] = headers or {}
        return FakeCtx()

    monkeypatch.setattr(net, "stream", fake_stream)
    c = TestClient(main.app)
    seg = "https://rr4---sn-a5mlrnek.googlevideo.com/videoplayback/id/abc/seg.ts"
    r = c.get(f"/api/videos/proxy?u={quote(seg, safe='')}", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206
    assert captured["headers"].get("Range") == "bytes=0-99"
    assert r.headers.get("content-range") == "bytes 0-99/1000"


def test_video_proxy_without_range_is_200(fresh_db, monkeypatch):
    """Sans Range demandé : réponse 200 simple, pas de 206 incohérent."""
    from urllib.parse import quote

    from loom import net

    class FakeResp:
        status_code = 200
        headers = {"Content-Type": "video/mp2t"}

        def iter_bytes(self, n):
            yield b"x"

    class FakeCtx:
        def __enter__(self):
            return FakeResp()

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(net, "stream", lambda url, **kw: FakeCtx())
    c = TestClient(main.app)
    seg = "https://rr4---sn-a5mlrnek.googlevideo.com/videoplayback/id/abc/seg.ts"
    r = c.get(f"/api/videos/proxy?u={quote(seg, safe='')}")
    assert r.status_code == 200


def test_podcasts_search_is_french(fresh_db, monkeypatch):
    """La recherche catalogue doit viser le store français (country=FR)."""
    from loom import net

    seen = {}

    def fake_get_json(url, **kw):
        seen["url"] = url
        return {"results": []}

    monkeypatch.setattr(net, "get_json", fake_get_json)
    c = TestClient(main.app)
    r = c.get("/api/podcasts/search", params={"q": "transfert"})
    assert r.status_code == 200
    assert "country=FR" in seen["url"]


def test_videos_account_route(fresh_db, monkeypatch, tmp_path):
    """Le statut du compte YouTube dépend de la présence de cookies.txt dans data."""
    from loom import config, videos

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    c = TestClient(main.app)
    assert c.get("/api/videos/account").json() == {"connected": False, "valid": True}
    # fichier au bon format Netscape (lignes domaine + 6+ champs tabulés)
    (tmp_path / "cookies.txt").write_text(
        "# Netscape HTTP Cookie File\n"
        ".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN\tok\n", encoding="utf-8")
    assert c.get("/api/videos/account").json() == {"connected": True, "valid": True}
    assert videos._cookies_opts()["cookiefile"] == str(tmp_path / "cookies.txt")
    # fichier pas au bon format (ex. export JSON ou HTML) : connecté mais invalide
    (tmp_path / "cookies.txt").write_text('{"cookies": []}\n', encoding="utf-8")
    assert c.get("/api/videos/account").json() == {"connected": True, "valid": False}


def test_video_master_playlist_has_audio(fresh_db, monkeypatch):
    """Le son est dans une playlist séparée chez YouTube : le manifeste doit combiner les deux."""
    from urllib.parse import parse_qs, urlsplit

    from loom import net, videos

    monkeypatch.setattr(videos, "resolve", lambda vid: {
        "url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1/itag/232",
        "audio_url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1/itag/234",
        "title": "T", "dur": 10})
    monkeypatch.setattr(net, "get_text", lambda url, **kw: (
        "#EXTM3U\n#EXTINF:4.0,\nhttps://rr4---sn-a5mlrnek.googlevideo.com/videoplayback/seg1.ts\n"))
    c = TestClient(main.app)
    r = c.get("/api/videos/8nW4jypamrA/stream")
    assert r.status_code == 200, r.text
    lines = r.text.splitlines()
    assert lines[0] == "#EXTM3U"
    assert "#EXT-X-MEDIA:TYPE=AUDIO" in lines[1] and 'URI="/api/videos/proxy?u=' in lines[1]
    assert 'AUDIO="aud"' in lines[2]
    assert lines[3].startswith("/api/videos/proxy?u=")
    # l'URI audio décodée pointe bien vers le manifeste audio (itag 234)
    from urllib.parse import unquote
    u = parse_qs(urlsplit(lines[1].split('URI="')[1].rstrip('"')).query)["u"][0]
    assert "itag/234" in u


def test_podcast_episode_stream_e2e(fresh_db, monkeypatch):
    """Abonnement → épisodes → flux de l'épisode : le chemin complet du navigateur."""
    from loom import net

    monkeypatch.setattr(main, "_check_public_url", lambda url: None)  # pas de DNS en test
    monkeypatch.setattr(podcasts, "_fetch", lambda url: RSS)
    c = TestClient(main.app)
    r = c.post("/api/podcasts", json={"url": "https://feeds.example/pod.xml"})
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    eps = c.get(f"/api/podcasts/{pid}/episodes").json()["episodes"]
    assert len(eps) == 2  # l'item sans enclosure est ignoré
    eid = eps[0]["id"]

    class FakeResp:
        status_code = 200
        headers = {"Content-Type": "audio/mpeg", "Content-Length": "65536", "Accept-Ranges": "bytes"}

        def iter_bytes(self, n):
            yield b"A" * 65536

    class FakeCtx:
        def __enter__(self):
            return FakeResp()

        def __exit__(self, *a):
            return False

    seen = {}
    def fake_stream(url, *, read_timeout=20.0, headers=None):
        seen["url"], seen["headers"] = url, headers
        return FakeCtx()

    monkeypatch.setattr(net, "stream", fake_stream)
    # exactement ce que fait le lecteur : GET /api/podcasts/episodes/<id sans préfixe>/stream
    r = c.get(f"/api/podcasts/episodes/{eid}/stream", headers={"Range": "bytes=0-65535"})
    assert r.status_code == 200, r.text
    assert len(r.content) == 65536
    assert seen["headers"] == {"Range": "bytes=0-65535"}
    # et l'ancienne URL cassée (pod:123) donne bien une erreur, pas un silence
    r2 = c.get("/api/podcasts/episodes/pod:123/stream")
    assert r2.status_code in (400, 404, 422)
