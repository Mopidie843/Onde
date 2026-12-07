// Pages de l'application.
import { api, emit, netId, cacheNetTrack, reversedKeys } from "./api.js";
import {
  $, $$, esc, enc, icon, fmtTime, fmtLong, fmtNum, plural, cover, coverImg, likedCover, greeting, hue, debounce, isTouch, storage,
} from "./util.js";
import {
  trackList, albumCard, artistCard, playlistCard, shelf, grid, hero, actionBar, emptyState,
  playlistCover, lists, flushLists, mixCard, mountGrid, filterBox, bindFilter,
} from "./components.js";
import { editAlbum, coverDialog, editPlaylist, deletePlaylist, download, playlistSubmenu, addToPlaylist, createPlaylist } from "./dialogs.js";
import { openMenu, makeSortable, toast, toastError, openModal } from "./ui.js";
import { renderImport } from "./upload.js";
import { askTrack } from "./asks.js";
import { publicBase, copy } from "./profiles.js";
import { canImport, isAdmin, currentUser } from "./profiles.js";
import { offline } from "./offline.js";
import { smartCover } from "./smart.js";

let page = null; // { setColor, setTopTitle, player, info }
export function bindViews(ctx) { page = ctx; }

const DEFAULT_C = "#3a2f66";

// ---------------------------------------------------------------- accueil
export async function home(el) {
  const d = await api.get("/api/home");
  const s = d.stats;
  document.title = "Loom";
  if (!s.tracks) {
    page.setColor(DEFAULT_C);
    el.innerHTML = `<div class="page">${emptyState("logo", "Bienvenue sur Loom",
      "Ta bibliothèque est vide. Importe tes MP3 depuis ce téléphone ou cet ordinateur : glisse-les dans la fenêtre ou choisis des fichiers.",
      `<a class="btn primary" href="#/import">${icon("upload")} Importer de la musique</a>
       <p class="dim" style="margin-top:22px;font-size:13px">Tu peux aussi copier tes dossiers dans <code>${esc(page.info?.musicDir || "~/Musique")}</code> sur le Raspberry Pi.</p>`)}</div>`;
    return;
  }
  const quick = [];
  const seen = new Set();
  if (d.lastTrack) {
    const lt = d.lastTrack;
    quick.push({ href: `#/album/${lt.albumId}`, name: `${lt.title} · ${lt.artist}`, cover: cover(lt.cover, 96, lt.title, "disc"), key: `track:${lt.id}`, color: lt.color });
    seen.add(lt.albumId);
  }
  if (s.liked) quick.push({ href: "#/liked", name: "Titres likés", cover: likedCover(), key: "liked", color: "#4b2fd8" });
  for (const p of d.playlists.slice(0, 3)) quick.push({ href: `#/playlist/${p.id}`, name: p.name, cover: playlistCover(p, 96), key: `playlist:${p.id}`, color: p.color });
  for (const a of [...d.recentlyPlayed, ...d.recentAlbums]) {
    if (quick.length >= 8) break;
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    quick.push({ href: `#/album/${a.id}`, name: a.single ? `Singles · ${a.artist}` : a.name, cover: cover(a.cover, 96, a.name, "disc"), key: `album:${a.id}`, color: a.color });
  }
  const baseColor = quick.find((q) => q.color)?.color || DEFAULT_C;
  page.setColor(baseColor);
  const qt = (q) => `<div class="qt" data-color="${esc(q.color || "")}"><div class="qt-cover">${q.cover}</div><a class="card-link qt-name ell" href="${q.href}">${esc(q.name)}</a><button class="fab" data-play="${esc(q.key)}" aria-label="Lire">${icon("play")}</button></div>`;
  // deux styles d'accueil (Réglages → Style d'interface) : Spotify (salutation + tuiles) ou
  // Apple Music (« Écouter maintenant », grande carte « Remis au premier plan », sections aérées)
  const am = document.documentElement.dataset.npstyle === "apple";
  const first = d.recentlyPlayed[0] || d.recentAlbums[0] || null;
  const heroCard = am && (d.lastTrack || first) ? (() => {
    const t = d.lastTrack;
    const c = t ? cover(t.cover, 192, t.title, "disc") : cover(first.cover, 192, first.name, "disc");
    const key = t ? `track:${t.id}` : `album:${first.id}`;
    return `<a class="am-hero" href="${t ? `#/album/${t.albumId}` : `#/album/${first.id}`}" data-color="${esc((t || first).color || "")}">
      <span class="am-cv">${c}</span>
      <span class="am-tx"><small>Remis au premier plan</small><b class="ell">${esc(t ? t.title : first.name)}</b><span class="ell">${esc(t ? t.artist : first.artist)}</span></span>
      <button class="fab" data-play="${esc(key)}" aria-label="Lire">${icon("play")}</button></a>`;
  })() : "";
  // carte « Jam du soir » (statut en mémoire 30 s : changer d'onglet ne martèle pas l'API)
  if (!homeJam.ts || Date.now() - homeJam.ts > 30000) {
    try { const j = await api.get("/api/jam");
      homeJam = { ts: Date.now(), state: j.active ? { active: true, participants: j.participants } : { active: false } };
    } catch { homeJam = { ts: Date.now(), state: { active: false } }; }
  }
  const jamHero = (j) => `<a class="jam-hero${j.active ? " on" : ""}" href="#/jam">
    <span class="jh-ic">${icon("qr")}</span>
    <span class="jh-tx"><b>Jam du soir</b><span>${j.active ? `${plural(j.participants, "personne", "personnes")} en ligne — ta soirée tourne` : "Tes potes ajoutent des titres depuis leur téléphone, sans compte"}</span></span>
    <span class="jh-go">${icon("next")}</span></a>`;
  const topTracks = d.topTracks.length
    ? `<section class="section"><div class="sec-head"><h2>Tes titres du moment</h2></div>${trackList(d.topTracks.slice(0, 5), { ctx: { key: "top", label: "Tes titres du moment", href: "#/", kind: "tes favoris" }, head: false, added: false })}</section>` : "";
  const wrapped = `<a class="wrapped" href="#/stats"><span class="w-year">${new Date().getFullYear()}</span>
    <span class="w-tx"><b>Tes sons de l'année</b><span>Ta saison musicale, chiffres à l'appui</span></span>
    <span class="w-go">${icon("next")}</span></a>`;
  const tabs = {
    tout: () => am
      ? `${heroCard}
        ${shelf("Lancés récemment", [...d.recentlyPlayed, ...d.recentAlbums].slice(0, 12).map((a) => albumCard(a)))}
        ${shelf("Fait pour toi", (d.mixes || []).map(mixCard))}
        ${topTracks}
        ${wrapped}`
      : `<div class="quick">${quick.map(qt).join("")}</div>
      ${wrapped}
      ${shelf("Tes mixes", (d.mixes || []).map(mixCard), "#/library/playlists")}
      ${shelf("Écoutés récemment", d.recentlyPlayed.map((a) => albumCard(a)), "#/library/albums")}
      ${topTracks}`,
    musique: () => `${shelf("Ajoutés récemment", d.recentAlbums.map((a) => albumCard(a)), "#/library/albums")}
      ${shelf("Tes artistes", d.artists.map(artistCard), "#/library/artists")}
      ${topTracks}
      ${shelf("À redécouvrir", d.randomAlbums.map((a) => albumCard(a)))}`,
    jam: () => `${jamHero(homeJam.state)}
      <section class="section"><div class="sec-head"><h2>Comment ça marche</h2></div>
        <div class="jam-steps">
          <div><b>1.</b> Tu lances la soirée : Loom crée un lien avec QR code.</div>
          <div><b>2.</b> Tes potes le scannent (même Wi-Fi) : ils arrivent sur Loom, sans compte ni appli.</div>
          <div><b>3.</b> Ils ajoutent des titres à ta file, tu gardes la télécommande.</div>
        </div></section>
      ${shelf("À mettre ce soir", d.playlists.map(playlistCard), "#/library/playlists")}`,
  };
  const cur = tabs[storage.get("loom.homeTab", "tout")] ? storage.get("loom.homeTab", "tout") : "tout";
  el.innerHTML = `<div class="page">
    ${am
      ? `<div class="am-head"><h1 class="am-title">Écouter maintenant</h1><a class="sp-av" href="#/settings" aria-label="Réglages">${esc((currentUser().name || "L")[0].toUpperCase())}</a></div>`
      : `<div class="sp-head"><a class="sp-av" href="#/settings" aria-label="Ton profil">${esc((currentUser().name || "L")[0].toUpperCase())}</a><a class="sp-search" href="#/search">${icon("search")}<span>Que veux-tu écouter ?</span></a></div>
    <div class="sp-greet">${greeting()}</div>`}
    <div class="home-tabs">
      <button class="on" data-tab="tout">Tout</button>
      <button data-tab="musique">Musique</button>
      <button data-tab="jam">Jam</button>
    </div>
    <div id="home-body">${tabs[cur]()}</div></div>`;
  const bindQt = () => {
    if (isTouch()) return;
    $$(".qt", el).forEach((q) => {
      q.addEventListener("pointerenter", () => q.dataset.color && page.setColor(q.dataset.color));
      q.addEventListener("pointerleave", () => page.setColor(baseColor));
    });
  };
  $$(".home-tabs button", el).forEach((b) => b.addEventListener("click", () => {
    storage.set("loom.homeTab", b.dataset.tab);
    $$(".home-tabs button", el).forEach((x) => x.classList.toggle("on", x === b));
    const body = $("#home-body", el);
    if (body) body.innerHTML = tabs[b.dataset.tab] ? tabs[b.dataset.tab]() : tabs.tout();
    flushLists(el);
    bindQt();
  }));
  bindQt();
}

let homeJam = { ts: 0, state: { active: false } };

// ---------------------------------------------------------------- Jam du soir (page de l'onglet Jam)
export async function jamView(el) {
  document.title = "Jam · Loom";
  page.setColor("#3a2440");
  const j = await api.get("/api/jam").catch(() => ({ active: false }));
  let pls = [];
  try { pls = await api.get("/api/playlists"); } catch { /* tant pis : la page reste utile */ }
  el.innerHTML = `<div class="page">
    <h1 class="page-title">Jam du soir</h1>
    <div class="settings-card jam-hero-lg${j.active ? " on" : ""}">
      <span class="jh-ic big">${icon("qr")}</span>
      <div class="sc-text"><h3>${j.active ? "Ta soirée est lancée" : "Ce soir, on écoute ensemble"}</h3>
        <p class="muted">${j.active ? `${plural(j.participants, "personne", "personnes")} en ligne. Tes potes scannent le code, cherchent dans ta bibliothèque et ajoutent des titres à la file — sans compte ni appli. Un invité peut aussi piloter la lecture depuis son téléphone.`
          : "Lance une soirée : un QR code s'affiche, tes potes le scannent (même Wi-Fi) et ajoutent des titres à ta file depuis leur téléphone. Sans compte ni appli."}</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn white" data-jam-open>${icon("qr", "sm")} ${j.active ? "Voir le QR code" : "Lancer une soirée"}</button>
        ${j.active ? `<button class="btn danger" data-jam-stop>${icon("close", "sm")} Arrêter</button>` : ""}
      </div>
    </div>
    <section class="section"><div class="sec-head"><h2>Comment ça marche</h2></div>
      <div class="jam-steps">
        <div><b>1.</b> Tu lances la soirée : Loom crée un lien avec QR code.</div>
        <div><b>2.</b> Tes potes le scannent depuis l'appareil photo (même Wi-Fi) : ils arrivent sur Loom, sans compte ni appli.</div>
        <div><b>3.</b> Ils cherchent dans ta bibliothèque et ajoutent à la file ; toi tu gardes la télécommande (et un invité peut piloter la lecture).</div>
      </div></section>
    ${shelf("À mettre ce soir", pls.map(playlistCard), "#/library/playlists")}
  </div>`;
  $("[data-jam-open]", el)?.addEventListener("click", () => openJam());
  $("[data-jam-stop]", el)?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    await api.del("/api/jam").catch(() => {});
    homeJam = { ts: 0, state: { active: false } };
    toast("Soirée terminée : le lien ne marche plus");
    page.refresh();
  });
}

// ---------------------------------------------------------------- recherche
let searchSeq = 0;
export async function search(el, [raw = ""]) {
  const q0 = decodeURIComponent(raw);
  document.title = "Rechercher · Loom";
  page.setColor("#26232f");
  el.innerHTML = `<div class="page">
    <div class="search-top"><label class="search-box">${icon("search")}<input id="q" type="search" placeholder="Que veux-tu écouter ?" value="${esc(q0)}" data-autofocus autocomplete="off" enterkeyhint="search" spellcheck="false"></label><button class="search-cancel" type="button">Annuler</button><div id="ac" class="ac" hidden></div></div>
    <div id="sr"></div></div>`;
  const input = $("#q", el);
  const out = $("#sr", el);
  const ac = $("#ac", el);
  const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  let histItems = [];
  // Une recherche validée (Entrée, blur, suggestion ou navigation) rejoint l'historique du profil.
  const commit = (v) => {
    const t = String(v || "").trim();
    if (t.length < 2) return;
    histItems = [{ id: 0, query: t }, ...(histItems || []).filter((h) => fold(h.query) !== fold(t))].slice(0, 25);
    api.post("/api/search/history", { query: t }).catch(() => {});
  };
  const hideAc = () => { ac.hidden = true; };
  const drawAc = () => {
    const v = fold(input.value.trim());
    if (v.length < 2) { hideAc(); return; }
    const hs = (histItems || []).filter((h) => fold(h.query).includes(v) && fold(h.query) !== v).slice(0, 4);
    const arts = netArtists.filter((a) => fold(a.name).includes(v) && fold(a.name) !== v).slice(0, 4);
    if (!hs.length && !arts.length) { hideAc(); return; }
    ac.innerHTML = hs.map((h) => `<button class="ac-row" data-ac="${esc(h.query)}">${icon("clock", "sm")}<span class="ell">${esc(h.query)}</span></button>`).join("")
      + arts.map((a) => `<button class="ac-row" data-ac="${esc(a.name)}">${icon("user", "sm")}<span class="ell">${esc(a.name)}</span><small>artiste</small></button>`).join("");
    ac.hidden = false;
  };
  const historyHtml = (items) => items.length ? `<div class="sec-head hist-head"><h2>Recherches récentes</h2><button class="link" id="hist-clear">Tout effacer</button></div>
    <div class="hist-list">${items.map((h) => `<div class="hist-row" data-hist-q="${esc(h.query)}">${icon("clock", "sm")}<a class="hist-q ell" href="#/search/${enc(h.query)}">${esc(h.query)}</a><button class="icon-btn" data-hist-del="${h.id}" aria-label="Retirer de l'historique">${icon("close", "sm")}</button></div>`).join("")}</div>` : "";
  const run = async (text) => {
    const token = ++searchSeq;
    const url = text.trim() ? `#/search/${enc(text)}` : "#/search";
    if (location.hash !== url) history.replaceState(null, "", url);
    if (!text.trim()) {
      const [genres, h] = await Promise.all([api.get("/api/genres"), api.get("/api/search/history").catch(() => ({ items: [] }))]);
      if (token !== searchSeq) return;
      histItems = h.items || [];
      out.innerHTML = historyHtml(histItems) + browseHtml(genres);
      return;
    }
    // La recherche du net part tout de suite : ses résultats s'affichent dès qu'ils arrivent,
    // sans faire croire entre-temps qu'il n'y a rien.
    const netP = api.get(`/api/meta/search?q=${enc(text)}`).catch(() => null);
    const wantsP = api.get("/api/net/wants").catch(() => []);
    const r = await api.get(`/api/search?q=${enc(text)}`);
    if (token !== searchSeq) return;
    out.innerHTML = (r.shortened ? `<p class="suggest">Recherche raccourcie : « <b>${esc(r.shortened)}</b> »</p>` : "") + (r.suggestion ? `<p class="suggest">Résultats pour « <b>${esc(r.suggestion)}</b> » — aucun résultat exact pour « ${esc(text)} ».</p>` : "") + resultsHtml(r, r.suggestion || text)
      + `<div class="ask-cta listener-only"><div><b>Pas le bon titre ?</b><p class="muted">Demande « ${esc(text.trim())} » à l'admin : il l'ajoute à la bibliothèque (ou la mini IA décide au bout de 5 min).</p></div>
        <button class="btn white" data-ask-q="${esc(text.trim())}">${icon("upload")} Demander ce titre</button></div>`;
    $("#net", out)?.insertAdjacentHTML("afterbegin", `<p class="net-wait">${icon("clock", "sm")} Recherche sur internet…</p>`);
    flushLists(out);
    await renderNet(out, r, text, token, netP, wantsP, r.suggestion || text);
  };
  out.addEventListener("click", async (e) => {
    const nb = e.target.closest("[data-net-play]");
    if (nb) { e.preventDefault(); e.stopPropagation(); netPlay(nb); return; }
    const lb = e.target.closest("[data-net-like]");
    if (lb) { e.preventDefault(); e.stopPropagation(); netLike(lb); return; }
    const del = e.target.closest("[data-hist-del]");
    if (del) {
      e.preventDefault();
      api.del(`/api/search/history/${del.dataset.histDel}`).catch(() => {});
      histItems = histItems.filter((h) => String(h.id) !== String(del.dataset.histDel));
      del.closest(".hist-row")?.remove();
      if (!$(".hist-row", out)) { $(".hist-head", out)?.remove(); $(".hist-list", out)?.remove(); }
      return;
    }
    if (e.target.closest("#hist-clear")) {
      e.preventDefault();
      api.del("/api/search/history").catch(() => {});
      histItems = [];
      $(".hist-head", out)?.remove();
      $(".hist-list", out)?.remove();
      return;
    }
    const b = e.target.closest("[data-ask-q]");
    if (!b) return;
    b.disabled = true;
    try { await askTrack(b.dataset.askQ); b.innerHTML = `${icon("check")} Demandé`; } catch (err) { toastError(err); b.disabled = false; }
  });
  bindNetRows(out);
  input.addEventListener("input", () => { drawAc(); runSoon(); });
  const runSoon = debounce(() => run(input.value).catch(toastError), 150);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { commit(input.value); hideAc(); input.blur(); } });
  input.addEventListener("blur", () => { commit(input.value); setTimeout(hideAc, 140); });
  $(".search-cancel", el)?.addEventListener("click", () => {
    input.value = "";
    hideAc();
    input.blur();
    run("").catch(toastError);
  });
  ac.addEventListener("pointerdown", (e) => {
    const b = e.target.closest("[data-ac]");
    if (!b) return;
    e.preventDefault();
    input.value = b.dataset.ac;
    hideAc();
    commit(input.value);
    run(input.value).catch(toastError);
  });
  commit(q0);
  await run(q0);
}

