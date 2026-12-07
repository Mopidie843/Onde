// Loom — point d'entrée : routeur, lecteur, barre latérale, raccourcis.
import { dev } from "./devhooks.js"; // en premier : la console (F7) note tout dès le chargement
import { api, bus, trackCache, contextTracks, toggleLike, bindPageOwner, hasCachedPages, keptPage } from "./api.js";
import { $, $$, esc, enc, icon, fmtTime, cover, coverUrl, likedCover, isMobile, storage } from "./util.js";
import { setMe, ensureTerms } from "./profiles.js";
import { bindResume } from "./resume.js";
import { bindJam, jamActive, onJam, openJam } from "./jam.js";
import { Player, SILENT_SRC } from "./player.js";
import { bindPlayerState, lists, artistLinks, playlistCover, emptyState, flushLists, refreshOffline } from "./components.js";
import { bindDialogs, openTrackMenu, createPlaylist, cardMenuItems } from "./dialogs.js";
import { openMenu, closeMenu, toast, toastError, makeSortable, confirmDialog } from "./ui.js";
import { offline, autoOffline } from "./offline.js";
import { startPrefetch } from "./prefetch.js";
import { bindDownloads, downloadsView, offlineNotice, hrefOf } from "./downloads.js";
import { bindSmart, smartView, openSmartEditor, smartCover } from "./smart.js";
import { bindViews, home, search, library, album, artist, netAlbum, playlist, liked, tracks, genre, importView, jamView } from "./views.js";
import { bindViews2, stats, wrapped, settingsView } from "./views2.js";
import { asksView } from "./asks.js";
import { bindMedia, videosView, podcastsView, podcastView } from "./media.js";
import { showWhatsNew } from "./whatsnew.js";
import { bindDashboard, dashboardView, startAskBadge } from "./dashboard.js";
import { bindLyrics, setVisible as setLyricsVisible } from "./lyrics.js";
import { bindSelection, handleRowClick, selecting, clear as clearSelection, startSelection, selectAll } from "./selection.js";
import { enqueue, filesFromDrop } from "./upload.js";
import { bindSync } from "./sync.js";
import { bindAndroid } from "./android.js";
import { applyTheme } from "./theme.js";

const main = $("#main");
const view = $("#view");
const topbar = $("#topbar");
const playerEl = $("#player");
const np = $("#np");
const queuePanel = $("#queue-panel");
const player = new Player($("#audio"));
dev.ctx = { player, api };
let info = null;
// AirPlay (Safari : iPhone, iPad, Mac) et Chromecast (Chrome) : sélecteurs d'appareils du navigateur
const cast = { airplay: false, airplayOn: false, remote: false, remoteOn: false };

bindPlayerState(() => player.currentId, () => player.paused);
applyTheme(); // Corail nuit : couleur d'accent + mode sombre/clair/auto (choisis dans Réglages)

// Pochettes : elles apparaissent en fondu quand elles sont chargées (au lieu de sauter d'un coup)
document.addEventListener("load", (e) => { if (e.target.tagName === "IMG") e.target.classList.add("ld"); }, true);
document.addEventListener("error", (e) => { if (e.target.tagName === "IMG") e.target.classList.add("ld"); }, true);

// ======================================================================== routeur
const routes = [
  [/^\/?$/, home, "home"],
  [/^\/search(?:\/(.*))?$/, search, "search"],
  [/^\/library(?:\/(\w+))?$/, library, "library"],
  [/^\/jam$/, jamView, "jam"],
  [/^\/album\/(\d+)$/, album, "album"],
  [/^\/artist\/(.+)$/, artist, "artist"],
  [/^\/net-album\/(.+)\/(.+)$/, netAlbum, "net-album"],
  [/^\/playlist\/(\d+)$/, playlist, "playlist"],
  [/^\/liked$/, liked, "liked"],
  [/^\/tracks$/, tracks, "tracks"],
  [/^\/genre\/(.+)$/, genre, "genre"],
  [/^\/import$/, importView, "import"],
  [/^\/stats$/, stats, "stats"],
  [/^\/videos$/, videosView, "videos"],
  [/^\/podcasts$/, podcastsView, "podcasts"],
  [/^\/podcast\/(\d+)$/, podcastView, "podcast"],
  [/^\/wrapped(?:\/(\d{4}))?$/, wrapped, "wrapped"],
  [/^\/settings$/, settingsView, "settings"],
  [/^\/downloads$/, downloadsView, "downloads"],
  [/^\/smart\/(\d+)$/, smartView, "smart"],
  [/^\/asks$/, asksView, "asks"],
  [/^\/dashboard$/, dashboardView, "dashboard"],
];
// hors connexion : ce qui marche sans le Pi (les albums/playlists téléchargés se lisent depuis l'appareil)
const OFFLINE_OK = { home: downloadsView, library: downloadsView, downloads: downloadsView, search: downloadsView, album, playlist, liked, smart: smartView };
// Hors connexion : les vraies pages, avec les dernières données gardées sur l'appareil (api.js) ; sans copie
// pour cette page, repli sur l'écran des téléchargements. La recherche a besoin du serveur.
const OFFLINE_PAGES = new Set(["home", "library", "album", "artist", "playlist", "liked", "smart", "genre", "stats"]);
function offlineRoute(name, routeFn) {
  const fallback = OFFLINE_OK[name] || offlineNotice;
  if (!OFFLINE_PAGES.has(name)) return fallback;
  return async (el, params) => {
    try { return await routeFn(el, params); } catch { el.replaceChildren(); return fallback(el, params); }
  };
}
const navStack = [];
const scrolls = new Map();
let cleanup = null;
let currentRoute = "home";
let renderSeq = 0;
let pageTitle = "Loom";
const lastRender = { offline: false, failed: false }; // comment la page affichée a été faite
let topTitleKey = null;

const router = {
  async go({ keepScroll = false } = {}) {
    const hash = location.hash.replace(/^#/, "") || "/";
    const found = routes.find(([re]) => re.test(hash)) || routes[0];
    const [re, routeFn, name] = found;
    const fn = offline.active ? offlineRoute(name, routeFn) : routeFn;
    const params = (hash.match(re) || []).slice(1).filter((x) => x !== undefined);
    const token = ++renderSeq;
    // navigation arrière ? on restaure le défilement
    let restore = keepScroll ? main.scrollTop : 0;
    if (!keepScroll) {
      if (navStack.length > 1 && navStack[navStack.length - 2] === hash) { navStack.pop(); restore = scrolls.get(hash) || 0; }
      else if (navStack[navStack.length - 1] !== hash) navStack.push(hash);
    }
    closeMenu();
    if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
    currentRoute = name;
    setTopTitle(null);
    $$("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === name));
    let el = document.createElement("div");
    let failed = false;
    try {
      let out;
      for (let attempt = 0; ; attempt++) {
        try { out = await fn(el, params); break; } catch (e) {
          // réseau faible : la page actuelle reste affichée, on réessaie avant d'afficher une erreur
          if (attempt >= 1 || offline.active || token !== renderSeq || !/injoignable|Failed to fetch|NetworkError|Load failed/i.test(e.message)) throw e;
          await new Promise((r) => setTimeout(r, 2000));
          if (token !== renderSeq) return;
          el = document.createElement("div");
        }
      }
      if (token !== renderSeq) { // (on a navigué pendant le chargement : sa fonction de nettoyage ne doit pas être perdue)
        if (typeof out === "function") { try { out(); } catch { /* ignore */ } }
        return;
      }
      if (typeof out === "function") cleanup = out;
    } catch (e) {
      if (token !== renderSeq) return;
      failed = true;
      if (offline.active) offlineNotice(el);
      else el.innerHTML = `<div class="page">${emptyState("close", "Oups…", esc(e.message), `<button class="btn white" onclick="location.reload()">Réessayer</button>`)}</div>`;
    }
    // (barre du haut et contenu changent ENSEMBLE : avant, la barre bougeait pendant le chargement, puis la page sautait)
    document.body.classList.toggle("deep", !["home", "search", "library", "jam", "import", "stats", "downloads", "asks", "dashboard"].includes(name));
    updateTopSearch(name);
    view.replaceChildren(el);
    el.classList.add("page-in");
    lastRender.offline = offline.active;
    lastRender.failed = failed;
    flushLists(el);
    const af = el.querySelector("[data-autofocus]");
    if (af && matchMedia("(hover: hover)").matches) af.focus({ preventScroll: true });
    if (searchTap) {
      searchTap = false;
      if (name === "search") el.querySelector("#q")?.focus({ preventScroll: true });
    }
    pageTitle = document.title;
    if (!player.paused && player.current) document.title = `${player.current.title} • ${player.current.artist}`;
    markPlaying();
    renderState();
    main.scrollTop = restore;
    onScroll();
  },
  refresh() { return this.go({ keepScroll: true }); },
};
addEventListener("hashchange", () => {
  scrolls.set(navStack[navStack.length - 1], main.scrollTop);
  if (isMobile() && !queuePanel.hidden) toggleQueue();
  if (!np.hidden) closeNP();
  router.go();
});
// Loupe du tabbar : un clic (re)donne le focus au champ de recherche, comme Spotify — clavier
// ouvert même si la page vient d'être rendue (le focus auto reste réservé à la souris).
let searchTap = false;
addEventListener("click", (e) => {
  const a = e.target.closest?.("a[data-nav='search']");
  if (!a) return;
  if (location.hash === "#/search") {
    const q = $("#q");
    if (q) { q.focus({ preventScroll: true }); q.select?.(); }
  } else {
    searchTap = true;
  }
}, true);

// pill de recherche centrée dans la barre du haut : façon Spotify desktop, seulement sur l'accueil
// (et en style Spotify : le style Apple garde sa propre barre dans la page)
function updateTopSearch(name) {
  const pill = $("#top-search");
  if (!pill) return;
  pill.hidden = !(name === "home" && !isMobile() && document.documentElement.dataset.npstyle !== "apple");
}
function setColor(c) { main.style.setProperty("--c", c); }
function setTopTitle(title, key = null) {
  topTitleKey = title ? key : null;
  $("#top-title").innerHTML = title
    ? `${key ? `<button class="play-btn accent" data-play="${esc(key)}" aria-label="Lecture">${icon("play")}</button>` : ""}<b class="ell">${esc(title)}</b>`
    : "";
}
let ticking = false;
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    const y = main.scrollTop;
    topbar.classList.toggle("solid", y > 40);
    topbar.classList.toggle("titled", !!topTitleKey && y > 260);
    ticking = false;
  });
}
main.addEventListener("scroll", onScroll, { passive: true });

