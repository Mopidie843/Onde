// Vidéos YouTube et Podcasts : recherche/lecture de vidéos, abonnements RSS et épisodes.
import { api, cachePodTrack } from "./api.js";
import { $, esc, icon } from "./util.js";
import { toast, toastError, openModal } from "./ui.js";

// Contexte de l'app (lecteur, rafraîchissement de page) : branché par app.js au démarrage
let page = null;
export function bindMedia(ctx) { page = ctx; }

// ---------------------------------------------------------------- utilitaires
const durTxt = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const dateTxt = (ts) => {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
};

// ---------------------------------------------------------------- vidéos
export async function videosView(el) {
  document.title = "Vidéos · LOOM";
  el.innerHTML = `<div class="page vids-page">
    <div class="page-head"><h1 class="page-title">${icon("video")} Vidéos YouTube</h1></div>
    <form class="vids-form" id="vids-form">
      <input class="field" id="vids-q" placeholder="Chercher un clip, un live, un concert…" autocomplete="off" maxlength="200">
      <button class="btn white" type="submit">${icon("search")} Chercher</button>
    </form>
    <p class="muted" id="vids-hint">Clique une vidéo pour la regarder ici, sans quitter Loom. « Télécharger l'audio » l'ajoute à ta bibliothèque.</p>
    <div class="vid-acct muted" id="vids-acct"></div>
    <div id="vids-results" class="vids-grid"><div class="muted" style="grid-column:1/-1">Tape une recherche pour commencer ✨</div></div>
  </div>`;

  const results = $("#vids-results", el);
  // état du compte YouTube (cookies.txt déposé dans le dossier data ?)
  api.get("/api/videos/account").then((a) => {
    if (a.connected && a.valid === false) {
      $("#vids-acct", el).innerHTML = "🟠 Fichier cookies détecté mais pas au bon format (Netscape attendu) — la recherche marche sans compte. Ré-exporte avec l\'extension « Get cookies.txt LOCALLY » (bouton <b>Export</b>) et remplace le fichier.";
      return;
    }
    $("#vids-acct", el).innerHTML = a.connected
      ? `🟢 Compte YouTube connecté — vidéos privées, limites d'âge et abonnements débloqués.`
      : `⚪ Compte YouTube non connecté (la recherche marche quand même). Pour connecter ton compte :
         <details class="vid-acct-help"><summary>Comment connecter mon compte ?</summary>
         <ol><li>Sur ton PC, installe l'extension Chrome <b>« Get cookies.txt LOCALLY »</b></li>
         <li>Ouvre <b>youtube.com</b> (connecté à ton compte), clique l'extension → <b>Export</b> (format Netscape)</li>
         <li>Sur le NAS, dépose le fichier : <code>sudo cp cookies.txt /mnt/tank/docker/onde/data/cookies.txt</code></li>
         <li>Relance une recherche ici — c'est connecté 🎉</li></ol></details>`;
  }).catch(() => {});
  const openVideo = (v) => {
    let hls = null;
    const modal = openModal({ title: v.title, wide: true, onClose: () => { try { hls?.destroy(); } catch {} }, body: `<div class="vid-player">
      <video controls autoplay playsinline preload="metadata"></video>
      <div class="vid-err" hidden></div>
      <div class="vid-meta"><b>${esc(v.title)}</b><span class="muted">${esc(v.channel || "")}${v.dur ? ` · ${durTxt(v.dur)}` : ""}</span></div>
      <div class="vid-actions">
        <button class="btn" data-vid-dl>${icon("download")} Télécharger l'audio</button>
      </div>
    </div>` });
    // le flux est du HLS : Safari le lit tout seul, Chrome a besoin de hls.js (livré avec l'appli)
    const video = modal.el.querySelector("video");
    const hlsSrc = `/api/videos/${encodeURIComponent(v.id)}/stream`;
    const errBox = modal.el.querySelector(".vid-err");
    let recovered = false;
    const vidFail = (msg) => {
      if (errBox) { errBox.hidden = false; errBox.textContent = "⚠️ " + msg; }
      toastError("Vidéo : " + msg);
    };
    video.addEventListener("error", () => {
      const c = video.error?.code;
      vidFail(c === 4
        ? "le navigateur n'arrive pas à lire ce flux — recharge la page (Ctrl+Shift+R) puis réessaie"
        : "lecture interrompue (erreur " + (c || "?") + ")");
    });
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = hlsSrc;
    } else if (window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 60, manifestLoadMaxRetry: 2, fragLoadMaxRetry: 4 });
      hls.loadSource(hlsSrc);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && !recovered) {
          recovered = true;
          hls.startLoad(); // relance une fois : souvent un segment qui a timeouté
          return;
        }
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
          recovered = true;
          hls.recoverMediaError();
          return;
        }
        vidFail("lecture impossible : " + (data.details || "flux indisponible"));
        hls.destroy(); hls = null;
      });
    } else {
      vidFail("le lecteur n'est pas chargé — fais Ctrl+Shift+R puis rouvre la vidéo");
    }
    modal.el.querySelector("[data-vid-dl]")?.addEventListener("click", async (e) => {
      const b = e.currentTarget;
      b.disabled = true; b.textContent = "Téléchargement en cours…";
      try {
        await api.post("/api/import-url", { url: `https://www.youtube.com/watch?v=${v.id}`, name: v.title });
        toast("Audio ajouté à ta bibliothèque 🎉");
        b.textContent = "Ajouté ✅";
      } catch (err) {
        toastError(err?.message || "Téléchargement impossible"); b.disabled = false; b.textContent = "Réessayer";
      }
    });
  };

  const run = async (q) => {
    results.innerHTML = `<div class="muted" style="grid-column:1/-1">Recherche en cours…</div>`;
    try {
      const r = await api.get(`/api/videos/search?q=${encodeURIComponent(q)}`);
      if (!r.videos.length) { results.innerHTML = `<div class="muted" style="grid-column:1/-1">Aucun résultat 😕</div>`; return; }
      results.innerHTML = r.videos.map((v) => `
        <button class="vid-card" data-vid="${esc(v.id)}">
          <span class="vid-thumb"><img src="${esc(v.thumb)}" alt="" loading="lazy">${v.dur ? `<i>${durTxt(v.dur)}</i>` : ""}</span>
          <span class="vid-t">${esc(v.title)}</span>
          <span class="vid-c">${esc(v.channel || "")}</span>
        </button>`).join("");
      results.querySelectorAll("[data-vid]").forEach((c) =>
        c.addEventListener("click", () => {
          const v = r.videos.find((x) => x.id === c.dataset.vid);
          if (v) openVideo(v);
        }));
    } catch (err) {
      results.innerHTML = `<div class="muted" style="grid-column:1/-1">${esc(err?.message || "Recherche impossible")}</div>`;
    }
  };
  $("#vids-form", el).addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#vids-q", el).value.trim();
    if (q) run(q);
  });
}

