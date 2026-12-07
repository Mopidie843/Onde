"""Titres du net : écoute en direct (flux relayé par le serveur), like ou ajout en playlist qui
téléchargent tout seuls, et radio « même style » pour l'enchaînement automatique."""
from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from loom import config, covers, db, main, net_stream, net_wants


@pytest.fixture
def app(fresh_db, monkeypatch):
    db.x("INSERT INTO albums(id, key, name, artist) VALUES(1, 'a', 'Album', 'Artiste')")
    for i in (1, 2):
        db.x("INSERT INTO tracks(id, path, title, artist, album_id, search) VALUES(?,?,?,?,1,?)",
             i, f"/m/{i}.mp3", f"Titre {i}", "Artiste", f"titre {i}")
    return TestClient(main.app)


def _fake_download(monkeypatch, result=None, exc=None):
    """Remplace le téléchargeur : à l'appel, le titre 10 « existe » désormais."""
    calls = []

    def fake(query):
        calls.append(query)
        if exc:
            raise exc
        db.x("INSERT OR IGNORE INTO albums(id, key, name, artist) VALUES(1, 'a', 'Album', 'Stromae')")
        if not db.q1("SELECT id FROM tracks WHERE id=10"):
            db.x("INSERT INTO tracks(id, path, title, artist, album_id, search) VALUES(10, '/m/10.mp3', "
                 "'Alors on danse', 'Stromae', 1, 'alors on danse stromae')")
        return result or {"status": "added", "track": {"id": 10, "title": "Alors on danse", "artist": "Stromae"}}

    monkeypatch.setattr(net_wants.downloader, "search_download", fake)
    return calls


def test_like_downloads_then_likes(fresh_db, monkeypatch):
    calls = _fake_download(monkeypatch)
    out = net_wants.request("like", "Alors On Danse", "Stromae", background=False)
    assert out["status"] == "done" and out["track_id"] == 10
    assert calls == ["Stromae - Alors On Danse"]
    assert db.q1("SELECT COUNT(*) n FROM likes WHERE track_id=10")["n"] == 1


def test_playlist_want_reuses_the_download(fresh_db, monkeypatch):
    pid = db.x("INSERT INTO playlists(id, name, owner_id, created_at, updated_at) VALUES(5, 'Soirée', 1, 1, 1)").lastrowid
    calls = _fake_download(monkeypatch)
    net_wants.request("like", "Alors on danse", "Stromae", background=False)
    out = net_wants.request("playlist", "Alors on danse", "Stromae", playlist_id=pid, background=False)
    assert out["status"] == "done"
    assert len(calls) == 1  # déjà téléchargé pour le like : la playlist ne le retélécharge pas
    assert db.q1("SELECT track_id FROM playlist_tracks WHERE playlist_id=5")["track_id"] == 10


def test_download_failure_is_kept(fresh_db, monkeypatch):
    _fake_download(monkeypatch, exc=RuntimeError("aucun résultat trouvé"))
    out = net_wants.request("download", "Introuvable", "Personne", background=False)
    assert out["status"] == "error" and "aucun résultat" in out["error"]
    assert db.q1("SELECT COUNT(*) n FROM tracks WHERE id=10")["n"] == 0


def test_same_pending_want_is_not_duplicated(fresh_db, monkeypatch):
    calls = _fake_download(monkeypatch)
    monkeypatch.setattr(net_wants, "_enqueue", lambda rid: None)  # le téléchargement reste en file
    a = net_wants.request("like", "Alors on danse", "Stromae")
    b = net_wants.request("like", "Alors on danse", "Stromae")
    assert a["id"] == b["id"]
    assert len(calls) == 0  # mis en file une seule fois : le téléchargement partira une seule fois


def test_net_want_api(app, monkeypatch):
    calls = _fake_download(monkeypatch)
    monkeypatch.setattr(net_wants, "_enqueue", lambda rid: net_wants._process(rid))  # synchrone
    c = TestClient(main.app)  # accès libre : tout le monde admin
    r = c.post("/api/net/want", json={"action": "like", "title": "Alors on danse", "artist": "Stromae"})
    assert r.status_code == 200 and r.json()["status"] == "done", r.text
    assert c.get("/api/net/wants").json()[0]["track_id"] == 10
    r = c.post("/api/net/want", json={"action": "n'importe quoi", "title": "x"})
    assert r.status_code == 400


def test_resolve_caches_until_forget(monkeypatch):
    calls = []
    monkeypatch.setattr(net_stream, "_extract",
                        lambda q: calls.append(q) or {"url": "https://flux.example/a", "dur": 200, "title": q})
    a = net_stream.resolve("Alors on danse", "Stromae")
    b = net_stream.resolve("alors on danse", "STROMAE")  # accents et casse : même titre
    assert a is b and len(calls) == 1
    net_stream.forget("Alors on danse", "Stromae")
    net_stream.resolve("Alors on danse", "Stromae")
    assert len(calls) == 2