bindDialogs(player, router, {
  playKey, openLyrics, startSelection,
  offlineItem: (key) => (offline.supported && /^(album:\d+|playlist:\d+|smart:\d+|liked)$/.test(key) ? (offline.isSaved(key)
    ? { icon: "dl-done", label: "Retirer de cet appareil", onClick: () => toggleOffline(key) }
    : { icon: "download-circle", label: "Télécharger sur cet appareil", onClick: () => toggleOffline(key) }) : null),
});
bindViews({ setColor, setTopTitle, player, get info() { return info; }, refresh: () => router.refresh(), playKey });
bindViews2({ setColor, setTopTitle, player, get info() { return info; }, refresh: () => router.refresh(), playKey });
bindMedia({ player, refresh: () => router.refresh() });
bindDownloads({ setColor, setTopTitle, player, refresh: () => router.refresh() });
bindSmart({ setColor, setTopTitle, player, refresh: () => router.refresh() });
bindDashboard({ setColor });
bindSelection(player, router);
bindLyrics(player, $("#np-lyrics"));
bindSync(player);
bindAndroid(player);

// ======================================================================== lecture depuis l'interface
const SILENT = SILENT_SRC; // « déverrouille » l'audio sur iOS au premier geste
let unlocked = false;
function unlockAudio() {
  if (unlocked || player.mode !== "local") return;
  unlocked = true;
  const a = player.audio;
  if (!a.paused) return;
  const prev = a.currentSrc;
  if (prev) return; // un titre est déjà chargé : sa lecture servira de déverrouillage
  a.src = SILENT;
  const p = a.play();
  if (p && p.then) p.then(() => { if (a.src === SILENT) a.pause(); }).catch(() => {});
}

async function playKey(key) {
  if (player.source?.key === key && player.hasTrack) { player.toggle(); return; }
  unlockAudio();
  let found = null;
  for (const l of lists.values()) if (l.ctx?.key === key && l.ids.length) found = l;
  try {
    if (found) { player.playList(found.ids, 0, found.ctx); return; }
    const r = await contextTracks(key);
    const ids = r.tracks.map((t) => t.id);
    if (!ids.length) return toast("Rien à lire ici pour l'instant");
    player.playList(ids, 0, { key, label: r.label, href: r.href, kind: r.kind });
  } catch (e) { toastError(e); }
}

function rowInfo(rowEl) {
  const listEl = rowEl.closest("[data-list]");
  const list = listEl && lists.get(listEl.dataset.list);
  if (!list) return null;
  const i = +rowEl.dataset.i;
  const t = trackCache.get(+rowEl.dataset.tid) || list.tracks.find((x) => x.id === +rowEl.dataset.tid);
  return { list, i, t, playlistId: listEl.dataset.playlist ? +listEl.dataset.playlist : null, entry: rowEl.dataset.entry ? +rowEl.dataset.entry : null };
}
function playRow(rowEl) {
  const r = rowInfo(rowEl);
  if (!r) return;
  if (player.currentId === r.t?.id && player.source?.key === r.list.ctx?.key) { player.toggle(); return; }
  player.playList(r.list.ids, r.i, r.list.ctx);
}
function rowMenu(rowEl, pos) {
  const r = rowInfo(rowEl);
  if (!r || !r.t) return;
  rowEl.classList.add("menu-open");
  openTrackMenu(r.t, pos, {
    playlistId: r.playlistId, entry: r.entry,
    onRemoved: () => router.refresh(),
    onClose: () => rowEl.classList.remove("menu-open"),
  });
}

// ======================================================================== clics (délégation)
document.addEventListener("click", async (e) => {
  const t = e.target;
  const play = t.closest("[data-play]");
  if (play) { e.preventDefault(); e.stopPropagation(); playKey(play.dataset.play); return; }
  const playOpen = t.closest("[data-play-open]");  // (titre d'un mix : sur téléphone le bouton rond est masqué)
  if (playOpen) { e.preventDefault(); e.stopPropagation(); playKey(playOpen.dataset.playOpen); return; }
  const dl = t.closest("[data-offline]");
  if (dl) { e.preventDefault(); e.stopPropagation(); toggleOffline(dl.dataset.offline, dl); return; }
  const like = t.closest("[data-like]");
  if (like) {
    e.stopPropagation();
    try {
      const on = await toggleLike(+like.dataset.like);
      toast(on ? "Ajouté aux titres likés" : "Retiré des titres likés");
    } catch (err) { toastError(err); }
    return;
  }
  const more = t.closest("[data-more]");
  if (more) {
    e.stopPropagation();
    const row = more.closest(".row");
    if (row) rowMenu(row, { anchor: more });
    return;
  }
  const qi = t.closest("[data-qrm]");
  if (qi) { e.stopPropagation(); player.removeAt(+qi.dataset.qrm); return; }
  const qrow = t.closest("[data-qi]");
  if (qrow && !t.closest(".grip, a")) { player.jump(+qrow.dataset.qi); return; }
  const row = t.closest(".row[data-tid]");
  if (row && !t.closest("a, button, .grip, input")) {
    if (handleRowClick(row, e)) return;
    playRow(row);
    return;
  }
  const rowPlay = t.closest(".rowplay");
  if (rowPlay) { playRow(rowPlay.closest(".row")); return; }
  const act = t.closest("[data-act]");
  if (act) {
    switch (act.dataset.act) {
      case "new-playlist":
        if (act.closest(".lib-head")) { newMenu(act); break; } // le « + » de la bibliothèque : playlist ou intelligente
        try { const p = await createPlaylist(); location.hash = `#/playlist/${p.id}`; } catch (err) { toastError(err); }
        break;
      case "new-smart": openSmartEditor(); break;
      case "back": if (navStack.length > 1) history.back(); else location.hash = "#/"; break;
      case "forward": history.forward(); break;
      case "shuffle": player.toggleShuffle(); break;
      case "lib-search": {
        const q = $("#lib-q");
        if (!q) break;
        q.hidden = !q.hidden;
        if (!q.hidden) q.focus();
        else { q.value = ""; applyLibFilter(); }
        break;
      }
      case "lib-sort":
        libSort = libSort === "az" ? "recent" : "az";
        storage.set("loom.libsort", libSort);
        renderSidebar();
        break;
      default: break;
    }
  }
  const libf = t.closest("[data-libf]");
  if (libf) { libFilter = libf.dataset.libf; storage.set("loom.libf", libFilter); renderSidebar(); }
});
$("#lib-q")?.addEventListener("input", applyLibFilter);
function cardKeyOf(el) {
  const card = el.closest(".card, .qt");
  if (!card) return null;
  const fab = card.querySelector("[data-play]");
  return fab ? fab.dataset.play : null;
}
function openCardMenu(key, pos) {
  if (!key) return;
  cardMenuItems(key).then((items) => openMenu(items, pos)).catch(toastError);
}
document.addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".row[data-tid]");
  if (row && !e.target.closest("input, textarea")) { e.preventDefault(); rowMenu(row, { x: e.clientX, y: e.clientY }); return; }
  const cardEl = e.target.closest(".card, .qt");
  if (cardEl) {
    const key = cardKeyOf(cardEl);
    if (key) { e.preventDefault(); openCardMenu(key, { x: e.clientX, y: e.clientY }); }
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches?.(".row[data-tid]")) { e.preventDefault(); playRow(e.target); }
  if (e.key === "Enter" && e.target.matches?.("[data-act='edit-cover']")) e.target.click();
});

// appui long sur mobile = menu contextuel
let pressT = 0;
document.addEventListener("touchstart", (e) => {
  const row = e.target.closest(".row[data-tid]");
  if (!row || e.target.closest(".grip")) return;
  clearTimeout(pressT);
  pressT = setTimeout(() => { navigator.vibrate?.(10); rowMenu(row, {}); row.dataset.pressed = "1"; }, 520);
}, { passive: true });
["touchend", "touchmove", "touchcancel"].forEach((ev) => document.addEventListener(ev, () => clearTimeout(pressT), { passive: true }));
document.addEventListener("click", (e) => {
  const row = e.target.closest(".row[data-pressed]");
  if (row) { e.stopImmediatePropagation(); e.preventDefault(); delete row.dataset.pressed; }
}, true);

// ======================================================================== barre de lecture
let pipWin = null; // fenêtre PiP du navigateur (mini-lecteur « sorti » de l'appli)
// comme $$(sel), mais atteint aussi la fenêtre PiP quand elle est ouverte : les render* ci-dessous
// habillent la carte dans la page ET la fenêtre toujours-visible en même temps
const $$P = (sel) => pipWin && !pipWin.closed
  ? [...$$(sel), ...pipWin.document.querySelectorAll(sel)]
  : [...$$(sel)];
const seekEls = () => $$P(".p-seek");
const volEl = $(".p-vol");
let seeking = false;