// ---------------------------------------------------------------- titres du net (comme Spotify)
// Les titres pas encore téléchargés s'affichent dans la liste, s'écoutent en direct (le serveur
// relaie le flux, rien n'est enregistré) et se gardent d'un like ou d'un ajout en playlist.
let netTracks = [];
let netWants = [];
let netArtists = [];
let netCtx = null;  // contexte de lecture des titres du net (recherche, album…), surchargé par page

async function renderNet(out, local, q, token, dP = null, wantsP = null, shownQ = "") {
  let d = null, wants = [];
  try { [d, wants] = await Promise.all([dP ?? api.get(`/api/meta/search?q=${enc(q)}`), wantsP ?? api.get("/api/net/wants")]); }
  catch { /* pas de réseau : pas de titres du net, la recherche locale reste là */ }
  if (token !== searchSeq) return;
  netWants = Array.isArray(wants) ? wants : [];
  netCtx = null;
  const sec = $("#net", out);
  if (!sec) return;
  const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const localKeys = new Set((local.tracks || []).map((t) => `${fold(t.title)}|${fold(t.artist)}`));
  const seen = new Set();
  netTracks = (d?.results || []).filter((t) => t.title && t.artist
    && !localKeys.has(`${fold(t.title)}|${fold(t.artist)}`)
    && !seen.has(`${fold(t.title)}|${fold(t.artist)}`) && seen.add(`${fold(t.title)}|${fold(t.artist)}`));
  const arts = [];
  for (const a of (d?.artists || []))
    if (a.name && !arts.some((b) => fold(b.name) === fold(a.name))) arts.push(a);
  netArtists = arts.slice(0, 8);
  if (!netTracks.length && !netArtists.length) {
    const none = !local.tracks.length && !local.albums.length && !local.artists.length && !local.playlists.length;
    sec.outerHTML = none
      ? emptyState("search", `Aucun résultat pour « ${esc(shownQ || q)} »`, "Vérifie l'orthographe, ou demande ce titre à l'admin juste en dessous.")
      : "";
    return;
  }
  sec.innerHTML = (netArtists.length ? shelf("Artistes", netArtists.map(netArtistCard)) : "")
    + (netTracks.length ? `<div class="tl no-album no-added">${netTracks.map(netRow).join("")}</div>` : "");
  $(".empty", out)?.remove();  // des titres trouvés sur le net : pas de « aucun résultat »
}