// ---------------------------------------------------------------- podcasts
export async function podcastsView(el) {
  document.title = "Podcasts · LOOM";
  el.innerHTML = `<div class="page pods-page">
    <div class="page-head"><h1 class="page-title">${icon("mic")} Podcasts</h1></div>
    <form class="pods-form" id="pods-find-form">
      <input class="field" id="pods-q" placeholder="Chercher un podcast par son nom…" autocomplete="off" maxlength="120">
      <button class="btn white" type="submit">${icon("search")} Chercher</button>
    </form>
    <p class="muted" id="pods-hint">Catalogue français 🇫🇷 — cherche un podcast, abonne-toi en un clic. Ou colle une adresse RSS en dessous.</p>
    <div id="pods-results" class="pods-grid"><div class="muted">Cherche un podcast ci-dessus, abonne-toi en un clic ✨</div></div>
    <details class="pods-rss">
      <summary class="muted">Tu as déjà l'adresse RSS du flux ? Coller un lien à la main</summary>
      <form class="pods-form" id="pods-form">
        <input class="field" id="pods-url" placeholder="https://…/feed.xml (flux RSS du podcast)" autocomplete="off" maxlength="500">
        <button class="btn white" type="submit">${icon("plus")} S'abonner</button>
      </form>
    </details>
    <div id="pods-list" class="pods-list"><div class="muted">Chargement…</div></div>
  </div>`;

  const list = $("#pods-list", el);
  const render = async () => {
    const r = await api.get("/api/podcasts");
    if (!r.podcasts.length) {
      list.innerHTML = `<div class="muted">Aucun abonnement pour l'instant. Cherche un podcast ci-dessus 💡</div>`;
      return;
    }
    list.innerHTML = r.podcasts.map((p) => `
      <a class="pod-card" href="#/podcast/${p.id}">
        <img class="pod-cv" src="${esc(p.cover || "")}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
        <span class="pod-body"><b>${esc(p.title)}</b><small class="dim">${esc(p.author || "")} · ${p.episodes} épisode${p.episodes > 1 ? "s" : ""}</small></span>
        <button class="icon-btn pod-del" data-pod-del="${p.id}" title="Se désabonner" aria-label="Se désabonner">${icon("close")}</button>
      </a>`).join("");
    list.querySelectorAll("[data-pod-del]").forEach((b) => b.addEventListener("click", async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!confirm("Se désabonner de ce podcast ? (les épisodes téléchargés seront retirés)")) return;
      await api.del(`/api/podcasts/${b.dataset.podDel}`);
      toast("Désabonné"); render();
    }));
  };
  $("#pods-form", el).addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = $("#pods-url", el).value.trim();
    if (!url) return;
    toast("Abonnement en cours…");
    try {
      const r = await api.post("/api/podcasts", { url });
      toast(`Abonné à « ${r.title} » (${r.added} épisode${r.added > 1 ? "s" : ""} ajouté${r.added > 1 ? "s" : ""})`);
      location.hash = `#/podcast/${r.id}`;
    } catch (err) { toastError(err?.message || "Impossible de s'abonner"); }
  });
  // --- recherche dans le catalogue public (Apple Podcasts) : abonnement en un clic
  const findForm = $("#pods-find-form", el);
  const found = $("#pods-results", el);
  const subscribeTo = async (feed, title) => {
    toast(`Abonnement \u00e0 \u00ab ${title} \u00bb\u2026`);
    try {
      const r = await api.post("/api/podcasts", { url: feed });
      toast(`Abonn\u00e9 \u2728 (${r.added} \u00e9pisode${r.added > 1 ? "s" : ""})`);
      location.hash = `#/podcast/${r.id}`;
    } catch (err) { toastError(err?.message || "Impossible de s'abonner"); }
  };
  findForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = $("#pods-q", el).value.trim();
    if (!q) return;
    found.innerHTML = `<div class="muted">Recherche en cours\u2026</div>`;
    try {
      const r = await api.get(`/api/podcasts/search?q=${encodeURIComponent(q)}`);
      if (!r.podcasts.length) { found.innerHTML = `<div class="muted">Aucun podcast trouv\u00e9 pour \u00ab ${esc(q)} \u00bb</div>`; return; }
      found.innerHTML = r.podcasts.map((p) => `
        <div class="pod-find">
          <img class="pod-cv" src="${esc(p.cover)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
          <span class="pod-body"><b>${esc(p.title)}</b><small class="dim">${esc(p.author || "")}${p.count ? ` \u00b7 ${p.count} \u00e9pisodes` : ""}</small></span>
          <button class="btn pod-sub" data-feed="${esc(p.url)}" data-title="${esc(p.title)}">${icon("plus")} S'abonner</button>
        </div>`).join("");
      found.querySelectorAll("[data-feed]").forEach((b) =>
        b.addEventListener("click", () => subscribeTo(b.dataset.feed, b.dataset.title)));
    } catch (err) {
      found.innerHTML = `<div class="muted">${esc(err?.message || "Recherche impossible")}</div>`;
    }
  });
  try { await render(); } catch (err) { list.innerHTML = `<div class="muted">${esc(err?.message || "Erreur")}</div>`; }
}