function renderTrack() {
  const t = player.current;
  playerEl.classList.toggle("is-empty", !t);
  $$P(".p-title").forEach((el) => {
    el.textContent = t ? t.title : "";
    if (el.tagName === "A") el.href = t ? `#/album/${t.albumId}` : "#/";
  });
  $$P(".p-artist").forEach((el) => { el.innerHTML = t ? artistLinks(t) : ""; });
  $$P(".p-cover").forEach((el) => {
    const big = el.closest(".np-art");
    const blur = el.classList.contains("np-blur");
    const pip = el.classList.contains("pip-art");
    el.innerHTML = t ? cover(t.cover, big ? 768 : pip ? 512 : 96, t.album, "note") : "";
  });
  if (!t && !pipEl.hidden) pipEl.hidden = true; // plus de lecture : le mini-lecteur se range
  else if (t && pipEl.hidden && storage.get("loom.pip", "0") === "1") { pipEl.hidden = false; $(".p-pip")?.classList.add("on"); }
  const c = t?.color || "#3b3355";
  np.style.setProperty("--c", c);
  playerEl.style.setProperty("--pc", c);
  const src = player.source;
  const srcA = $(".p-source");
  if (srcA) {
    srcA.textContent = src?.label || t?.album || "";
    srcA.href = src?.href || (t ? `#/album/${t.albumId}` : "#/");
    srcA.previousElementSibling.textContent = src?.kind ? `Lecture depuis ${src.kind}` : "Lecture en cours";
  }
  pipLoadCover(t);
  pipDraw();
  renderLike();
  markPlaying();
  if (t && !player.paused) document.title = `${t.title} • ${t.artist}`;
  if (!np.hidden) renderQueueInto($("#np-queue"), true);
  renderNext();
  renderPipQueue();
}
// « À suivre : … » sous les commandes du lecteur plein écran (téléphone, tablette)
function renderNext() {
  const box = $(".np-next");
  if (!box) return;
  const nextId = player.queue[player.index + 1] ?? (player.repeat === "all" && player.queue.length > 1 ? player.queue[0] : null);
  const t = nextId != null ? trackCache.get(nextId) : null;
  box.hidden = !t;
  if (t) $(".np-next-t", box).textContent = `${t.title} · ${t.artist}`;
}
$(".np-next")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (phoneNP()) scrollNP("#np-queue"); else if (queuePanel.hidden) toggleQueue();
});
function renderLike() {
  const t = player.current;
  $$P(".p-like").forEach((b) => {
    b.classList.toggle("on", !!t?.liked);
    b.innerHTML = icon(t?.liked ? "heart-fill" : "heart");
    b.setAttribute("aria-label", t?.liked ? "Retirer des titres likés" : "Liker");
  });
}
function markPlaying() {
  const id = player.currentId;
  const key = player.source?.key;
  $$(".row.playing").forEach((r) => { if (+r.dataset.tid !== id) r.classList.remove("playing"); });
  if (id != null) $$(`.row[data-tid="${id}"]`).forEach((r) => r.classList.add("playing"));
  // pastille équaliseur sur les tuiles/pochettes du contexte en cours (comme Spotify)
  $$(".qt, .card").forEach((c) => {
    const fab = c.querySelector(".fab[data-play]");
    const on = !!key && !!fab && fab.dataset.play === key; // (en pause : badge figé, l'anim repart à la reprise)
    c.classList.toggle("playing", on);
    const holder = c.querySelector(".cv, .qt-cover");
    if (!holder) return;
    const eq = holder.querySelector(".cv-eq");
    if (on && !eq) holder.insertAdjacentHTML("beforeend", `<span class="cv-eq eq"><i></i><i></i><i></i></span>`);
    if (!on && eq) eq.remove();
  });
  // pastille équaliseur sur la ligne de la bibliothèque en cours de lecture
  $$(".lib-item").forEach((a) => {
    const on = !!key && a.dataset.playkey === key;
    a.classList.toggle("playing", on);
    const holder = a.querySelector(".li-cover");
    if (!holder) return;
    const eq = holder.querySelector(".cv-eq");
    if (on && !eq) holder.insertAdjacentHTML("beforeend", `<span class="cv-eq eq"><i></i><i></i><i></i></span>`);
    if (!on && eq) eq.remove();
  });
  $$P(".eq").forEach((e) => e.classList.toggle("paused", player.paused));
}
function renderState() {
  const paused = player.paused;
  pipDraw(); // l'icone play/pause de la fenetre PiP suit
  $$P(".p-play").forEach((b) => {
    b.innerHTML = icon(paused ? "play" : "pause");
    b.setAttribute("aria-label", paused ? "Lecture" : "Pause");
  });
  const key = player.source?.key;
  $$("[data-play]").forEach((b) => {
    const on = !!key && b.dataset.play === key && !paused;
    b.classList.toggle("playing", on);
    const want = on ? "pause" : "play";
    if (b.dataset.icon !== want) { b.innerHTML = icon(want); b.dataset.icon = want; }
  });
  $$P(".p-shuffle").forEach((b) => b.classList.toggle("on", player.shuffle));
  $$(".p-smart").forEach((b) => b.classList.toggle("on", player.smart));
  $$P(".p-repeat").forEach((b) => {
    b.classList.toggle("on", player.repeat !== "off");
    b.innerHTML = icon(player.repeat === "one" ? "repeat-one" : "repeat");
    b.title = { off: "Répéter", all: "Répéter tout", one: "Répéter le titre" }[player.repeat];
  });
  const remote = player.mode === "pi";
  const wireless = !remote && (cast.airplayOn || cast.remoteOn);
  playerEl.classList.toggle("remote", remote);
  $$P(".p-device").forEach((b) => b.classList.toggle("on", remote || wireless));
  $$P(".p-device-name").forEach((s) => { s.textContent = remote ? "Raspberry Pi" : cast.airplayOn ? "AirPlay" : cast.remoteOn ? "Chromecast" : "Ce navigateur"; });
  $$P(".eq").forEach((e) => e.classList.toggle("paused", paused));
  const t = player.current;
  document.title = t && !paused ? `${t.title} • ${t.artist}` : pageTitle;
  $$P(".p-prev, .p-next").forEach((b) => { b.disabled = !player.hasTrack; });
}
function renderTime() {
  const pos = player.position;
  const dur = player.duration;
  const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
  if (!seeking) {
    seekEls().forEach((s) => { s.value = Math.round(pct * 10); s.style.setProperty("--p", `${pct}%`); });
    $$P(".p-cur").forEach((el) => { el.textContent = fmtTime(pos); });
  }
  $$P(".p-dur").forEach((el) => { el.textContent = fmtTime(dur); });
  pipDraw();
  const bar = $(".p-bar");
  if (bar) bar.style.width = `${pct}%`;
}
function renderVolume() {
  const v = player.muted ? 0 : player.volume;
  volEl.value = Math.round(v * 100);
  volEl.style.setProperty("--p", `${v * 100}%`);
  $(".p-mute").innerHTML = icon(v === 0 ? "mute" : v < 0.5 ? "volume-low" : "volume");
}

player.addEventListener("track", renderTrack);
player.addEventListener("state", () => { renderState(); renderTime(); });
player.addEventListener("time", renderTime);
player.addEventListener("volume", renderVolume);
player.addEventListener("queue", () => { if (!queuePanel.hidden) renderQueueInto(queuePanel); if (!np.hidden) renderQueueInto($("#np-queue"), true); renderNext(); });
player.addEventListener("problem", (e) => toast(e.detail, { error: true }));
setInterval(() => { if (!player.paused && !document.hidden) renderTime(); }, 250);

const bindSeek = (s) => {
  s.addEventListener("pointerdown", () => { seeking = true; s.classList.add("drag"); });
  s.addEventListener("input", () => {
    seeking = true;
    const pct = s.value / 10;
    s.style.setProperty("--p", `${pct}%`);
    $$P(".p-cur").forEach((el) => { el.textContent = fmtTime((pct / 100) * player.duration); });
  });
  s.addEventListener("change", () => {
    player.seek((s.value / 1000) * player.duration);
    seeking = false;
    s.classList.remove("drag");
  });
  const endDrag = () => { seeking = false; s.classList.remove("drag"); }; // (sans cela la barre restait figée si le geste était annulé)
  s.addEventListener("pointerup", endDrag);
  s.addEventListener("pointercancel", endDrag);
  s.addEventListener("blur", endDrag);
};
$$(".p-seek").forEach(bindSeek);
volEl.addEventListener("input", () => player.setVolume(volEl.value / 100));
volEl.addEventListener("wheel", (e) => { e.preventDefault(); player.setVolume(player.volume + (e.deltaY < 0 ? 0.05 : -0.05)); }, { passive: false });
$(".p-mute").addEventListener("click", () => player.toggleMute());
// commandes du lecteur : branchées sur le document principal ET sur la fenêtre PiP (clone)
function bindControls(doc) {
  const $$D = (sel) => doc.querySelectorAll(sel);
  $$D(".p-play").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); unlocked = true; player.toggle(); }));
  $$D(".p-next").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); player.next(); }));
  $$D(".p-prev").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); player.prev(); }));
  $$D(".p-shuffle").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); player.toggleShuffle(); }));
  $$D(".p-smart").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); player.toggleSmart(); }));
  $$D(".p-repeat").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); player.cycleRepeat(); }));
  $$D(".p-like").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!player.current) return;
    try { const on = await toggleLike(player.currentId); toast(on ? "Ajouté aux titres likés" : "Retiré des titres likés"); } catch (err) { toastError(err); }
  }));
  $$D(".p-queue, .np-queue-btn").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    if (b.classList.contains("np-queue-btn") && phoneNP()) { scrollNP("#np-queue"); return; }
    toggleQueue();
  }));
  $$D(".p-device").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); deviceMenu(b); }));
  $$D(".p-open").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openNP(); }));
}
bindControls(document);

// ======================================================================== mini-lecteur (PiP)
const pipEl = $("#pip");
let pipDrag = null;
function togglePip(force) {
  const show = force ?? pipEl.hidden;
  if (show && !player.hasTrack) { toast("Lance un titre d'abord : le mini-lecteur suit la lecture"); return; }
  pipEl.hidden = !show;
  $(".p-pip")?.classList.toggle("on", show);
  if (show) storage.set("loom.pip", "1"); else storage.set("loom.pip", "0");
}
$(".p-pip")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (document.pictureInPictureElement) { document.exitPictureInPicture().catch(() => {}); return; }
  if (pipWin && !pipWin.closed) { pipWin.close(); return; } // déjà sorti : on le rentre
  if (player.hasTrack && "documentPictureInPicture" in window) { popoutDoc(); return; }
  if (player.hasTrack && "requestPictureInPicture" in HTMLVideoElement.prototype) { popoutPip(); return; }
  togglePip();
});
$(".pip-close", pipEl)?.addEventListener("click", () => togglePip(false));
// « sortir de l'appli » : fenêtre vidéo PiP du navigateur (le mécanisme de YouTube) — toujours
// au-dessus, même Loom réduit ou devant une autre appli. On y dessine pochette, titre, artiste et
// progression sur un canvas ; les boutons play/pause/next/prev de la fenêtre parlent au lecteur
// via Media Session. (L'API Document PiP est gardée en secours pour les navigateurs sans vidéo PiP.)
const pipVideo = $("#pip-video");
let pipCanvas = null, pipCtx = null, pipTmp = null, pipImg = null, pipImgKey = null, pipActive = false;