// Carte d'un artiste trouvé sur le net : le clic ouvre sa page (titres du net si absent de la bibliothèque)
const netArtistCard = (a) => `<div class="card round">
  <div class="cv">${cover(a.cover, 384, a.name, "user", a.name)}</div>
  <a class="card-link" href="#/artist/${enc(a.name)}"><div class="c1 ell">${esc(a.name)}</div></a>
  <div class="c2">Artiste · sur le net</div>
</div>`;

function netRow(t) {
  const w = netWants.find((x) => x.title === t.title && x.artist === t.artist && x.status !== "error");
 const want = w && w.status === "pending";
  const done = w && w.status === "done";
  return `<div class="row net" data-net="${esc(netId(t))}" tabindex="0">
    <div class="c-num"><button class="rowplay" tabindex="-1" data-net-play aria-label="Lire">${icon("play")}</button></div>
    <div class="c-title"><div class="rc">${t.thumb ? `<img src="${esc(t.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}</div>
      <div class="tt"><div class="t1">${esc(t.title)}</div><div class="t2"><a href="#/artist/${enc(t.artist)}">${esc(t.artist)}</a>${t.album ? ` · ${esc(t.album)}` : ""}</div></div></div>
    <div class="c-album">${esc(t.album || "")}</div>
    <div class="c-like"><button class="icon-btn like${done || want ? " on" : ""}${want ? " want" : ""}" data-net-like
      aria-label="${done ? "Dans tes titres likés" : "Liker : le titre sera téléchargé"}">${icon(done || want ? "heart-fill" : "heart")}</button></div>
    <div class="c-dur">${t.duration ? fmtTime(t.duration) : ""}</div>
    <div class="c-more"><button class="icon-btn more" data-net-more aria-label="Plus d'options">${icon("more")}</button></div>
  </div>`;
}

function playNet(start) {
  const ctx = netCtx || { key: `search:${enc(netTracks[0]?.artist || "")}`, label: `Recherche « ${netTracks[0]?.artist || ""} »`, kind: "le net" };
  page.player.playList(netTracks.map(cacheNetTrack), start, ctx);
}

function bindNetRows(out) {
  out.addEventListener("click", async (e) => {
    const netEl = e.target.closest(".row.net");
    if (!netEl) return;
    const i = netTracks.findIndex((t) => netId(t) === netEl.dataset.net);
    if (e.target.closest("[data-net-play]") || (!e.target.closest("button") && !e.target.closest("a") && !e.target.closest(".c-like, .c-more"))) {
      if (i >= 0) playNet(i);
      return;
    }
    if (e.target.closest("[data-net-like]")) { if (i >= 0) netLike(netEl, i); return; }
    if (e.target.closest("[data-net-more]")) netMenu(e, i);
  });
}

async function netLike(rowEl, i) {
  const t = netTracks[i];
  const btn = $("[data-net-like]", rowEl);
  if (!btn || btn.classList.contains("want") || btn.classList.contains("on")) return;
  btn.classList.add("on", "want");
  btn.innerHTML = icon("heart-fill");
  try {
    await api.post("/api/net/want", { action: "like", title: t.title, artist: t.artist });
    netWants.unshift({ action: "like", title: t.title, artist: t.artist, status: "pending" });
    toast(`« ${t.title} » sera téléchargé dans tes titres likés`);
  } catch (err) {
    btn.classList.remove("on", "want");
    btn.innerHTML = icon("heart");
    toastError(err);
  }
}

async function netMenu(e, i) {
  const t = netTracks[i];
  let pls = [];
  try { pls = await api.get("/api/playlists"); } catch { /* tant pis : le menu reste utile */ }
  openMenu([
    { icon: "heart", label: "Ajouter aux titres likés", onClick: () => netWant("like", t) },
    { icon: "download", label: "Télécharger dans la bibliothèque", onClick: () => netWant("download", t) },
    ...(pls.length ? ["hr"] : []),
    { icon: "plus", label: "Ajouter à une playlist", sub: () => pls.map((p) =>
      ({ icon: "note", label: p.name, right: `${p.count}`, onClick: () => netWant("playlist", t, p.id, p.name) })) },
  ], { x: e.clientX, y: e.clientY });
}

async function netWant(action, t, pid = null, pname = "") {
  try {
    await api.post("/api/net/want", { action, title: t.title, artist: t.artist, playlistId: pid });
    netWants.unshift({ action, title: t.title, artist: t.artist, status: "pending" });
    toast(action === "playlist" ? `« ${t.title} » sera téléchargé puis ajouté à « ${pname} »`
      : action === "like" ? `« ${t.title} » va être téléchargé dans tes titres likés`
      : `« ${t.title} » va être téléchargé`);
    if (action === "like") {
      $$(`.row.net[data-net="${netId(t)}"] [data-net-like]`).forEach((b) => {
        b.classList.add("on", "want"); b.innerHTML = icon("heart-fill");
      });
    }
  } catch (err) { toastError(err); }
}

function browseHtml(genres) {
  // comme Spotify : la recherche explore les genres — la bibliothèque reste dans ses onglets
  const tiles = genres.map((g) => ({ name: g.name, href: `#/genre/${enc(g.name)}`, h: hue(g.name), count: g.count, cover: g.cover }));
  return `<div class="sec-head"><h2>Parcourir tout</h2></div>
    <div class="genres">${tiles.map((t) => `<a class="genre" href="${t.href}" style="--h:${t.h}">${esc(t.name)}${t.count ? `<small>${plural(t.count, "titre", "titres")}</small>` : ""}${t.cover ? `<div class="g-cover">${coverImg(t.cover, 192)}</div>` : ""}</a>`).join("")}</div>`;
}