def test_net_stream_relays_range(app, monkeypatch):
    monkeypatch.setattr(net_stream, "resolve",
                        lambda title, artist="": {"url": "https://flux.example/audio", "dur": 200, "title": title})

    def fake_stream(url, *, read_timeout=20.0, headers=None):
        assert url == "https://flux.example/audio"
        rng = bool(headers)

        class Resp:
            status_code = 206 if rng else 200
            headers = ({"content-type": "audio/mp4", "content-length": "10", "content-range": "bytes 0-9/100"}
                       if rng else {"content-type": "audio/mp4", "content-length": "100"})

            def iter_bytes(self, n):
                yield b"0123456789"

        class Ctx:
            def __enter__(self):
                return Resp()

            def __exit__(self, *a):
                return False

        return Ctx()

    monkeypatch.setattr(main.net, "stream", fake_stream)
    c = TestClient(main.app)
    r = c.get("/api/net/stream", params={"title": "Alors on danse", "artist": "Stromae"},
              headers={"range": "bytes=0-9"})
    assert r.status_code == 206 and r.content == b"0123456789"
    assert r.headers["content-range"] == "bytes 0-9/100"
    assert c.get("/api/net/stream", params={"title": " "}).status_code == 400


def test_net_radio_uses_artist_radio(http):
    http.routes["https://api.deezer.com/search/artist"] = httpx.Response(200, json={"data": [{"id": 42}]})
    http.routes["https://api.deezer.com/artist/42/radio"] = httpx.Response(200, json={"data": [
        {"title": "Alors on danse", "duration": 209, "artist": {"name": "Stromae"},
         "album": {"title": "Cheese", "cover_medium": "https://img.example/m.jpg"}},
        {"title": "", "duration": 10, "artist": {"name": "x"}, "album": {}},  # ignoré (sans titre)
    ]})
    out = covers.net_radio("Stromae")
    assert len(out) == 1
    assert out[0] == {"title": "Alors on danse", "artist": "Stromae", "album": "Cheese",
                      "dur": 209, "thumb": "https://img.example/m.jpg"}


def test_net_radio_falls_back_to_track_search(http):
    http.routes["https://api.deezer.com/search/artist"] = httpx.Response(500)
    http.routes["https://api.deezer.com/search/track"] = httpx.Response(200, json={"data": [
        {"title": "Ta Fête", "duration": 191, "artist": {"name": "Stromae"}, "album": {}}]})
    out = covers.net_radio("Stromae")
    assert out[0]["title"] == "Ta Fête" and out[0]["dur"] == 191
    assert covers.net_radio("  ") == []


def test_net_lyrics_from_lrclib(http, monkeypatch):
    from loom import lyrics
    monkeypatch.setattr(lyrics, "from_lrclib",
                        lambda title, artist, album, duration: {"synced": "[00:01.00] Coucou", "plain": None, "source": "lrclib"})
    c = TestClient(main.app)
    r = c.get("/api/net/lyrics", params={"title": "Alors on danse", "artist": "Stromae", "duration": 209})
    assert r.json()["found"] and r.json()["synced"].startswith("[00:01.00]")


def test_net_lyrics_not_found_and_offline(http, monkeypatch):
    from loom import lyrics
    monkeypatch.setattr(lyrics, "from_lrclib", lambda *a: None)
    c = TestClient(main.app)
    out = c.get("/api/net/lyrics", params={"title": "Introuvable"}).json()
    assert out["found"] is False and out["source"] is None
    monkeypatch.setattr(lyrics, "from_lrclib", lambda *a: (_ for _ in ()).throw(OSError("plus de réseau")))
    out = c.get("/api/net/lyrics", params={"title": "Introuvable"}).json()
    assert out["found"] is False and out["offline"] is True


def test_net_spotify_title(http):
    c = TestClient(main.app)
    http.routes["https://open.spotify.com/oembed"] = httpx.Response(200, json={"title": "Shape of My Heart"})
    r = c.get("/api/net/spotify-title", params={"url": "spotify:track:2Os2K1BhLWvSOnP2bBAsDz"})
    assert r.json()["title"] == "Shape of My Heart"
    r = c.get("/api/net/spotify-title", params={"url": "https://open.spotify.com/track/2Os2K1BhLWvSOnP2bBAsDz?si=abc"})
    assert r.json()["title"] == "Shape of My Heart"
    assert c.get("/api/net/spotify-title", params={"url": "https://youtube.com/watch?v=x"}).status_code == 400


def test_net_spotify_title_unreachable(http):
    c = TestClient(main.app)
    r = c.get("/api/net/spotify-title", params={"url": "spotify:track:2Os2K1BhLWvSOnP2bBAsDz"})
    assert r.status_code == 200 and r.json()["title"] == ""