function pipLoadCover(t) {
  const key = t && t.cover ? t.cover : "";
  if (pipImgKey === key) return;
  pipImgKey = key;
  pipImg = null;
  if (!key) { pipDraw(); return; }
  const img = new Image();
  img.onload = () => { if (pipImgKey === key) { pipImg = img; pipDraw(); } };
  img.src = coverUrl(key, 512);
}

function pipText(g, txt, x, y, max) {
  if (g.measureText(txt).width <= max) { g.fillText(txt, x, y); return; }
  while (txt.length > 1 && g.measureText(`${txt}…`).width > max) txt = txt.slice(0, -1);
  g.fillText(`${txt}…`, x, y);
}

function pipSyncSize() {
  // le canvas épouse la vraie taille de la fenêtre PiP (Chrome la retient d'une fois à l'autre)
  const w = pipVideo.pictureInPictureWindow;
  if (w && w.width > 0 && w.height > 0 && (pipCanvas.width !== w.width || pipCanvas.height !== w.height)) {
    pipCanvas.width = w.width; pipCanvas.height = w.height;
  }
}

function pipDraw() {
  if (!pipActive || !pipCtx) return;
  pipSyncSize();
  const t = player.current;
  const g = pipCtx, W = pipCanvas.width, H = pipCanvas.height;
  const rr = (x, y, w, h, r) => { g.beginPath(); if (g.roundRect) { g.roundRect(x, y, w, h, r); return; } g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  const s = Math.min(W, H) / 700; // échelle des textes et icônes
  const m = Math.round(Math.min(W, H) * .055);
  const land = W >= H * 1.02; // paysage : file d'attente à droite ; portrait : file en bas
  const QX = land ? Math.round(W * .585) : W; // fin de la zone principale
  g.fillStyle = "#212124"; g.fillRect(0, 0, W, H);
  // pochette en haut à gauche, coins arrondis, ombre
  const S = Math.round(land ? Math.min(H * .40, QX * .52) : W * .34);
  const x = m, y = m, r = Math.round(10 * s) + 2;
  if (pipImg && pipImg.complete && pipImg.naturalWidth) {
    g.save();
    g.shadowColor = "#000000aa"; g.shadowBlur = 26 * s; g.shadowOffsetY = 9 * s;
    rr(x, y, S, S, r); g.fillStyle = "#151518"; g.fill();
    g.restore();
    g.save(); rr(x, y, S, S, r); g.clip(); g.drawImage(pipImg, x, y, S, S); g.restore();
  } else {
    rr(x, y, S, S, r); g.fillStyle = "#2c2c30"; g.fill();
  }
  // titre + artiste (sous la pochette en paysage, à droite en portrait comme la fenêtre mini de Spotify)
  const tx = land ? m + 12 : x + S + 24 * s;
  const ty = land ? y + S + 64 * s : y + S * .44;
  g.textAlign = "left";
  g.fillStyle = "#fff"; g.font = `700 ${Math.round(land ? 36 * s : 30 * s)}px 'Segoe UI', system-ui, sans-serif`;
  pipText(g, t?.title || "", tx, ty, (land ? QX : W) - tx - m);
  g.fillStyle = "#a7a7a7"; g.font = `500 ${Math.round(land ? 24 * s : 20 * s)}px 'Segoe UI', system-ui, sans-serif`;
  pipText(g, t?.artist || "", tx, ty + (land ? 46 : 38) * s, (land ? QX : W) - tx - m);
  if (land) { g.fillStyle = "#ffffff14"; g.fillRect(QX - 14 * s, m, 2, H - m * 2); }
  // barre de progression + temps
  const by = land ? y + S + 200 * s : y + S + 64 * s;
  const bx = m, bw = QX - m * 2;
  const pct = player.duration ? Math.min(1, player.position / player.duration) : 0;
  rr(bx, by - 3 * s, bw, 6 * s, 3 * s); g.fillStyle = "#ffffff38"; g.fill();
  if (pct > 0) { rr(bx, by - 3 * s, Math.max(8 * s, bw * pct), 6 * s, 3 * s); g.fillStyle = "#fff"; g.fill(); }
  g.font = `500 ${Math.round(19 * s)}px 'Segoe UI', system-ui, sans-serif`; g.fillStyle = "#a7a7a7";
  g.fillText(fmtTime(player.position), bx, by + 32 * s);
  g.textAlign = "right"; g.fillText(fmtTime(player.duration), bx + bw, by + 32 * s);
  // commandes : ⏮ ▶ (cercle blanc) ⏭ + cœur (vert si liké) + points
  const cy = land ? by + 108 * s : by + 96 * s;
  const ic = "#c9c9c9", pr = Math.round(34 * s);
  const tri = (cx, dir) => { const d = 10 * s, h = 13 * s; g.beginPath(); g.moveTo(cx - d * dir, cy - h); g.lineTo(cx + d * dir, cy); g.lineTo(cx - d * dir, cy + h); g.closePath(); g.fill(); };
  g.fillStyle = ic;
  const pcx = land ? QX * .44 : W / 2;
  tri(pcx - 100 * s, -1); g.fillRect(pcx - 88 * s, cy - 13 * s, 4 * s, 26 * s);
  g.beginPath(); g.arc(pcx, cy, pr, 0, 7); g.fillStyle = "#fff"; g.fill();
  g.fillStyle = "#111";
  if (player.paused) tri(pcx + 4 * s, 1);
  else { g.fillRect(pcx - 14 * s, cy - 15 * s, 10 * s, 30 * s); g.fillRect(pcx + 4 * s, cy - 15 * s, 10 * s, 30 * s); }
  g.fillStyle = ic; g.fillRect(pcx + 82 * s, cy - 13 * s, 4 * s, 26 * s); tri(pcx + 90 * s, 1);
  const hx = land ? QX - 100 * s : W - m - 34 * s;
  g.fillStyle = t?.liked ? "#1db954" : ic;
  g.beginPath();
  g.moveTo(hx, cy + 15 * s);
  g.bezierCurveTo(hx + 22 * s, cy - 5 * s, hx + 14 * s, cy - 22 * s, hx, cy - 9 * s);
  g.bezierCurveTo(hx - 14 * s, cy - 22 * s, hx - 22 * s, cy - 5 * s, hx, cy + 15 * s);
  g.fill();
  if (land) { g.fillStyle = ic; for (let i = -1; i <= 1; i++) { g.beginPath(); g.arc(QX - 50 * s, cy + i * 11 * s, 3.4 * s, 0, 7); g.fill(); } }
  // file d'attente : panneau à droite (paysage) ou liste en bas (portrait)
  const qh = land ? null : cy + 66 * s; // y de l'en-tête en portrait
  g.textAlign = "left";
  g.fillStyle = "#fff"; g.font = `700 ${Math.round(24 * s)}px 'Segoe UI', system-ui, sans-serif`;
  g.fillText("File d'attente", land ? QX + 24 : m, land ? m + 42 * s : qh);
  g.fillStyle = "#8f8f8f"; g.font = `500 ${Math.round(17 * s)}px 'Segoe UI', system-ui, sans-serif`;
  pipText(g, player.source?.label || "Lecture en cours", land ? QX + 24 : m, (land ? m + 42 * s : qh) + 30 * s, (land ? W - QX : W) - m * 2 - 40 * s);
  let qy = (land ? m + 42 * s : qh) + 74 * s;
  const RH = Math.round((land ? 60 : 54) * s);
  const qx0 = land ? QX + 24 : m, qw = (land ? W - QX : W) - qx0 - m - 70 * s;
  const n = Math.max(0, Math.min(land ? 9 : 3, Math.floor((H - qy - m) / RH)));
  for (let k = 0; k < n; k++) {
    const id = player.queue[player.index + k];
    if (id == null) break;
    const tr = trackCache.get(id);
    if (!tr) { qy += RH; continue; }
    const cur = k === 0;
    g.fillStyle = cur ? "#1db954" : "#e8e8e8";
    g.font = (cur ? "700" : "500") + ` ${Math.round(21 * s)}px 'Segoe UI', system-ui, sans-serif`;
    pipText(g, tr.title || "", qx0, qy, qw);
    g.fillStyle = "#8f8f8f"; g.font = `500 ${Math.round(17 * s)}px 'Segoe UI', system-ui, sans-serif`;
    pipText(g, tr.artist || "", qx0, qy + 27 * s, qw);
    g.fillStyle = "#7a7a7a"; g.font = `500 ${Math.round(17 * s)}px 'Segoe UI', system-ui, sans-serif`;
    g.textAlign = "right";
    g.fillText(tr.dur ? fmtTime(tr.dur) : "", land ? W - 26 : W - m, qy);
    g.textAlign = "left";
    qy += RH;
  }
}
async function popoutPip() {
  if (!player.hasTrack) return;
  if (document.pictureInPictureElement) { await document.exitPictureInPicture().catch(() => {}); return; }
  try {
    if (!pipCanvas) {
      pipCanvas = document.createElement("canvas");
      pipCanvas.width = 960; pipCanvas.height = 810;
      pipCtx = pipCanvas.getContext("2d");
      const st = pipCanvas.captureStream(24);
      try {
        // piste audio muette : sans son, Chrome masque les boutons play/pause du PiP
        const ac = new AudioContext();
        const dst = ac.createMediaStreamDestination();
        const osc = ac.createOscillator(), gain = ac.createGain();
        gain.gain.value = 0; osc.connect(gain); gain.connect(dst); osc.start();
        st.addTrack(dst.stream.getAudioTracks()[0]);
      } catch { /* pas grave : le PiP marche quand même, sans boutons Chrome */ }
      pipVideo.srcObject = st;
    }
    pipActive = true;
    pipLoadCover(player.current);
    pipDraw();
    await pipVideo.play().catch(() => {});
    await pipVideo.requestPictureInPicture();
    pipSyncSize(); pipDraw(); // le canvas épouse la fenêtre ouverte par Chrome
    togglePip(false); // la carte dans la page se range : la fenêtre système prend le relais
    pipVideo.pictureInPictureWindow?.addEventListener?.("resize", () => pipDraw());
    for (const d of [80, 250, 600, 1200]) setTimeout(pipDraw, d); // premières images du flux
  } catch (err) {
    pipActive = false;
    // repli : Document PiP (Chrome/Edge récents) si la vidéo PiP est refusée
    if ("documentPictureInPicture" in window) return popoutDoc();
    toast("Impossible d'ouvrir le mini-lecteur flottant ici");
  }
}

// secours : fenêtre Document PiP (mêmes commandes que la carte, copiées dans la fenêtre)
function renderPipQueue() {
  const w = pipWin;
  if (!w || w.closed) return;
  const box = w.document.querySelector(".mp-ql");
  if (!box) return;
  const i = player.index;
  const list = player.queue.slice(Math.max(0, i), i + 80);
  box.innerHTML = list.map((id, k) => {
    const t = trackCache.get(id);
    if (!t) return "";
    return `<div class="pq-row${k === 0 ? " cur" : ""}" data-qi="${Math.max(0, i) + k}">
      <div class="pq-cv">${cover(t.cover, 96, t.album)}</div>
      <div class="pq-tt"><div class="pq-t1">${esc(t.title)}</div><div class="pq-t2">${esc(t.artist || "")}</div></div>
      <div class="pq-dur">${t.dur ? fmtTime(t.dur) : ""}</div></div>`;
  }).join("");
  const qs = w.document.querySelector(".mp-qs");
  if (qs) qs.textContent = player.source?.label ? `Depuis ${player.source.label}` : "Lecture en cours";
  box.querySelector(".cur")?.scrollIntoView({ block: "nearest" });
}

// mini-lecteur « sorti » : une vraie fenêtre HTML (Document PiP) — tous les boutons sont
// cliquables (lecture, suivant, cœur, file d'attente), et il n'y a AUCUN bouton Chrome dedans.
async function popoutDoc() {
  try {
    const w = await window.documentPictureInPicture.requestWindow({ width: 800, height: 560 });
    pipWin = w;
    w.document.title = "Loom — mini-lecteur";
    for (const [k, v] of Object.entries(document.documentElement.dataset)) w.document.documentElement.dataset[k] = v;
    const st = w.document.createElement("style");
    st.textContent = `
      body { margin:0; background:#212124; color:#fff; font-family:'Segoe UI',system-ui,sans-serif; overflow:hidden; user-select:none; }
      .ic { width:1em; height:1em; fill:currentColor; display:block; }
      .mp { display:flex; height:100vh; }
      .mp-main { flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; padding:clamp(12px,4vh,26px) clamp(12px,3vw,26px); }
      .mp-head { display:flex; gap:18px; align-items:center; min-height:0; flex-wrap:wrap; }
      .mp-cv { width:min(180px,30vw,32vh); aspect-ratio:1; border-radius:10px; overflow:hidden; flex:none; background:#2c2c30; box-shadow:0 14px 34px #0009; }
      .mp-cv img { width:100%; height:100%; object-fit:cover; display:block; }
      .mp-cv .ph { width:100%; height:100%; display:grid; place-items:center; }
      .mp-cv .ph .ic { font-size:44px; }
      .mp-tt { min-width:0; flex:1; }
      .mp-t1 { font-size:clamp(15px,3.4vh,24px); font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .mp-t2 { font-size:clamp(12px,2.4vh,16px); color:#a7a7a7; margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .mp-spacer { flex:1; min-height:6px; }
      .mp-prog { display:flex; align-items:center; gap:12px; color:#a7a7a7; font-size:clamp(11px,2.1vh,13px); flex:none; }
      .mp-prog input[type=range] { flex:1; accent-color:#fff; height:4px; cursor:pointer; min-width:60px; }
      .mp-ctl { display:flex; align-items:center; justify-content:center; gap:12px; margin-top:14px; flex:none; }
      .mp-ctl button { background:none; border:0; padding:0; color:#c9c9c9; cursor:pointer; width:clamp(34px,8vh,46px); height:clamp(34px,8vh,46px); border-radius:50%; display:grid; place-items:center; font-size:clamp(17px,4vh,22px); transition:transform .12s, color .12s; }
      .mp-ctl button:hover { color:#fff; transform:scale(1.07); }
      .mp-ctl .p-play { background:#fff; color:#111; width:clamp(42px,10.5vh,58px); height:clamp(42px,10.5vh,58px); font-size:clamp(20px,4.6vh,26px); }
      .mp-ctl .p-play:hover { color:#111; transform:scale(1.05); }
      .mp-like { color:#a7a7a7 !important; }
      .mp-like.on { color:#1db954 !important; }
      .mp-q { width:300px; border-left:1px solid #ffffff14; display:flex; flex-direction:column; min-height:0; }
      .mp-qh { padding:20px 20px 10px; font-weight:700; font-size:17px; flex:none; }
      .mp-qs { padding:0 20px 6px; font-size:12.5px; color:#8f8f8f; flex:none; }
      .mp-ql { flex:1; overflow-y:auto; padding:0 8px 12px; min-height:0; }
      .pq-row { display:flex; gap:10px; align-items:center; padding:7px 10px; border-radius:6px; cursor:pointer; }
      .pq-row:hover { background:#ffffff12; }
      .pq-cv { width:38px; height:38px; border-radius:4px; overflow:hidden; flex:none; background:#2c2c30; }
      .pq-cv img { width:100%; height:100%; object-fit:cover; display:block; }
      .pq-tt { min-width:0; flex:1; }
      .pq-t1 { font-size:14px; font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .pq-t2 { font-size:12px; color:#8f8f8f; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .pq-dur { font-size:12px; color:#7a7a7a; flex:none; }
      .pq-row.cur .pq-t1 { color:#1db954; }
      @media (max-width:620px) { .mp { flex-wrap:wrap; } .mp-q { width:100%; border-left:0; border-top:1px solid #ffffff14; max-height:45vh; } }
      .mp-x { position:fixed; top:8px; right:10px; z-index:5; background:#ffffff14; border:0; color:#c9c9c9; width:28px; height:28px; border-radius:50%; display:grid; place-items:center; cursor:pointer; font-size:14px; }
      .mp-x:hover { background:#ffffff2a; color:#fff; }
      /* fenêtre moyenne : on serre déjà */
      @media (max-height:400px) {
        .mp-cv { width:min(96px,22vh); border-radius:8px; box-shadow:none; }
        .mp-cv .ph .ic { font-size:26px; }
        .mp-head { gap:12px; }
        .mp-ctl { margin-top:8px; }
      }
      /* fenêtre aplatie (bande) : commandes ÉPINGLÉES à droite, barre de temps ÉPINGLÉE en bas — toujours visibles */
      @media (max-height:320px) {
        .mp-q { display:none; }
        .mp-main { flex-direction:row; align-items:center; gap:12px; padding:10px 14px; position:relative; height:100vh; box-sizing:border-box; }
        .mp-head { flex:1 1 auto; min-width:0; flex-wrap:nowrap; }
        .mp-cv { width:clamp(38px,13vh,50px); border-radius:6px; box-shadow:none; }
        .mp-cv .ph .ic { font-size:16px; }
        .mp-t1 { font-size:14px; }
        .mp-t2 { font-size:11.5px; margin-top:1px; }
        .mp-spacer { display:none; }
        .mp-ctl { position:absolute; right:12px; top:50%; transform:translateY(-50%); margin:0; gap:6px; }
        .mp-ctl button { width:32px; height:32px; font-size:15px; }
        .mp-ctl .p-play { width:40px; height:40px; font-size:18px; }
        .mp-prog { position:absolute; left:14px; right:110px; bottom:5px; margin:0; }
        .mp-prog input[type=range] { height:3px; }
      }
      /* fenêtre minuscule en largeur : commandes sous le titre */
      @media (max-width:300px) and (max-height:320px) {
        .mp-main { flex-wrap:wrap; align-content:center; }
        .mp-ctl { position:static; transform:none; flex:1 1 100%; justify-content:center; }
        .mp-prog { position:static; flex:1 1 100%; }
      }`
    w.document.head.append(st);
    w.document.body.innerHTML = `
      <div class="mp">
        <div class="mp-main">
          <div class="mp-head">
            <div class="mp-cv"><div class="p-cover pip-art"></div></div>
            <div class="mp-tt"><div class="p-title mp-t1"></div><div class="p-artist mp-t2"></div></div>
          </div>
          <div class="mp-spacer"></div>
          <div class="mp-prog"><span class="p-cur">0:00</span><input type="range" class="p-seek" min="0" max="1000" value="0" step="1"><span class="p-dur">0:00</span></div>
          <div class="mp-ctl">
            <button class="p-prev" aria-label="Précédent">${icon("prev")}</button>
            <button class="p-play" aria-label="Lecture / pause">${icon("play")}</button>
            <button class="p-next" aria-label="Suivant">${icon("next")}</button>
            <button class="p-like mp-like" aria-label="Liker">${icon("heart")}</button>
          </div>
        </div>
        <div class="mp-q"><div class="mp-qh">File d'attente</div><div class="mp-qs"></div><div class="mp-ql"></div></div>
      </div>
      <button class="mp-x" aria-label="Fermer le mini-lecteur">${icon("close")}</button>`;
    // les symboles d'icônes APRÈS innerHTML (sinon ils sont effacés) et cachés proprement
    const sym = document.querySelector("body > svg[aria-hidden]");
    if (sym) {
      const clone = sym.cloneNode(true);
      clone.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
      w.document.body.prepend(clone);
    }
    bindControls(w.document);
    w.document.querySelectorAll(".p-seek").forEach(bindSeek);
    w.document.querySelector(".mp-ql")?.addEventListener("click", (e) => {
      const row = e.target.closest("[data-qi]");
      if (row) player.jump(+row.dataset.qi);
    });
    renderTrack(); renderState(); renderTime(); renderPipQueue();
    w.document.querySelector(".mp-x")?.addEventListener("click", () => w.close());
    w.addEventListener("pagehide", () => {
      if (pipWin === w) pipWin = null;
      renderState();
      togglePip(false); // fermé = fermé : rien ne se rouvre tout seul
    });
  } catch {
    // pas de Document PiP ici : fenêtre vidéo PiP (boutons Chrome) puis carte dans la page
    if ("requestPictureInPicture" in HTMLVideoElement.prototype) return popoutPip();
    toast("Impossible d'ouvrir le mini-lecteur flottant ici");
  }
}
pipVideo?.addEventListener("leavepictureinpicture", () => {
  pipActive = false;
  if (player.hasTrack) togglePip(true); // la carte revient dans la page
});
$(".pip-out", pipEl)?.addEventListener("click", (e) => { e.stopPropagation(); popoutPip(); });
const openFromPip = (e) => { e.stopPropagation(); togglePip(false); openNP(); };
$(".pip-stage", pipEl)?.addEventListener("click", openFromPip);
$(".pip-stage", pipEl)?.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") openFromPip(e); });
// déplacement : poignée de points (la position est retenue d'une session à l'autre)
$(".pip-head", pipEl)?.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button") || e.button !== 0) return;
  pipDrag = { x: e.clientX, y: e.clientY, l: pipEl.offsetLeft, t: pipEl.offsetTop };
  pipEl.setPointerCapture(e.pointerId);
  e.preventDefault();
});
pipEl.addEventListener("pointermove", (e) => {
  if (!pipDrag) return;
  const l = Math.min(innerWidth - pipEl.offsetWidth - 8, Math.max(8, pipDrag.l + e.clientX - pipDrag.x));
  const t = Math.min(innerHeight - pipEl.offsetHeight - 8, Math.max(8, pipDrag.t + e.clientY - pipDrag.y));
  pipEl.style.left = `${l}px`; pipEl.style.top = `${t}px`;
  pipEl.style.right = "auto"; pipEl.style.bottom = "auto";
});
pipEl.addEventListener("pointerup", () => {
  if (!pipDrag) return;
  pipDrag = null;
  storage.set("loom.pip.pos", `${pipEl.style.left}|${pipEl.style.top}`);
});
pipEl.addEventListener("pointercancel", () => { pipDrag = null; });
// position retenue (si l'écran a rétréci, on ramène la carte dans le cadre)
try {
  const pos = storage.get("loom.pip.pos", "");
  const [l, t] = String(pos).split("|");
  if (l && t) {
    pipEl.style.left = `${Math.min(parseInt(l, 10) || 8, Math.max(8, innerWidth - 348))}px`;
    pipEl.style.top = `${Math.min(parseInt(t, 10) || 8, Math.max(8, innerHeight - 120))}px`;
    pipEl.style.right = "auto"; pipEl.style.bottom = "auto";
  }
} catch { /* position par défaut */ }