function resultsHtml(r, q) {
  const fold = (x) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const nq = fold(q.trim());
  const startsWord = (name) => fold(name).split(/[\s\-_.,()']+/).some((w) => w.startsWith(nq)) || fold(name).startsWith(nq);
  if (!r.tracks.length && !r.albums.length && !r.artists.length && !r.playlists.length) {
    return `<div id="net"></div>`;  // le « aucun résultat » n'arrive qu'après la réponse du net (renderNet)
  }
  let top = null;
  const artist = r.artists.find((a) => startsWord(a.name)) || null;
  const album = r.albums.find((a) => startsWord(a.name)) || null;
  if (artist) top = { kind: "Artiste", name: artist.name, href: `#/artist/${enc(artist.name)}`, cover: cover(artist.cover, 192, artist.name, "user"), key: `artist:${artist.name}`, round: true };
  else if (album) top = { kind: "Album", name: album.name, sub: album.artist, href: `#/album/${album.id}`, cover: cover(album.cover, 192, album.name, "disc"), key: `album:${album.id}` };
  else if (r.tracks[0]) { const t = r.tracks[0]; top = { kind: "Titre", name: t.title, sub: t.artist, href: `#/album/${t.albumId}`, cover: cover(t.cover, 192, t.album), key: `album:${t.albumId}` }; }
  else if (r.artists[0]) { const a = r.artists[0]; top = { kind: "Artiste", name: a.name, href: `#/artist/${enc(a.name)}`, cover: cover(a.cover, 192, a.name, "user"), key: `artist:${a.name}`, round: true }; }
  else if (r.albums[0]) { const a = r.albums[0]; top = { kind: "Album", name: a.name, sub: a.artist, href: `#/album/${a.id}`, cover: cover(a.cover, 192, a.name, "disc"), key: `album:${a.id}` }; }
  const ctx = { key: `search:${q}`, label: `Recherche « ${q} »`, href: `#/search/${enc(q)}`, kind: "la recherche" };
  const topHtml = top ? `<div class="top-result${top.round ? " round" : ""}"><div class="tr-cover">${top.cover}</div>
      <a class="card-link" href="${top.href}"><div class="tr-name ell">${esc(top.name)}</div></a>
      <div class="muted">${top.sub ? `${esc(top.sub)} ` : ""}<span class="tr-kind">${top.kind}</span></div>
      <button class="fab" data-play="${esc(top.key)}" aria-label="Lire">${icon("play")}</button></div>` : "";
  return `
    ${r.tracks.length || top ? `<div class="two-col section">
      <div><div class="sec-head"><h2>Meilleur résultat</h2></div>${topHtml}</div>
      <div><div class="sec-head"><h2>Titres</h2></div>${trackList(r.tracks.slice(0, 4), { ctx, head: false, album: false, allIds: r.tracks.map((t) => t.id) })}</div>
    </div>` : ""}
    <div id="net"></div>
    ${shelf("Artistes", r.artists.map(artistCard))}
    ${shelf("Albums", r.albums.map((a) => albumCard(a)))}
    ${shelf("Playlists", r.playlists.map(playlistCard))}
    ${r.tracks.length > 4 ? `<section class="section"><div class="sec-head"><h2>Tous les titres</h2></div>${trackList(r.tracks, { ctx })}</section>` : ""}`;
}

// ---------------------------------------------------------------- bibliothèque
const LIB_SORTS = {
  playlists: [["updated", "Modifiées récemment"], ["name", "Alphabétique"]],
  albums: [["added", "Ajoutés récemment"], ["name", "Alphabétique"], ["artist", "Artiste"], ["year", "Année de sortie"], ["played", "Écoutés récemment"], ["plays", "Les plus écoutés"]],
  artists: [["name", "Alphabétique"], ["plays", "Les plus écoutés"], ["played", "Écoutés récemment"]],
};
export async function library(el, [tab = "playlists"]) {
  if (!LIB_SORTS[tab]) tab = "playlists";
  document.title = "Bibliothèque · Loom";
  page.setColor("#2a2540");
  const sortKey = `loom.sort.${tab}`;
  let sort = storage.get(sortKey, LIB_SORTS[tab][0][0]);
  const tabs = [["playlists", "Playlists"], ["albums", "Albums"], ["artists", "Artistes"]];
  el.innerHTML = `<div class="page">
    <h1 class="page-title">Bibliothèque</h1>
    <div class="toolbar">
      ${tabs.map(([k, l]) => `<a class="chip${k === tab ? " on" : ""}" href="#/library/${k}">${l}</a>`).join("")}
      <a class="chip" href="#/tracks">Titres</a>
      ${offline.supported && offline.hasDownloads ? `<a class="chip" href="#/downloads">${icon("dl-done", "sm")} Téléchargés</a>` : ""}
      <span class="spacer"></span>
      ${tab === "playlists" ? `<button class="chip import-only" data-m3u-import title="Importer une playlist .m3u / .m3u8">${icon("upload", "sm")} Importer .m3u</button>` : ""}
      <label class="filter">${icon("search")}<input id="lib-filter" placeholder="Filtrer" autocomplete="off"></label>
      <select class="select" id="lib-sort">${LIB_SORTS[tab].map(([k, l]) => `<option value="${k}"${k === sort ? " selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    <div id="lib-body"><div class="spinner"></div></div></div>`;
  const body = $("#lib-body", el);
  let items = [];
  let extra = { liked: 0, smart: [] };
  const load = async () => {
    if (tab === "albums") items = await api.get(`/api/albums?sort=${sort}`);
    else if (tab === "artists") items = await api.get(`/api/artists?sort=${sort}`);
    else {
      const [pls, smartPls, inf] = await Promise.all([api.get("/api/playlists"), api.get("/api/smart"), api.get("/api/info")]);
      items = pls;
      extra.smart = smartPls;
      if (sort === "name") { items.sort((a, b) => a.name.localeCompare(b.name, "fr")); extra.smart.sort((a, b) => a.name.localeCompare(b.name, "fr")); }
      extra.liked = inf.stats.liked;
    }
    draw();
  };
  // lignes façon Spotify : petite pochette, titre, sous-titre, bouton lecture au survol
  const row = (href, cv, t1, t2, playKey = "", round = false) =>
    `<div class="lib-row${round ? " round" : ""}">${cv}<a class="lr-body" href="${href}"><div class="t1 ell">${t1}</div><div class="t2 ell">${t2}</div></a>${
      playKey ? `<button class="fab" data-play="${esc(playKey)}" aria-label="Lire">${icon("play")}</button>` : ""}</div>`;
  const actionRow = (act, cv, t1, t2) =>
    `<div class="lib-row">${cv}<button class="lr-body" data-act="${act}"><div class="t1 ell">${t1}</div><div class="t2 ell">${t2}</div></button></div>`;
  const draw = () => {
    const f = $("#lib-filter", el).value.trim().toLowerCase();
    const match = (s) => !f || s.toLowerCase().includes(f);
    const rows = [];
    if (tab === "albums") {
      for (const a of items.filter((a) => match(`${a.name} ${a.artist}`)))
        rows.push(row(`#/album/${a.id}`, `<div class="lr-cv">${cover(a.cover, 96, a.name, "disc", a.name)}</div>`,
          esc(a.name), `${a.single ? "Single" : "Album"} • ${esc(a.artist)}`, `album:${a.id}`));
    } else if (tab === "artists") {
      for (const a of items.filter((a) => match(a.name)))
        rows.push(row(`#/artist/${enc(a.name)}`, `<div class="lr-cv">${cover(a.cover, 96, a.name, "user", a.name)}</div>`,
          esc(a.name), "Artiste", `artist:${a.name}`, true));
    } else {
      if (!f) {
        rows.push(row("#/liked", `<div class="lr-cv">${likedCover()}</div>`, "Titres likés", plural(extra.liked, "titre", "titres"), "liked"));
        rows.push(actionRow("new-playlist", `<div class="lr-cv"><div class="ph" style="--h:250">${icon("plus")}</div></div>`, "Nouvelle playlist", "Crée ta sélection"));
        rows.push(actionRow("new-smart", `<div class="lr-cv"><div class="ph" style="--h:200">${icon("sparkles")}</div></div>`, "Playlist intelligente", "Se remplit toute seule"));
      }
      for (const p of items.filter((p) => match(p.name)))
        rows.push(row(`#/playlist/${p.id}`, `<div class="lr-cv">${playlistCover(p, 96)}</div>`, esc(p.name),
          `Playlist • ${p.mine === false ? `De ${esc(p.ownerName)}` : p.members && p.members.length ? "Partagée" : plural(p.count, "titre", "titres")}`,
          `playlist:${p.id}`));
      for (const p of extra.smart.filter((p) => match(p.name)))
        rows.push(row(`#/smart/${p.id}`, `<div class="lr-cv">${smartCover(p, 96)}</div>`, esc(p.name),
          `Intelligente • ${plural(p.count, "titre", "titres")}`, `smart:${p.id}`));
    }
    if (rows.length) mountGrid(body, rows, 72, 96, "lib-list");
    else body.innerHTML = emptyState("", "Rien ici pour l'instant", tab === "playlists" ? "Crée ta première playlist." : "Importe de la musique pour remplir ta bibliothèque.");
  };
  $("#lib-sort", el).addEventListener("change", (e) => { sort = e.target.value; storage.set(sortKey, sort); load().catch(toastError); });
  $("#lib-filter", el).addEventListener("input", debounce(draw, 80));
  $("[data-m3u-import]", el)?.addEventListener("click", () => importM3U());
  await load();
}

export function importM3U() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".m3u,.m3u8,audio/x-mpegurl,audio/mpegurl";
  input.addEventListener("change", async () => {
    const f = input.files[0];
    if (!f) return;
    try {
      const name = f.name.replace(/\.m3u8?$/i, "");
      const r = await api.post(`/api/playlists/import?name=${enc(name)}`, new Blob([await f.arrayBuffer()], { type: "text/plain" }));
      toast(`« ${r.playlist.name} » : ${r.matched} titre${r.matched > 1 ? "s" : ""} sur ${r.total} retrouvé${r.matched > 1 ? "s" : ""}`,
        { action: { label: "Ouvrir", href: `#/playlist/${r.playlist.id}` }, timeout: 6000 });
      emit("playlists");
      page.refresh();
    } catch (e) { toastError(e); }
  });
  input.click();
}

// ---------------------------------------------------------------- album
export async function album(el, [id]) {
  const a = await api.get(`/api/albums/${id}`);
  const key = `album:${a.id}`;
  const ctx = { key, label: a.single ? `Singles · ${a.artist}` : a.name, href: `#/album/${a.id}`, kind: "l'album" };
  document.title = `${a.name} · ${a.artist} · Loom`;
  page.setColor(a.color || DEFAULT_C);
  page.setTopTitle(a.name, key);
  const kind = a.single ? "Singles" : a.count <= 3 ? "Single" : a.count <= 6 && a.dur < 1800 ? "EP" : "Album";
  const query = a.single ? a.artist : `${a.artist} ${a.name}`;
  el.innerHTML = `
    ${hero({
      kind, title: a.single ? `Singles` : a.name, editable: !a.single && isAdmin(),  // (changer une pochette d'album : réservé à l'admin)
      coverHtml: cover(a.cover, 384, a.name, "disc", a.name),
      meta: `<a href="#/artist/${enc(a.artist)}">${esc(a.artist)}</a>${a.year ? `<span class="sep"></span><span>${a.year}</span>` : ""}<span class="sep"></span><span>${plural(a.count, "titre", "titres")}, <span class="muted">${fmtLong(a.dur)}</span></span>`,
    })}
    <div class="body">
      ${actionBar(key, `
        ${offline.supported ? "" : `<button class="icon-btn sm" data-act="dl" aria-label="Télécharger l'album" title="Télécharger l'album (.zip)">${icon("download-circle")}</button>`}
        <button class="icon-btn sm" data-act="more" aria-label="Plus d'options">${icon("more")}</button>`)}
      ${trackList(a.tracks, { ctx, album: false, cover: a.single, numbered: !a.single, discs: true })}
      <div id="net-extra"></div>
      ${a.genres.length ? `<p class="dim" style="margin:20px 14px 0;font-size:13px">${a.genres.map(esc).join(" · ")}</p>` : ""}
      <div style="height:24px"></div>
      ${shelf(`Plus de ${a.artist}`, (a.more || []).filter((x) => !offline.active || offline.isSaved(`album:${x.id}`)).map((x) => albumCard(x, `${x.year || ""}${x.year ? " • " : ""}${x.single ? "Singles" : "Album"}`)), offline.active ? null : `#/artist/${enc(a.artist)}`)}
    </div>`;
  const openCover = () => coverDialog({ kind: "album", id: a.id, query, title: "Pochette de l'album" });
  // album incomplet ? la suite de la tracklist arrive toute seule depuis le net (comme Spotify qui
  // montre toujours l'album complet) : titres jouables en direct, ❤️ = téléchargé dans la bibliothèque.
  if (canImport() && !offline.active && !a.single) {
    api.get(`/api/meta/album?artist=${enc(a.artist)}&title=${enc(a.name)}`).then(async (net) => {
      if (!el.isConnected || !net?.tracks?.length) return;
      const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const have = new Set(a.tracks.map((t) => fold(t.title)));
      const missing = net.tracks.filter((t) => t.title && !have.has(fold(t.title)));
      if (!missing.length) return;
      const box = $("#net-extra", el);
      if (!box) return;
      netWants = await api.get("/api/net/wants").catch(() => []);
      netTracks = missing;
      netCtx = { key: `net-album:${a.artist}:${a.name}`, label: a.name, kind: "l'album du net" };
      box.innerHTML = `
        <section class="section">
          <div class="sec-head"><h2>La suite, en direct du net</h2></div>
          <p class="dim" style="margin:-4px 14px 10px;font-size:12.5px">Le reste de l'album, pas encore dans ta bibliothèque — écoute tout de suite, ❤️ = téléchargé.</p>
          <div class="tl no-album no-added">${missing.map(netRow).join("")}</div>
          <button class="btn ghost sm" id="net-dl-all" style="margin:10px 14px 0">${icon("download", "sm")} Tout télécharger (${missing.length})</button>
        </section>`;
      const cnt = $(".hero-meta span:last-of-type", el);
      if (cnt) cnt.innerHTML = `${plural(a.count, "titre", "titres")}, <span class="muted">${fmtLong(a.dur)} · + ${plural(missing.length, "titre", "titres")} sur le net</span>`;
      bindNetRows(box);
      $("#net-dl-all", box)?.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.innerHTML = `${icon("check", "sm")} En route : ${plural(missing.length, "titre", "titres")} en téléchargement`;
        toast(`« ${a.name} » : ${plural(missing.length, "titre", "titres")} vont être téléchargés depuis le net`);
        for (const t of missing) {
          try { await api.post("/api/net/want", { action: "download", title: t.title, artist: t.artist }); }
          catch { /* on continue avec les titres suivants */ }
        }
      });
    }).catch(() => { /* pas de fiche net : l'album reste tel quel */ });
  }
  el.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "edit-cover") openCover();
    if (act === "dl") download(`/api/albums/${a.id}/download`);
    if (act === "more") {
      const ids = a.tracks.map((t) => t.id);
      openMenu([
        { icon: "queue", label: "Ajouter à la file d'attente", onClick: () => { page.player.addToQueue(ids); toast("Ajouté à la file d'attente"); } },
        { icon: "radio", label: "Radio de l'album", onClick: () => page.playKey(`radio:album:${a.id}`) },
        { icon: "plus", label: "Ajouter à une playlist", sub: () => playlistSubmenu(ids) },
        "hr",
        ...(a.single || !isAdmin() ? [] : [{ icon: "edit", label: "Modifier l'album", onClick: () => editAlbum(a) }, { icon: "image", label: "Changer la pochette", onClick: openCover }]),
        { icon: "download", label: "Exporter en .zip", onClick: () => download(`/api/albums/${a.id}/download`) },
      ], { anchor: e.target.closest("[data-act]") });
    }
  });
}

// ---------------------------------------------------------------- playlist partagée entre profils
async function shareWithProfiles(p) {
  let people;
  try { people = await api.get("/api/people"); } catch (e) { toastError(e); return; }
  if (!people.length) { toast("Il n'y a pas d'autre profil : invite quelqu'un depuis Réglages → Profils."); return; }
  const on = new Set(p.members.map((m) => m.id));
  openModal({
    title: "Partager « " + p.name + " »",
    body: `<p class="muted" style="margin:0 0 12px">Les profils cochés voient cette playlist, y ajoutent, retirent et réordonnent des titres. Toi seul peux la renommer, la partager ou la supprimer.</p>
      <div class="form" id="share-people">${people.map((u) => `<label style="display:flex;gap:10px;align-items:center"><input type="checkbox" value="${u.id}"${on.has(u.id) ? " checked" : ""}> ${esc(u.name)}</label>`).join("")}</div>`,
    foot: `<button class="btn ghost" data-close>Annuler</button><button class="btn white" data-save>Enregistrer</button>`,
    onMount: (m, close) => {
      $("[data-save]", m).addEventListener("click", async () => {
        const ids = $$("#share-people input:checked", m).map((i) => +i.value);
        try { await api.put(`/api/playlists/${p.id}/members`, { userIds: ids }); close(); toast(ids.length ? "Playlist partagée" : "Partage retiré"); page.refresh(); } catch (e) { toastError(e); }
      });
    },
  });
}

// ---------------------------------------------------------------- artiste
export async function artist(el, [raw]) {
  const name = decodeURIComponent(raw);
  let d = null;
  try { d = await api.get(`/api/artists/${enc(name)}`); }
  catch (err) {
    if (/injoignable/i.test(err.message)) throw err;  // réseau : le routeur gère (réessaie puis affiche l'erreur)
    return netArtist(el, name);  // pas (encore) dans la bibliothèque : page avec ses titres du net
  }
  const key = `artist:${d.name}`;
  const ctx = { key, label: d.name, href: `#/artist/${enc(d.name)}`, kind: "l'artiste" };
  document.title = `${d.name} · Loom`;
  page.setColor(d.color || DEFAULT_C);
  page.setTopTitle(d.name, key);
  let expanded = false;
  const allIds = d.tracks.map((t) => t.id);
  // Discographie façon Spotify : onglets Sorties populaires / Albums / Singles et EP.
  const albums = d.albums.filter((a) => !a.single);
  const singlesEp = d.albums.filter((a) => a.single);
  const yearSub = (a) => (a.year ? `${a.year}` : "");
  const card = (a) => albumCard(a, yearSub(a));
  const disc = { all: d.albums.map(card), albums: albums.map(card), singles: singlesEp.map(card) };
  const discTabs = [["all", "Sorties populaires"], ["albums", "Albums"], ["singles", "Singles et EP"]].filter(([k]) => disc[k].length);
  el.innerHTML = `
    ${hero({
      kind: "Artiste", title: d.name, banner: true, metaTop: true,
      coverHtml: cover(d.cover, 384, d.name, "user", d.name),
      meta: `${d.plays ? `<span>${plural(d.plays, "écoute", "écoutes")}</span>` : ""}${d.count ? `${d.plays ? `<span class="sep"></span>` : ""}<span>${plural(d.count, "titre", "titres")}</span>` : ""}`,
    })}
    <div class="body">
      ${actionBar(key, `
        <button class="icon-btn sm" data-act="radio" aria-label="Radio de l'artiste" title="Radio de l'artiste">${icon("radio")}</button>
        ${canImport() ? `<button class="btn sm${d.following ? " on" : ""}" data-act="follow" title="Ses nouveaux albums et singles sont téléchargés tout seuls">${d.following ? `${icon("check", "sm")} Suivi` : `${icon("plus", "sm")} Suivre`}</button>` : ""}
        <button class="icon-btn sm" data-act="more" aria-label="Plus d'options">${icon("more")}</button>`)}
      <section class="section"><div class="sec-head"><h2>Populaires</h2></div><div id="pop"></div>
        ${d.tracks.length > 5 ? `<button class="btn ghost sm" id="more-pop" style="margin:8px 0 0 2px">Voir plus</button>` : ""}</section>
      ${discTabs.length ? `<section class="section">
        <div class="sec-head"><h2>Discographie</h2><div class="disc-tabs">${discTabs.map(([k, l]) => `<button class="chip${k === "all" ? " on" : ""}" data-disc="${k}">${l}</button>`).join("")}</div></div>
        <div class="shelf" id="disc">${disc.all.join("")}</div>
      </section>` : ""}
      ${d.appears.length ? shelf("Apparaît sur", d.appears.map((a) => albumCard(a))) : ""}
    </div>`;
  const pop = $("#pop", el);
  const drawPop = () => {
    pop.innerHTML = trackList(expanded ? d.tracks : d.tracks.slice(0, 5), { ctx, head: false, numbered: false, allIds, album: false, plays: true });
  };
  drawPop();
  $("#more-pop", el)?.addEventListener("click", (e) => {
    expanded = !expanded;
    e.target.textContent = expanded ? "Voir moins" : "Voir plus";
    drawPop();
    flushLists(pop);
  });
  el.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-disc]");
    if (!chip) return;
    const box = $("#disc", el);
    if (!box) return;
    $$(".disc-tabs .chip", el).forEach((c) => c.classList.toggle("on", c === chip));
    const k = chip.dataset.disc;
    box.innerHTML = [...disc[k], ...(k === "all" ? (d.netDisc || []) : k === "albums" ? (d.netDiscAlbums || []) : (d.netDiscSingles || []))].join("");
    flushLists(box);
  });
  const openPhoto = () => coverDialog({ kind: "artist", id: d.name, query: d.name, title: `Photo de ${d.name}` });
  el.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    const act = btn?.dataset.act;
    if (act === "radio") page.playKey(`radio:artist:${d.name}`);
    if (act === "follow") {
      try {
        d.following = !d.following;
        await (d.following ? api.put(`/api/follows/${enc(d.name)}`) : api.del(`/api/follows/${enc(d.name)}`));
        btn.classList.toggle("on", d.following);
        btn.innerHTML = d.following ? `${icon("check", "sm")} Suivi` : `${icon("plus", "sm")} Suivre`;
        toast(d.following ? `Tu suis ${d.name} : ses nouveautés arriveront toutes seules` : `Tu ne suis plus ${d.name}`);
      } catch (err) { d.following = !d.following; toastError(err); }
    }
    if (act === "edit-cover") {
      if (d.photo) openMenu([
        { icon: "image", label: "Choisir une autre photo", onClick: openPhoto },
        { icon: "disc", label: "Utiliser la pochette d'un album", onClick: async () => { await api.del(`/api/artists/${enc(d.name)}/image`); page.refresh(); } },
      ], { x: e.clientX, y: e.clientY });
      else openPhoto();
    }
    if (act === "more") {
      openMenu([
        { icon: "queue", label: "Ajouter tous les titres à la file", onClick: () => { page.player.addToQueue(allIds); toast("Ajouté à la file d'attente"); } },
        { icon: "radio", label: "Radio de l'artiste", onClick: () => page.playKey(`radio:artist:${d.name}`) },
        { icon: "plus", label: "Créer une playlist avec ses titres", onClick: () => createPlaylist(allIds, `Le meilleur de ${d.name}`) },
        "hr",
        { icon: "image", label: d.photo ? "Changer la photo" : "Ajouter une photo", onClick: openPhoto },
      ], { anchor: btn });
    }
  });
  // le fichier Deezer arrive en fond : fans, albums/EP/singles manquants et artistes liés
  const ficheP = api.get(`/api/meta/artist?q=${enc(name)}`).catch(() => null);
  const netMetaP = api.get(`/api/meta/search?q=${enc(name)}`).catch(() => null);
  Promise.all([ficheP, netMetaP]).then(([fiche, meta]) => {
    if (!el.isConnected) return;
    const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (fiche?.fans) {
      const hm = $(".hero .hero-meta", el);
      if (hm) hm.insertAdjacentHTML("afterbegin", `<span>${fmtNum(fiche.fans)} fans</span><span class="sep"></span>`);
    }
    const localNames = new Set(d.albums.map((a) => fold(a.name)));
    const fresh = (fiche?.albums || []).filter((a) => a.title && !localNames.has(fold(a.title)));
    if (fresh.length) {
      d.netDisc = fresh.map((a) => netAlbumCard(a, d.name));
      d.netDiscAlbums = fresh.filter((a) => a.kind === "album").map((a) => netAlbumCard(a, d.name));
      d.netDiscSingles = fresh.filter((a) => a.kind !== "album").map((a) => netAlbumCard(a, d.name));
      const box = $("#disc", el);
      if (!box) {
        $(".body", el).insertAdjacentHTML("afterbegin", `<section class="section">
          <div class="sec-head"><h2>Discographie</h2><div class="disc-tabs">
            <button class="chip on" data-disc="all">Sorties populaires</button>
            <button class="chip" data-disc="albums">Albums</button>
            <button class="chip" data-disc="singles">Singles et EP</button></div></div>
          <div class="shelf" id="disc">${d.netDisc.join("")}</div></section>`);
      } else {
        box.insertAdjacentHTML("beforeend", d.netDisc.join(""));
      }
    }
    const linked = (meta?.artists || []).filter((a) => a.name && fold(a.name) !== fold(d.name)).slice(0, 8);
    if (linked.length) el.insertAdjacentHTML("beforeend", shelf("Les fans aiment aussi", linked.map(netArtistCard)));
  });
}