export async function podcastView(el, [pid]) {
  pid = +pid;
  el.innerHTML = `<div class="page pod-page"><div class="muted">Chargement…</div></div>`;
  let pod, eps;
  try {
    const all = await api.get("/api/podcasts");
    pod = all.podcasts.find((p) => p.id === pid);
    if (!pod) { el.innerHTML = `<div class="page"><p class="muted">Podcast introuvable.</p></div>`; return; }
    eps = (await api.get(`/api/podcasts/${pid}/episodes`)).episodes;
  } catch (err) {
    el.innerHTML = `<div class="page"><p class="muted">${esc(err?.message || "Erreur")}</p></div>`; return;
  }
  document.title = `${pod.title} · LOOM`;
  el.innerHTML = `<div class="page pod-page">
    <div class="pod-hero">
      <img class="pod-hero-cv" src="${esc(pod.cover || "")}" alt="" onerror="this.style.visibility='hidden'">
      <div class="pod-hero-b"><small class="dim">PODCAST</small><h1 class="page-title">${esc(pod.title)}</h1>
        <p class="muted">${esc(pod.author || "")} · ${eps.length} épisode${eps.length > 1 ? "s" : ""}</p>
        <div class="pod-hero-a">
          <button class="btn white" id="pod-latest">${icon("play")} Écouter le dernier</button>
          <button class="btn" id="pod-refresh">${icon("swap")} Nouveaux épisodes</button>
        </div>
      </div>
    </div>
    <div id="pod-eps">${eps.map((ep) => `
      <div class="row pod-ep" data-eid="${ep.id}">
        <button class="fab pod-play" title="Écouter" aria-label="Écouter">${icon("play")}</button>
        <div class="row-body"><b>${esc(ep.title)}</b>
          <small class="dim">${dateTxt(ep.published)}${ep.duration ? ` · ${durTxt(ep.duration)}` : ""}${ep.path ? " · 📥 téléchargé" : ""}</small></div>
        <button class="icon-btn pod-dl" data-pod-dl="${ep.id}" data-dl="${ep.path ? "1" : ""}" title="${ep.path ? "Téléchargé" : "Télécharger (hors connexion)"}">${icon(ep.path ? "check" : "download")}</button>
      </div>`).join("") || `<p class="muted">Aucun épisode dans ce flux.</p>`}
    </div>
  </div>`;

  const playEp = (ep) => {
    const id = cachePodTrack(ep);
    page.player.playList([id], 0, { key: `podcast:${pid}`, label: pod.title, kind: "le podcast" });
  };
  el.querySelector("#pod-latest")?.addEventListener("click", () => eps[0] && playEp(eps[0]));
  el.querySelector("#pod-refresh")?.addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const r = await api.post(`/api/podcasts/${pid}/refresh`);
      toast(r.added ? `${r.added} nouvel${r.added > 1 ? "aux" : ""} épisode${r.added > 1 ? "s" : ""} 🎉` : "Déjà à jour ✅");
      page.refresh();
    } catch (err) { toastError(err?.message || "Rafraîchissement impossible"); b.disabled = false; }
  });
  el.querySelectorAll(".pod-ep").forEach((rowEl) =>
    rowEl.querySelector(".pod-play").addEventListener("click", () => {
      const ep = eps.find((x) => x.id === +rowEl.dataset.eid);
      if (ep) playEp(ep);
    }));
  el.querySelectorAll("[data-pod-dl]").forEach((b) => b.addEventListener("click", async () => {
    const eid = +b.dataset.podDl;
    b.disabled = true;
    try {
      if (b.dataset.dl) { await api.del(`/api/podcasts/episodes/${eid}/download`); toast("Téléchargement retiré"); }
      else { await api.post(`/api/podcasts/episodes/${eid}/download`); toast("Épisode téléchargé 📥"); }
      page.refresh();
    } catch (err) { toastError(err?.message || "Impossible"); b.disabled = false; }
  }));
}