// ======================================================================== appareils
playerEl.addEventListener("click", (e) => {
  if (isMobile() && !e.target.closest("button, a, input")) openNP();
});

// ======================================================================== appareils
function deviceMenu(anchor) {
  const st = player.pi.state;
  const piBusy = st && st.active && !st.paused && player.mode !== "pi";
  const onPi = player.mode === "pi";
  const a = player.audio;
  const local = player.mode === "local" && !cast.airplayOn && !cast.remoteOn;
  openMenu([
    { heading: "Appareil de lecture" },
    { icon: "device", label: "Ce navigateur", on: local, right: local ? "Actif" : "", onClick: () => player.setMode("local") },
    ...(cast.airplay ? [{
      icon: "airplay", label: "AirPlay…", on: cast.airplayOn, disabled: onPi,
      right: onPi ? "d'abord « Ce navigateur »" : cast.airplayOn ? "Actif" : "",
      onClick: () => { try { a.webkitShowPlaybackTargetPicker(); } catch (err) { toastError(err); } },
    }] : []),
    ...(cast.remote ? [{
      icon: "cast", label: "Chromecast…", on: cast.remoteOn, disabled: onPi,
      right: onPi ? "d'abord « Ce navigateur »" : cast.remoteOn ? "Actif" : "",
      onClick: () => a.remote.prompt().catch((err) => {
        if (err.name === "NotAllowedError" || err.name === "AbortError") return; // fenêtre fermée
        toast(a.currentSrc.startsWith("blob:") ? "Un titre téléchargé sur l'appareil ne peut pas être envoyé au Chromecast."
          : location.protocol === "https:" ? "Le Chromecast ne peut pas lire depuis Loom en HTTPS (certificat privé) : désactive le HTTPS pour l'utiliser."
          : "Aucun appareil Chromecast compatible trouvé sur le Wi-Fi.", { error: true });
      }),
    }] : []),
    {
      icon: "speaker", label: "Raspberry Pi (haut-parleurs)", on: onPi, disabled: !player.pi.available,
      right: !player.pi.available ? "mpv absent" : onPi ? "Actif" : piBusy ? "En lecture" : "",
      onClick: () => player.setMode("pi").then(() => toast("Lecture sur le Raspberry Pi")),
    },
  ], { anchor });
}
(function bindCast() {
  const a = player.audio;
  if (window.WebKitPlaybackTargetAvailabilityEvent) {
    a.addEventListener("webkitplaybacktargetavailabilitychanged", (e) => { cast.airplay = e.availability === "available"; });
    a.addEventListener("webkitcurrentplaybacktargetiswirelesschanged", () => { cast.airplayOn = !!a.webkitCurrentPlaybackTargetIsWireless; renderState(); });
  }
  if (a.remote && typeof a.remote.watchAvailability === "function") {
    a.remote.watchAvailability((available) => { cast.remote = available; }).catch(() => { cast.remote = false; });
    const upd = () => { cast.remoteOn = a.remote.state === "connected"; renderState(); };
    a.remote.addEventListener?.("connect", upd);
    a.remote.addEventListener?.("disconnect", upd);
  }
})();