// Page d'un artiste absent de la bibliothèque : mêmes codes que Spotify (photo pleine largeur,
// populaires, discographie Albums / Singles et EP, fans, Suivre), avec ses titres du net jouables
// en direct et likables.
// Carte d'un album du net : le clic ouvre une vraie page album (pochette, année, tracklist jouable)
const netAlbumCard = (a, artistName = "") => `<div class="card">
  <div class="cv">${a.cover ? coverImg(a.cover, 384, a.title) : cover(null, 384, a.title, "note")}</div>
  <a class="card-link" href="#/net-album/${enc(a.artist || artistName || "")}/${enc(a.title)}"><div class="c1 ell">${esc(a.title)}</div></a>
  <div class="c2">${esc([a.year, a.label].filter(Boolean).join(" · "))}</div>
</div>`;

async function netArtist(el, name) {
  netCtx = null;
  const key = `artist:${name}`;
  document.title = `${name} · Loom`;
  page.setColor(DEFAULT_C);
  page.setTopTitle(name, key);
  const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const metaP = api.get(`/api/meta/search?q=${enc(name)}`).catch(() => null);
  const wantsP = api.get("/api/net/wants").catch(() => []);
  const ficheP = api.get(`/api/meta/artist?q=${enc(name)}`).catch(() => ({}));
  const followsP = canImport() ? api.get("/api/follows").catch(() => ({ artists: [] })) : Promise.resolve({ artists: [] });
  const [meta, wants, fiche, follows] = await Promise.all([metaP, wantsP, ficheP, followsP]);
  netWants = Array.isArray(wants) ? wants : [];
  const seen = new Set();
  const topTracks = Array.isArray(fiche?.tracks) ? fiche.tracks : [];
  netTracks = (topTracks.length ? topTracks : (meta?.results || [])).filter((t) => t.title && t.artist
    && !seen.has(`${fold(t.title)}|${fold(t.artist)}`) && seen.add(`${fold(t.title)}|${fold(t.artist)}`));
  netArtists = [];
  for (const a of (meta?.artists || []))
    if (a.name && !netArtists.some((b) => fold(b.name) === fold(a.name))) netArtists.push(a);
  netArtists = netArtists.slice(0, 8);
  const art = fiche?.picture ? { cover: fiche.picture } : (netArtists.find((a) => fold(a.name) === fold(name)) || null);
  const fans = fiche?.fans || art?.fans || 0;
  const following = (follows.artists || []).some((a) => fold(a.name || a) === fold(name));
  const albums = (fiche?.albums || []).map((a) => ({ ...a, label: a.kind === "ep" ? "EP" : a.kind === "single" ? "Single" : "Album" }));
  const disc = {
    all: albums,
    albums: albums.filter((a) => a.kind === "album"),
    singles: albums.filter((a) => a.kind !== "album"),
  };
  const discTabs = [["all", "Sorties populaires"], ["albums", "Albums"], ["singles", "Singles et EP"]].filter(([k]) => disc[k].length);
  el.innerHTML = `
    ${hero({
      kind: "Artiste", title: name, banner: true, metaTop: true,
      coverHtml: art?.cover ? cover(art.cover, 384, name, "user", name) : cover(null, 384, name, "user", name),
      meta: `${fans ? `<span>${fmtNum(fans)} fans</span><span class="sep"></span>` : ""}<span>sur le net · les likes seront téléchargés</span>`,
    })}
    <div class="body">
      <div class="actions">
        <button class="play-btn accent xl" id="net-play" aria-label="Lecture">${icon("play")}</button>
        ${canImport() ? `<button class="btn sm${following ? " on" : ""}" id="net-follow" title="Ses nouveautés seront téléchargées toutes seules">${following ? `${icon("check", "sm")} Suivi` : `${icon("plus", "sm")} Suivre`}</button>` : ""}
      </div>
      <section class="section"><div class="sec-head"><h2>Populaires</h2></div><div id="pop"></div>
        ${netTracks.length > 5 ? `<button class="btn ghost sm" id="more-pop" style="margin:8px 0 0 2px">Voir plus</button>` : ""}</section>
      ${discTabs.length ? `<section class="section">
        <div class="sec-head"><h2>Discographie</h2><div class="disc-tabs">${discTabs.map(([k, l]) => `<button class="chip${k === "all" ? " on" : ""}" data-disc="${k}">${l}</button>`).join("")}</div></div>
        <div class="shelf" id="disc">${disc.all.map((a) => netAlbumCard(a, name)).join("")}</div>
      </section>` : ""}
      ${netArtists.length ? shelf("Les fans aiment aussi", netArtists.map(netArtistCard)) : ""}
    </div>`;
  let expanded = false;
  const pop = $("#pop", el);
  const drawPop = () => {
    pop.innerHTML = netTracks.length
      ? `<div class="tl no-album no-added">${(expanded ? netTracks : netTracks.slice(0, 5)).map(netRow).join("")}</div>`
      : emptyState("search", "Aucun titre trouvé sur le net", "Vérifie l'orthographe du nom de l'artiste.");
  };
  drawPop();
  $("#more-pop", el)?.addEventListener("click", (e) => {
    expanded = !expanded;
    e.target.textContent = expanded ? "Voir moins" : "Voir plus";
    drawPop();
  });
  const discBox = $("#disc", el);
  if (discBox) el.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-disc]");
    if (!chip) return;
    $$(".disc-tabs .chip", el).forEach((c) => c.classList.toggle("on", c === chip));
    discBox.innerHTML = disc[chip.dataset.disc].map((a) => netAlbumCard(a, name)).join("");
  });
  $("#net-play", el)?.addEventListener("click", () => { if (netTracks.length) playNet(0); });
  $("#net-follow", el)?.addEventListener("click", async (e) => {
    const b = e.currentTarget;
    const on = b.classList.contains("on");
    try {
      await (on ? api.del(`/api/follows/${enc(name)}`) : api.put(`/api/follows/${enc(name)}`));
      b.classList.toggle("on", !on);
      b.innerHTML = !on ? `${icon("check", "sm")} Suivi` : `${icon("plus", "sm")} Suivre`;
      toast(!on ? `Tu suis ${name} : ses nouveautés arriveront toutes seules` : `Tu ne suis plus ${name}`);
    } catch (err) { toastError(err); }
  });
  bindNetRows(el);
}