// ======================================================================== paroles
let lyricsOpen = false;
function setLyricsOpen(on) {
  lyricsOpen = on;
  np.classList.toggle("show-lyrics", on);
  setLyricsVisible(on);
  $$(".p-lyrics").forEach((b) => b.classList.toggle("on", on));
}
// Téléphone : tout sur un seul écran qui défile — le lecteur, puis les paroles, puis « À suivre ».
// Les boutons paroles / file d'attente y amènent directement (rien à cocher).
const phoneNP = () => isMobile();
function scrollNP(sel) {
  const el = $(sel);
  if (el) requestAnimationFrame(() => el.scrollIntoView({ behavior: "smooth", block: "start" }));
}
function openLyrics() {
  openNP();
  if (phoneNP()) { scrollNP("#np-lyrics"); return; }
  setLyricsOpen(true);
}
$$(".p-lyrics").forEach((b) => b.addEventListener("click", (e) => {
  e.stopPropagation();
  if (np.hidden || phoneNP()) { openLyrics(); return; }
  setLyricsOpen(!lyricsOpen);
}));

// ======================================================================== minuterie de sommeil
function sleepLabel(left) {
  if (left == null) return "";
  if (left === "end") return "Fin du titre";
  const m = Math.ceil(left / 60);
  return `${m} min`;
}
function renderSleep() {
  const left = player.sleepLeft;
  $$(".p-sleep").forEach((b) => {
    b.classList.toggle("on", left != null);
    const badge = $(".sleep-badge", b);
    if (badge) badge.textContent = left != null ? sleepLabel(left) : "";
  });
}
function sleepMenu(anchor) {
  const left = player.sleepLeft;
  const opt = (minutes, label) => ({ label, onClick: () => player.setSleep(minutes).then(() => toast(minutes ? `Arrêt dans ${label.toLowerCase()}` : "Minuterie désactivée")) });
  openMenu([
    { heading: "Minuterie de sommeil" },
    ...(left != null ? [{ icon: "close", label: "Désactiver", onClick: () => player.setSleep(0).then(() => toast("Minuterie désactivée")) }, "hr"] : []),
    opt(10, "10 minutes"), opt(20, "20 minutes"), opt(30, "30 minutes"), opt(45, "45 minutes"), opt(60, "1 heure"),
    "hr",
    opt("end", "Fin du titre en cours"),
  ], { anchor });
}
$$(".p-sleep").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); sleepMenu(b); }));
player.addEventListener("sleep", renderSleep);
setInterval(() => { if (player.sleepLeft != null) renderSleep(); }, 1000);