// Page d'un album du net (cliqué dans la discographie d'un artiste absent de la bibliothèque) :
// pochette, année, label et tracklist jouable en direct, likable et téléchargeable titre par titre.
export async function netAlbum(el, [artistEnc, titleEnc]) {
  const artist = decodeURIComponent(artistEnc || "");
  const title = decodeURIComponent(titleEnc || "");
  document.title = `${title} · Loom`;
  page.setColor(DEFAULT_C);
  page.setTopTitle(title, `net-album:${artist}:${title}`);
  const [album, wants] = await Promise.all([
    api.get(`/api/meta/album?artist=${enc(artist)}&title=${enc(title)}`).catch(() => null),
    api.get("/api/net/wants").catch(() => []),
  ]);
  netWants = Array.isArray(wants) ? wants : [];
  if (!album?.name) {
    el.innerHTML = `<div class="body">${emptyState("search", "Album introuvable", "Impossible de retrouver cet album sur le net — réessaie depuis la page de l'artiste.")}</div>`;
    return;
  }
  netTracks = album.tracks || [];
  netCtx = { key: `net-album:${artist}:${title}`, label: album.name, kind: "l'album du net" };
  const kindLabel = album.kind === "ep" ? "EP" : album.kind === "single" ? "Single" : "Album";
  el.innerHTML = `
    ${hero({
      kind: kindLabel, title: album.name, banner: true, metaTop: true,
      coverHtml: album.cover ? coverImg(album.cover, 384, album.name) : cover(null, 384, album.name, "note"),
      meta: `<span>${esc(album.artist || artist)}</span>${album.year ? `<span class="sep"></span><span>${esc(album.year)}</span>` : ""}${album.label ? `<span class="sep"></span><span class="muted">${esc(album.label)}</span>` : ""}${netTracks.length ? `<span class="sep"></span><span>${plural(netTracks.length, "titre", "titres")}</span>` : ""}`,
    })}
    <div class="body">
      <div class="actions">
        <button class="play-btn accent xl" id="net-play" aria-label="Lecture"${netTracks.length ? "" : " disabled"}>${icon("play")}</button>
        ${canImport() && netTracks.length ? `<button class="btn sm" id="net-dl" title="Télécharger tous les titres de l'album dans la bibliothèque">${icon("download", "sm")} Télécharger l'album</button>` : ""}
      </div>
      <section class="section">${netTracks.length
        ? `<div class="tl no-album no-added">${netTracks.map(netRow).join("")}</div>`
        : emptyState("search", "Aucun titre", "La tracklist de cet album n'a pas pu être récupérée.")}</section>
    </div>`;
  $("#net-play", el)?.addEventListener("click", () => { if (netTracks.length) playNet(0); });
  $("#net-dl", el)?.addEventListener("click", async () => {
    toast(`« ${album.name} » va être téléchargé (${plural(netTracks.length, "titre", "titres")})`);
    for (const t of netTracks) {
      try { await api.post("/api/net/want", { action: "download", title: t.title, artist: t.artist }); }
      catch { /* on continue avec les titres suivants */ }
    }
  });
  bindNetRows(el);
}

// ---------------------------------------------------------------- playlist
export async function playlist(el, [id]) {
  const p = await api.get(`/api/playlists/${id}`);
  const key = `playlist:${p.id}`;
  const revKey = `loom.rev2.playlist:${p.id}`;
  const rev = storage.get(revKey, true) !== false; // par défaut : dernier ajouté en haut
  if (rev) reversedKeys.add(key); else reversedKeys.delete(key);
  const shown = rev ? [...p.tracks].reverse() : p.tracks;
  const ctx = { key, label: p.name, href: `#/playlist/${p.id}`, kind: "la playlist" };
  document.title = `${p.name} · Loom`;
  page.setColor(p.color || "#4a3b8a");
  page.setTopTitle(p.name, key);
  el.innerHTML = `
    ${hero({
      kind: "Playlist", title: p.name, desc: p.description, editable: p.mine, titleAct: p.mine ? "edit-pl" : "",
      coverHtml: playlistCover(p, 384),
      meta: `<span>${plural(p.count, "titre", "titres")}</span>${p.dur ? `<span class="sep"></span><span class="muted">${fmtLong(p.dur)}</span>` : ""}${
        p.mine && !p.members.length ? "" : `<span class="sep"></span><span class="muted">${p.mine ? `Avec ${p.members.map((m) => esc(m.name)).join(", ")}` : `De ${esc(p.ownerName)}`}</span>`}`,
    })}
    <div class="body">
      ${actionBar(key, `
        ${p.count > 1 ? `<button class="icon-btn sm${rev ? " on" : ""}" data-act="rev" aria-label="Inverser l'ordre" title="${rev ? "Du dernier ajouté au premier" : "Du premier ajouté au dernier"} · cliquer pour inverser">${icon("swap")}</button>` : ""}
        ${p.count && !offline.supported ? `<button class="icon-btn sm" data-act="dl" aria-label="Télécharger" title="Télécharger la playlist (.zip)">${icon("download-circle")}</button>` : ""}
        <button class="icon-btn sm" data-act="more" aria-label="Plus d'options">${icon("more")}</button>`)}
      ${p.tracks.length > 8 ? filterBox() : ""}
      <div id="pl-tracks">${trackList(shown, { ctx, added: true, sortable: true, playlistId: p.id })}</div>
      <section class="section" style="margin-top:32px">
        <div class="sec-head"><h2>${p.count ? "Ajouter des titres" : "Trouvons quelque chose pour ta playlist"}</h2></div>
        <label class="search-box" style="margin-bottom:12px">${icon("search")}<input id="pl-add" placeholder="Chercher des titres ou des albums" autocomplete="off"></label>
        <div id="pl-add-res"></div>
      </section>
    </div>`;
  bindFilter(el, shown);
  const tl = $("#pl-tracks .tl", el);
  if (tl) {
    makeSortable(tl, {
      onEnd: async () => {
        const rows = $$(".row", tl);
        const entries = rows.map((r) => +r.dataset.entry);
        const list = lists.get(tl.dataset.list);
        if (list) {
          list.ids = rows.map((r) => +r.dataset.tid);
          const byEntry = new Map(list.tracks.map((t) => [t.entry ?? t.id, t]));
          const ordered = rows.map((r) => byEntry.get(+r.dataset.entry) ?? list.tracks.find((t) => t.id === +r.dataset.tid));
          if (ordered.every(Boolean)) list.tracks = ordered;  // (sélection, glisser et « Retirer » visent les bons titres)
        }
        rows.forEach((r, i) => { r.dataset.i = i; const n = $(".c-num .n", r); if (n) n.textContent = i + 1; });
        try { await api.put(`/api/playlists/${p.id}/order`, { entries }); } catch (e) { toastError(e); }
      },
    });
  }
  const openCover = () => coverDialog({ kind: "playlist", id: p.id, query: p.name, title: "Image de la playlist" });
  el.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    const act = btn?.dataset.act;
    if (act === "rev") { storage.set(revKey, !rev); page.refresh(); }
    if (act === "edit-pl") editPlaylist(p);
    if (act === "edit-cover") {
      if (p.cover) openMenu([
        { icon: "image", label: "Choisir une autre image", onClick: openCover },
        { icon: "grid", label: "Revenir à la mosaïque", onClick: async () => { await api.del(`/api/playlists/${p.id}/cover`); page.refresh(); } },
      ], { x: e.clientX, y: e.clientY });
      else openCover();
    }
    if (act === "dl") download(`/api/playlists/${p.id}/download`);
    if (act === "more") {
      openMenu([
        { icon: "queue", label: "Ajouter à la file d'attente", disabled: !p.count, onClick: () => { page.player.addToQueue(p.tracks.map((t) => t.id)); toast("Ajouté à la file d'attente"); } },
        ...(p.mine ? [
          { icon: "edit", label: "Modifier les infos", onClick: () => editPlaylist(p) },
          { icon: "image", label: "Changer l'image", onClick: openCover },
          { icon: "user", label: p.members.length ? "Partagée avec des profils…" : "Partager avec des profils…", onClick: () => shareWithProfiles(p) },
        ] : []),
        { icon: "download", label: "Exporter en .zip", disabled: !p.count, onClick: () => download(`/api/playlists/${p.id}/download`) },
        { icon: "list", label: "Exporter (.m3u8)", disabled: !p.count, onClick: () => download(`/api/playlists/${p.id}/export`) },
        { icon: "radio", label: "Radio de la playlist", disabled: !p.count, onClick: () => page.playKey(`radio:tracks:${p.tracks.slice(0, 20).map((t) => t.id).join(",")}`) },
        ...(p.mine ? [
          { icon: "link", label: "Partager (lien d'écoute)", onClick: () => shareDialog(p) },
          "hr",
          { icon: "trash", label: "Supprimer la playlist", danger: true, onClick: () => deletePlaylist(p) },
        ] : []),
      ], { anchor: btn });
    }
    const add = e.target.closest("[data-add]");
    if (add) {
      e.stopPropagation();
      const ids = add.dataset.add.split(",").map(Number);
      await addToPlaylist(p.id, ids, p.name);
      page.refresh();
    }
  });
  // ajout rapide
  const res = $("#pl-add-res", el);
  let seqAdd = 0;
  $("#pl-add", el).addEventListener("input", debounce(async (e) => {
    const q = e.target.value.trim();
    const tok = ++seqAdd;
    if (!q) { res.innerHTML = ""; return; }
    const r = await api.get(`/api/search?q=${enc(q)}`);
    if (tok !== seqAdd) return;
    const present = new Set(p.tracks.map((t) => t.id));
    const rows = [
      ...r.albums.slice(0, 3).map((a) => `<div class="row" style="--cols:minmax(0,1fr) auto;grid-template-columns:minmax(0,1fr) auto">
        <div class="c-title"><div class="rc">${cover(a.cover, 96, a.name, "disc")}</div><div class="tt"><div class="t1">${esc(a.name)}</div><div class="t2">Album · ${esc(a.artist)}</div></div></div>
        <button class="btn sm" data-add-album="${a.id}">Ajouter l'album</button></div>`),
      ...r.tracks.slice(0, 12).map((t) => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto">
        <div class="c-title"><div class="rc">${cover(t.cover, 96, t.album)}</div><div class="tt"><div class="t1">${esc(t.title)}</div><div class="t2">${esc(t.artist)} · ${esc(t.album)}</div></div></div>
        ${present.has(t.id) ? `<span class="dim" style="font-size:13px;padding:0 14px">Déjà ajouté</span>` : `<button class="btn sm" data-add="${t.id}">Ajouter</button>`}</div>`),
    ];
    res.innerHTML = rows.length ? rows.join("") : `<p class="muted">Aucun résultat.</p>`;
  }, 180));
  res.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-add-album]");
    if (!b) return;
    e.stopPropagation();
    const a = await api.get(`/api/albums/${b.dataset.addAlbum}`);
    await addToPlaylist(p.id, a.tracks.map((t) => t.id), p.name);
    page.refresh();
  });
}

// ---------------------------------------------------------------- titres likés
export async function liked(el) {
  const tracks = await api.get("/api/liked");
  const revKey = "loom.rev2.liked";
  const rev = !!storage.get(revKey, false);
  if (rev) reversedKeys.add("liked"); else reversedKeys.delete("liked");
  const shown = rev ? [...tracks].reverse() : tracks;
  const ctx = { key: "liked", label: "Titres likés", href: "#/liked", kind: "la playlist" };
  document.title = "Titres likés · Loom";
  page.setColor("#4b2fd8");
  page.setTopTitle("Titres likés", "liked");
  const dur = tracks.reduce((s, t) => s + (t.dur || 0), 0);
  el.innerHTML = `
    ${hero({ kind: "Playlist", title: "Titres likés", coverHtml: likedCover(), meta: `<span>${plural(tracks.length, "titre", "titres")}</span>${dur ? `<span class="sep"></span><span class="muted">${fmtLong(dur)}</span>` : ""}` })}
    <div class="body">
      ${tracks.length > 1 ? actionBar("liked", `<button class="icon-btn sm${rev ? " on" : ""}" data-act="rev" aria-label="Inverser l'ordre" title="Inverser l'ordre (du dernier au premier)">${icon("swap")}</button>`) : ""}
      ${tracks.length > 8 ? filterBox() : ""}
      ${trackList(shown, { ctx, added: false, empty: emptyState("heart", "Les titres que tu aimes s'affichent ici", "Clique sur le cœur à côté d'un titre pour l'ajouter.", `<a class="btn white" href="#/search">Trouver des titres</a>`) })}
    </div>`;
  bindFilter(el, shown);
  el.addEventListener("click", (e) => {
    if (e.target.closest('[data-act="rev"]')) { storage.set(revKey, !rev); page.refresh(); }
  });
}

// ---------------------------------------------------------------- tous les titres
const TRACK_SORTS = [["added", "Ajoutés récemment"], ["title", "Titre"], ["artist", "Artiste"], ["album", "Album"], ["plays", "Les plus écoutés"], ["duration", "Durée"]];
export async function tracks(el) {
  document.title = "Tous les titres · Loom";
  page.setColor("#23313f");
  let sort = storage.get("loom.sort.tracks", "added");
  el.innerHTML = `<div class="page">
    <h1 class="page-title">Tous les titres</h1>
    <div class="toolbar">
      <button class="play-btn accent xl" data-play="tracks" aria-label="Tout lire">${icon("play")}</button>
      <button class="icon-btn p-shuffle" data-act="shuffle" style="width:40px;height:40px" aria-label="Aléatoire">${icon("shuffle")}</button>
      <span class="spacer"></span>
      <label class="filter">${icon("search")}<input id="tr-filter" placeholder="Filtrer" autocomplete="off"></label>
      <select class="select" id="tr-sort">${TRACK_SORTS.map(([k, l]) => `<option value="${k}"${k === sort ? " selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    <div id="tr-body"><div class="spinner"></div></div></div>`;
  let all = [];
  const ctx = { key: "tracks", label: "Tous les titres", href: "#/tracks", kind: "la bibliothèque" };
  const draw = () => {
    const f = $("#tr-filter", el).value.trim().toLowerCase();
    const shown = f ? all.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(f)) : all;
    $("#tr-body", el).innerHTML = trackList(shown, { ctx, added: true, empty: emptyState("note", "Aucun titre", "Importe de la musique pour commencer.", `<a class="btn primary" href="#/import">Importer</a>`) });
    $("#tr-body", el).insertAdjacentHTML("afterbegin", `<p class="muted" style="margin:0 0 12px 2px;font-size:13px">${plural(shown.length, "titre", "titres")} · ${fmtLong(shown.reduce((s, t) => s + (t.dur || 0), 0))}</p>`);
    flushLists($("#tr-body", el));
  };
  const load = async () => { all = await api.get(`/api/tracks?sort=${sort}`); draw(); };
  $("#tr-sort", el).addEventListener("change", (e) => { sort = e.target.value; storage.set("loom.sort.tracks", sort); load().catch(toastError); });
  $("#tr-filter", el).addEventListener("input", debounce(draw, 120));
  await load();
}

// ---------------------------------------------------------------- genre
export async function genre(el, [raw]) {
  const name = decodeURIComponent(raw);
  const g = await api.get(`/api/genres/${enc(name)}`);
  const key = `genre:${g.name}`;
  document.title = `${g.name} · Loom`;
  page.setColor(`hsl(${hue(g.name)} 50% 38%)`);
  page.setTopTitle(g.name, key);
  const dur = g.tracks.reduce((s, t) => s + (t.dur || 0), 0);
  el.innerHTML = `
    ${hero({ kind: "Genre", title: g.name, coverHtml: `<div class="ph" style="--h:${hue(g.name)}">${icon("note")}</div>`, meta: `<span>${plural(g.tracks.length, "titre", "titres")}</span><span class="sep"></span><span class="muted">${fmtLong(dur)}</span>` })}
    <div class="body">${actionBar(key)}${trackList(g.tracks, { ctx: { key, label: g.name, href: `#/genre/${enc(g.name)}`, kind: "le genre" } })}</div>`;
}

// ---------------------------------------------------------------- import
export async function importView(el) {
  document.title = "Importer · Loom";
  page.setColor("#2d2552");
  return renderImport(el, page.info);
}


// ---------------------------------------------------------------- partage d'une playlist (lecture seule)
async function shareDialog(p) {
  let cur = (await api.get(`/api/playlists/${p.id}/share`)).share;
  const { base, publicOk } = await publicBase();
  const draw = (m) => {
    const url = cur ? `${base}${cur.path}` : "";
    $("[data-body]", m).innerHTML = cur
      ? `<div style="display:grid;gap:14px;justify-items:center;text-align:center">
          <img class="qr" src="/api/qr.svg?text=${enc(url)}" alt="QR code" width="170" height="170" style="background:#fff;border-radius:12px;padding:8px">
          <p class="muted" style="margin:0">Avec ce lien, on peut <b>écouter</b> « ${esc(p.name)} » dans un navigateur, sans compte. Rien d'autre : pas de recherche, pas de téléchargement, pas de modification. ${cur.views ? `Ouvert ${plural(cur.views, "fois", "fois")}.` : ""}</p>
          <input class="field" readonly value="${esc(url)}" style="width:100%" onclick="this.select()">
          ${publicOk ? "" : `<p class="dim" style="margin:0;font-size:12px">⚠ Le lien ne marche que sur ton réseau (ou avec Tailscale), sauf si l'accès public est activé.</p>`}</div>`
      : `<p class="muted">Crée un lien pour faire écouter cette playlist à quelqu'un, en lecture seule. Tu pourras le couper quand tu veux.</p>`;
    $("[data-foot]", m).innerHTML = cur
      ? `<button class="btn ghost" data-stop>Couper le lien</button>${navigator.share ? `<button class="btn" data-sh>Partager</button>` : ""}<button class="btn white" data-cp>Copier le lien</button>`
      : `<button class="btn ghost" data-close>Annuler</button><button class="btn white" data-mk>Créer le lien</button>`;
  };
  openModal({
    title: "Partager la playlist",
    body: `<div data-body></div><div class="modal-foot" data-foot style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"></div>`,
    onMount: (m, close) => {
      draw(m);
      m.addEventListener("click", async (e) => {
        const url = cur ? `${base}${cur.path}` : "";
        try {
          if (e.target.closest("[data-foot] [data-close]")) close();
          else if (e.target.closest("[data-mk]")) { cur = (await api.post(`/api/playlists/${p.id}/share`)).share; draw(m); }
          else if (e.target.closest("[data-cp]")) copy(url);
          else if (e.target.closest("[data-sh]")) navigator.share({ title: p.name, text: `Écoute « ${p.name} » :`, url }).catch(() => {});
          else if (e.target.closest("[data-stop]")) { await api.del(`/api/playlists/${p.id}/share`); cur = null; toast("Lien coupé"); close(); }
        } catch (err) { toastError(err); }
      });
    },
  });
}