// ======================================================================== file d'attente
function queueRow(id, qi, cur = false) {
  const t = trackCache.get(id);
  if (!t) {  // (titre pas encore connu, ex. hors connexion : une ligne quand même, sinon les positions du glisser-déposer se décalent)
    return `<div class="row" data-qi="${qi}"><div class="c-title"><div class="tt"><div class="t1 dim">Titre non chargé</div></div></div>${cur ? "<div></div><div></div>" : `<button class="icon-btn c-rm" data-qrm="${qi}" aria-label="Retirer">${icon("close", "sm")}</button><div class="grip">${icon("grip", "sm")}</div>`}</div>`;
  }
  const sug = !cur && player.sugIds?.has(id);
  return `<div class="row${cur ? " playing" : ""}" data-qi="${qi}">
    <div class="c-title"><div class="rc">${cover(t.cover, 96, t.album)}</div><div class="tt"><div class="t1">${esc(t.title)}</div><div class="t2">${artistLinks(t)}</div>${sug ? `<div class="t2 sug">${icon("sparkles", "sm")} suggestion Smart Shuffle</div>` : ""}</div></div>
    ${cur ? "<div></div><div></div>" : `<button class="icon-btn c-rm" data-qrm="${qi}" aria-label="Retirer">${icon("close", "sm")}</button><div class="grip">${icon("grip", "sm")}</div>`}
  </div>`;
}
function renderQueueInto(target, compact = false) {
  if (!target) return;
  const i = player.index;
  const upcoming = player.queue.slice(i + 1, i + 101);
  const manual = Math.max(0, player.manualEnd - i);
  target.innerHTML = `
    <div class="q-head"><h3>File d'attente</h3><span style="display:flex;gap:6px;align-items:center">
      <button class="btn sm${jamActive() ? " white" : ""}" data-jam title="Tes potes ajoutent des titres depuis leur téléphone">${icon("qr", "sm")} ${jamActive() ? "Soirée en cours" : "Mode soirée"}</button>
      ${compact ? "" : `<button class="icon-btn" data-qclose aria-label="Fermer">${icon("close")}</button>`}</span></div>
    ${player.hasTrack ? `<div class="q-sec">En cours de lecture</div><div class="q-list">${queueRow(player.currentId, i, true)}</div>` : `<p class="muted">Rien en lecture.</p>`}
    ${upcoming.length ? `<div class="q-sec"><span>${manual ? "À suivre dans la file" : `À suivre${player.source?.label ? ` · ${esc(player.source.label)}` : ""}`}</span><button data-qclear>Effacer</button></div>
      <div class="q-list" data-qlist>${upcoming.map((id, k) => queueRow(id, i + 1 + k)).join("")}</div>` : ""}
    ${player.queue.length - i - 1 > 100 ? `<p class="dim" style="font-size:12px;padding:8px">+ ${player.queue.length - i - 101} autres titres</p>` : ""}`;
  $("[data-qclose]", target)?.addEventListener("click", toggleQueue);
  $("[data-jam]", target)?.addEventListener("click", (e) => { e.stopPropagation(); openJam(); });
  $("[data-qclear]", target)?.addEventListener("click", () => player.clearUpcoming());
  const ql = $("[data-qlist]", target);
  if (ql) makeSortable(ql, { onEnd: (from, to) => player.move(i + 1 + from, i + 1 + to) });
}
function toggleQueue() {
  queuePanel.hidden = !queuePanel.hidden;
  $$(".p-queue, .np-queue-btn").forEach((b) => b.classList.toggle("on", !queuePanel.hidden));
  if (!queuePanel.hidden) renderQueueInto(queuePanel);
}

// ======================================================================== lecteur plein écran
function openNP() {
  if (!player.hasTrack) return;
  const wasHidden = np.hidden;
  np.hidden = false;
  np.classList.remove("closing");
  np.classList.toggle("all-in-one", phoneNP());
  if (phoneNP()) {
    setLyricsVisible(true); // les paroles suivent la chanson sous le lecteur
    if (wasHidden) $(".np-inner").scrollTop = 0;
  }
  renderTrack(); renderState(); renderTime();
}
function closeNP() {
  np.classList.add("closing");
  if (lyricsOpen) setLyricsOpen(false);
  else if (np.classList.contains("all-in-one")) setLyricsVisible(false);
  setTimeout(() => { np.hidden = true; np.classList.remove("closing"); }, 200);
}
$(".np-close").addEventListener("click", closeNP);
$(".np-more").addEventListener("click", (e) => { if (player.current) openTrackMenu(player.current, { anchor: e.currentTarget }); });
np.addEventListener("click", (e) => { if (e.target.closest("a[href]")) closeNP(); });
// glisser vers le bas pour fermer (mobile)
let swipeY = null;
np.addEventListener("touchstart", (e) => {
  // (glisser vers le bas ferme seulement quand on est tout en haut : sinon c'est un défilement)
  if (!e.target.closest("input, .np-side, .np-lyrics") && $(".np-inner").scrollTop <= 0) swipeY = e.touches[0].clientY;
}, { passive: true });
np.addEventListener("touchmove", (e) => {
  if (swipeY == null) return;
  const dy = e.touches[0].clientY - swipeY;
  if (dy > 0) $(".np-inner").style.transform = `translateY(${dy * 0.6}px)`;
}, { passive: true });
np.addEventListener("touchend", (e) => {
  if (swipeY == null) return;
  const dy = e.changedTouches[0].clientY - swipeY;
  $(".np-inner").style.transform = "";
  swipeY = null;
  if (dy > 110) closeNP();
});

// ======================================================================== barre latérale
let libFilter = storage.get("loom.libf", "playlists");
let libSort = storage.get("loom.libsort", "recent"); // "recent" | "az"
let sideSeq = 0;
function applyLibFilter() {
  const q = ($("#lib-q")?.value || "").trim().toLowerCase();
  $$("#lib-list .lib-item").forEach((a) => { a.style.display = !q || a.textContent.toLowerCase().includes(q) ? "" : "none"; });
}
async function renderSidebar() {
  const box = $("#lib-list");
  $$("[data-libf]").forEach((c) => c.classList.toggle("on", c.dataset.libf === libFilter));
  const token = ++sideSeq;
  try {
    let html = "";
    const chip = $('[data-libf="downloads"]');
    if (chip) chip.hidden = !offline.supported || (!offline.hasDownloads && !offline.active);
    if (offline.active || libFilter === "downloads") {
      const cols = [...offline.collections.values()].sort((a, b) => b.at - a.at);
      html = cols.map((c) => {
        const p = offline.progress(c.key);
        const m = c.meta || {};
        const art = c.key === "liked" ? likedCover() : c.key.startsWith("album:") ? cover(m.cover, 96, c.name, "disc") : playlistCover(m.mosaic || m.cover ? m : { mosaic: (m.tracks || []).map((x) => x.cover).filter(Boolean) }, 96);
        const sub = p.state === "busy" ? `Téléchargement ${p.done}/${p.total}` : `${c.kind} • ${p.total} titre${p.total > 1 ? "s" : ""}`;
        return `<a class="lib-item" href="${hrefOf(c.key)}"><div class="li-cover">${art}</div><div class="li-text"><div class="li-1 ell">${esc(c.name)}</div><div class="li-2 ell"><svg class="ic dlm on"><use href="#i-dl-done"/></svg>${esc(sub)}</div></div></a>`;
      }).join("");
      if (!cols.length) html = `<div class="lib-empty"><b>Rien sur cet appareil</b><p>Télécharge un album ou une playlist pour l'écouter sans le Pi.</p></div>`;
      if (token !== sideSeq) return;
      box.innerHTML = html;
      highlightSidebar();
      applyLibFilter();
      markPlaying();
      return;
    }
    if (libFilter === "albums") {
      const albums = await api.get(`/api/albums?sort=${libSort === "az" ? "name" : "played"}`);
      html = albums.slice(0, 300).map((a) => `<a class="lib-item" data-playkey="album:${a.id}" href="#/album/${a.id}"><div class="li-cover">${cover(a.cover, 96, a.name, "disc")}</div><div class="li-text"><div class="li-1 ell">${esc(a.single ? "Singles" : a.name)}</div><div class="li-2 ell">Album • ${esc(a.artist)}</div></div></a>`).join("");
    } else if (libFilter === "artists") {
      const artists = await api.get(`/api/artists?sort=${libSort === "az" ? "name" : "plays"}`);
      html = artists.slice(0, 300).map((a) => `<a class="lib-item round" data-playkey="artist:${esc(a.name)}" href="#/artist/${enc(a.name)}"><div class="li-cover">${cover(a.cover, 96, a.name, "user")}</div><div class="li-text"><div class="li-1 ell">${esc(a.name)}</div><div class="li-2">Artiste</div></div></a>`).join("");
    } else {
      const [pls, inf, smartPls] = await Promise.all([api.get("/api/playlists"), api.get("/api/info"), api.get("/api/smart").catch(() => [])]);
      info = inf;
      const az = libSort === "az";
      const byName = (a, b) => a.name.localeCompare(b.name, "fr");
      const pls2 = az ? [...pls].sort(byName) : pls;
      const smart2 = az ? [...smartPls].sort(byName) : smartPls;
      html = `<a class="lib-item" data-playkey="liked" href="#/liked"><div class="li-cover">${likedCover()}</div><div class="li-text"><div class="li-1 ell">Titres likés</div><div class="li-2 ell">Playlist • ${inf.stats.liked} titre${inf.stats.liked > 1 ? "s" : ""}</div></div></a>`
        + pls2.map((p) => `<a class="lib-item" data-playkey="playlist:${p.id}" href="#/playlist/${p.id}"><div class="li-cover">${playlistCover(p, 96)}</div><div class="li-text"><div class="li-1 ell">${esc(p.name)}</div><div class="li-2 ell">Playlist • ${p.count} titre${p.count > 1 ? "s" : ""}</div></div></a>`).join("")
        + smart2.map((p) => `<a class="lib-item" data-playkey="smart:${p.id}" href="#/smart/${p.id}"><div class="li-cover">${smartCover(p, 96)}</div><div class="li-text"><div class="li-1 ell">${esc(p.name)}</div><div class="li-2 ell">Intelligente • ${p.count} titre${p.count > 1 ? "s" : ""}</div></div></a>`).join("");
      if (!pls.length && !smartPls.length) html += `<div class="lib-empty"><b>Crée ta première playlist</b><p>C'est simple, on va t'aider.</p><button class="pill-btn" data-act="new-playlist">Créer une playlist</button></div>`;
    }
    if (token !== sideSeq) return;
    box.innerHTML = html || `<div class="lib-empty"><b>Rien pour l'instant</b><p>Importe de la musique pour commencer.</p><a class="pill-btn" href="#/import">Importer</a></div>`;
    highlightSidebar();
    applyLibFilter();
    markPlaying();
    const sb = $("#lib-sort");
    if (sb) { sb.classList.toggle("on", libSort === "az"); sb.title = libSort === "az" ? "Trier : A-Z (cliquer pour récents)" : "Trier : récents (cliquer pour A-Z)"; }
  } catch { /* hors ligne */ }
}
function highlightSidebar() {
  const h = location.hash || "#/";
  $$(".lib-item").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === h));
}
addEventListener("hashchange", highlightSidebar);

// ======================================================================== événements globaux
bus.addEventListener("liked", (e) => {
  const { id, liked: on } = e.detail;
  $$(`[data-like="${id}"]`).forEach((b) => {
    b.classList.toggle("on", on);
    b.innerHTML = icon(on ? "heart-fill" : "heart");
    b.setAttribute("aria-label", on ? "Retirer des titres likés" : "Liker");
  });
  if (player.currentId === id) renderLike();
  if (libFilter === "playlists") renderSidebar();
  if (currentRoute === "liked" && !on) router.refresh();
});
bus.addEventListener("playlists", () => renderSidebar());
bus.addEventListener("library", async () => {
  renderSidebar();
  if (player.hasTrack) {
    // rafraîchit le titre en cours et la suite de la file (pochettes, infos modifiées)
    const ids = player.queue.slice(Math.max(0, player.index - 1), player.index + 120);
    try {
      await api.get(`/api/tracks/by-ids?ids=${ids.join(",")}`);
      renderTrack(); player._updateMediaSession();
      if (!queuePanel.hidden) renderQueueInto(queuePanel);
    } catch { /* hors ligne */ }
  }
  if (["home", "library", "tracks"].includes(currentRoute)) router.refresh();
});

function newMenu(anchor) {
  openMenu([
    { heading: "Créer" },
    { icon: "plus", label: "Nouvelle playlist", onClick: async () => { try { const p = await createPlaylist(); location.hash = `#/playlist/${p.id}`; } catch (err) { toastError(err); } } },
    { icon: "sparkles", label: "Playlist intelligente…", right: "se remplit toute seule", onClick: () => openSmartEditor() },
  ], { anchor });
}

// ======================================================================== écoute hors connexion
async function toggleOffline(key, btn) {
  if (offline.isSaved(key)) {
    const c = offline.collections.get(key);
    const ok = await confirmDialog({ title: "Retirer de cet appareil ?", text: `« ${c.name} » ne sera plus disponible hors connexion. Rien n'est supprimé du Raspberry Pi.`, ok: "Retirer" });
    if (!ok) return;
    try { await offline.remove(key); toast("Retiré de cet appareil"); } catch (err) { toastError(err); }
    return;
  }
  if (offline.active) { toast("Reconnecte-toi au Raspberry Pi pour télécharger", { error: true }); return; }
  btn?.classList.add("busy");
  try {
    await offline.add(key);
    const c = offline.collections.get(key);
    toast(`Téléchargement de « ${c?.name || "la sélection"} » sur cet appareil…`);
  } catch (err) { btn?.classList.remove("busy"); toastError(err); }
}
let offlineRefreshT = 0;
offline.addEventListener("change", () => {
  refreshOffline(document);
  const chip = $('[data-libf="downloads"]');
  const wantChip = offline.supported && (offline.hasDownloads || offline.active);
  if (chip) chip.hidden = !wantChip;
  if (!wantChip && libFilter === "downloads") { libFilter = "playlists"; storage.set("loom.libf", libFilter); renderSidebar(); return; }
  // la liste latérale ne dépend des téléchargements que quand elle les affiche
  if (libFilter === "downloads" || offline.active) { clearTimeout(offlineRefreshT); offlineRefreshT = setTimeout(renderSidebar, 300); }
});
offline.addEventListener("problem", (e) => toast(e.detail, { error: true }));
let appStarted = false; // avant la fin du démarrage, start() s'occupe lui-même de l'affichage
offline.addEventListener("status", async () => {
  document.body.classList.toggle("offline", offline.active);
  $("#offline-bar").hidden = !offline.active;
  if (!appStarted) return;
  if (offline.active) {
    toast("Hors connexion : ta musique téléchargée reste disponible");
  } else {
    toast("De nouveau connecté au Raspberry Pi");
    try { info = await api.get("/api/info"); setMe(info); player.connectPi(info.pi); } catch { /* ignore */ }
  }
  renderSidebar();
  // La page affichée reste à l'écran tant qu'elle est bonne : passer hors connexion ne la remplace
  // plus par une page vide (seulement si elle n'a pas pu se charger) ; au retour du réseau, on
  // recharge celles affichées hors connexion ou en erreur.
  if (offline.active ? lastRender.failed : (lastRender.offline || lastRender.failed)) router.refresh();
});

// ======================================================================== glisser-déposer global
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragenter", (e) => {
  if (!hasFiles(e) || document.querySelector(".modal")) return;
  dragDepth++;
  $("#drop").hidden = false;
});
addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("#drop").hidden = true;
});
addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener("drop", async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("#drop").hidden = true;
  if (document.querySelector(".modal")) return;
  enqueue(await filesFromDrop(e.dataTransfer));
});

// ======================================================================== raccourcis clavier
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.altKey || document.querySelector(".modal, .menu")) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  if (k === " " || k === "k") { if (e.target.closest?.("button, a") && k === " ") return; e.preventDefault(); player.toggle(); }
  else if (k === "ArrowRight") { e.preventDefault(); mod ? player.next() : player.seek(player.position + 10); }
  else if (k === "ArrowLeft") { e.preventDefault(); mod ? player.prev() : player.seek(player.position - 10); }
  else if (k === "ArrowUp" && mod) { e.preventDefault(); player.setVolume(player.volume + 0.05); }
  else if (k === "ArrowDown" && mod) { e.preventDefault(); player.setVolume(player.volume - 0.05); }
  else if ((k === "a" || k === "A") && mod) { e.preventDefault(); selectAll(); }
  else if (mod) return;
  else if (k === "m") player.toggleMute();
  else if (k === "s") player.toggleShuffle();
  else if (k === "r") player.cycleRepeat();
  else if (k === "l" && player.current) toggleLike(player.currentId).catch(toastError);
  else if (k === "q") toggleQueue();
  else if (k === "f") (np.hidden ? openNP() : closeNP());
  else if ((k === "p" || k === "P") && player.current) { if (np.hidden) openLyrics(); else setLyricsOpen(!lyricsOpen); }
  else if (k === "/") { e.preventDefault(); if (currentRoute === "search") $("#q")?.focus(); else location.hash = "#/search"; }
  else if (k === "Escape" && !np.hidden) closeNP();
  else if (k === "Escape" && selecting()) clearSelection();
});

// ======================================================================== démarrage
(async function start() {
  view.innerHTML = `<div class="spinner" aria-label="Chargement"></div>`;  // (jamais d'écran noir pendant la connexion)
  await offline.init().catch(() => { offline.supported = false; });
  const probing = offline.ready ? offline.probe(true) : Promise.resolve(true);
  let reachable = await Promise.race([probing, new Promise((r) => setTimeout(() => r(null), 700))]);
  if (reachable === null) {
    // le serveur tarde à répondre (Pi éteint, Wi-Fi faible) : si on a de quoi afficher, on démarre TOUT DE SUITE avec
    // ce qui est gardé sur l'appareil ; la suite du sondage ramène l'appli en ligne toute seule dès que le Pi répond
    const kept = offline.hasDownloads || (await hasCachedPages().catch(() => false));
    if (kept) {
      info = (await keptPage("/api/info").catch(() => undefined)) || null;
      if (info) setMe(info);
      reachable = false;
      offline.setActive(true);
    } else reachable = await probing;
  }
  if (reachable) {
    try { info = await api.get("/api/info"); setMe(info); bindPageOwner(info.me?.id).catch(() => {}); } catch { info = null; }
    if (info?.me?.role === "admin") startAskBadge();
    ensureTerms(info);
    if (info) showWhatsNew(info);
  }
  // serveur éteint : de la musique téléchargée OU des pages gardées suffisent pour ouvrir l'appli en mode hors connexion
  const keptPages = !info && !offline.hasDownloads ? await hasCachedPages().catch(() => false) : false;
  if (!info && !offline.hasDownloads && !keptPages) {
    view.innerHTML = `<div class="page">${emptyState("speaker", "Serveur injoignable", "Vérifie que le Raspberry Pi est allumé et que tu es sur le même Wi-Fi. Loom se reconnecte tout seul dès qu'il répond.", `<button class="btn white" onclick="location.reload()">Réessayer</button>`)}</div>`;
    offline.addEventListener("status", () => { if (!offline.active) location.reload(); });
    return;
  }
  if (!info) offline.setActive(true);
  document.body.classList.toggle("offline", offline.active);
  $("#offline-bar").hidden = !offline.active;
  renderVolume();
  await player.init();
  if (info && reachable !== false) player.connectPi(info.pi);
  renderTrack(); renderState(); renderTime(); renderSleep();
  renderSidebar();
  router.go();
  appStarted = true;
  bindResume(player);
  bindJam(player);
  onJam(() => { if (!queuePanel.hidden) renderQueueInto(queuePanel); if (!np.hidden) renderQueueInto($("#np-queue"), true); });
  autoOffline.start();
  startPrefetch();
  if (!offline.active) { offline.syncAll(); offline.flushPlays(); offline.resume(); }
  // l'appli elle-même est gardée sur l'appareil (s'ouvre sans le Pi) : seulement en contexte sécurisé
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* certificat non approuvé, navigation privée… */ });
  }
  if (!offline.active) setTimeout(() => warmPages().catch(() => {}), 9000);
})();

// Pages principales gardées sur l'appareil (accueil, bibliothèque, playlists…) : chargées une à une,
// en tâche de fond, quand le réseau est libre. Sur un réseau faible (VPN, 4G), changer de page les
// affiche alors tout de suite, sans faire attendre — ni couper — la musique.
async function warmPages() {
  if (navigator.connection?.saveData) return;
  const urls = ["/api/home", "/api/playlists", "/api/smart", "/api/liked", "/api/albums", "/api/artists", "/api/genres", "/api/info"];
  try {
    const pls = await api.get("/api/playlists");
    for (const p of (pls || []).slice(0, 25)) urls.push(`/api/playlists/${p.id}`);
  } catch { return; }
  for (const u of urls) {
    if (offline.active || document.hidden) return;
    // pas pendant qu'un titre se charge : la musique passe d'abord
    for (let i = 0; i < 20 && !player.paused && player.audio.readyState < 3; i++) await new Promise((r) => setTimeout(r, 1000));
    try { await api.get(u); } catch { return; }
    await new Promise((r) => setTimeout(r, 400));
  }
}
