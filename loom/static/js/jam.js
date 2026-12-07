// Mode soirée côté hôte : QR code à montrer, et les titres ajoutés par les invités arrivent dans la file.
import { api, ensureTracks, trackCache } from "./api.js";
import { $, esc, enc, icon, storage } from "./util.js";
import { openModal, toast, toastError } from "./ui.js";

let player = null;
let last = 0;
let lastCmd = 0;
let timer = 0;
let active = false;
let queued = []; // {n, id} : titres de la file partagée, dans l'ordre du serveur
const listeners = new Set();
export const jamActive = () => active;
export const onJam = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const changed = () => listeners.forEach((fn) => fn(active));

// (seul l'appareil qui a lancé la soirée reçoit les titres des invités, pas tes autres appareils)
const HOST_KEY = "loom.jamHost";
const LAST_KEY = "loom.jamLast"; // { token, n } : dernier titre d'invité déjà ajouté (sinon un rechargement les rajoute tous)
let lastToken = null;

async function poll() {
  clearTimeout(timer);
  const mine = storage.get(HOST_KEY, null);
  if (!mine) { if (active) { active = false; changed(); } return; }
  try {
    const r = await api.get(`/api/jam?after=${last}&now=${player.currentId || 0}&playing=${player.paused ? 0 : 1}&after_cmd=${lastCmd}`);
    if (!r.active || r.token !== mine) { storage.set(HOST_KEY, null); if (active) { active = false; changed(); } return; }
    if (lastToken !== mine) { // nouvelle soirée, ou page rechargée : on reprend là où on s'était arrêté
      const saved = storage.get(LAST_KEY, null);
      last = saved && saved.token === mine ? saved.n : 0;
      queued = (r.queue || []).map((i) => ({ n: i.n, id: i.trackId }));
      lastToken = mine;
      if (last) return poll();
    }
    if (!active) { active = true; changed(); }
    if (r.items.length) {
      const ids = r.items.map((i) => i.trackId);
      await ensureTracks(ids).catch(() => {});
      player.addToQueue(ids);
      queued.push(...r.items.map((i) => ({ n: i.n, id: i.trackId })));
      last = Math.max(last, ...r.items.map((i) => i.n));
      storage.set(LAST_KEY, { token: mine, n: last });
      const t = trackCache.get(ids[ids.length - 1]);
      toast(r.items.length === 1 ? `${r.items[0].by} a ajouté « ${t?.title || "un titre"} »` : `${r.items.length} titres ajoutés par les invités`);
    }
    if (resyncQueue(r.queue || [])) toast("La file de la soirée a été modifiée");
    for (const c of r.cmds || []) { // mode jam : un ami contrôle la lecture
      lastCmd = Math.max(lastCmd, c.n);
      if (c.cmd === "play") player.play();
      else if (c.cmd === "pause") player.pause();
      else if (c.cmd === "toggle") player.toggle();
      else if (c.cmd === "next") player.next();
      else if (c.cmd === "prev") player.prev();
      if (c.by) toast(`${c.by} : ${c.cmd === "toggle" ? "lecture/pause" : c.cmd === "prev" ? "titre précédent" : c.cmd}`);
    }
  } catch { /* réseau : on réessaie */ }

function resyncQueue(server) {
  // La file partagée (retraits et déplacements faits par les amis) devient la vérité :
  // la partie « à venir » du lecteur de l'hôte est réalignée dessus.
  const known = new Set(queued.map((q) => q.n));
  for (const i of server) if (!known.has(i.n)) queued.push({ n: i.n, id: i.trackId });
  const alive = new Set(server.map((i) => i.n));
  const stillThere = queued.filter((q) => alive.has(q.n));
  const changed = stillThere.length !== queued.length || stillThere.some((q, k) => q.n !== queued[k].n);
  queued = stillThere;
  if (!changed) return false;
  const current = player.queue.slice(0, player.index + 1);
  player.queue = current.concat(queued.map((q) => q.id));
  player.manualEnd = player.queue.length - 1;
  player._queueChanged?.();
  return true;
}
  timer = setTimeout(poll, active ? 4000 : 60000);
}

export function bindJam(p) {
  player = p;
  poll();
}

export async function openJam() {
  let r;
  try { r = await api.post("/api/jam"); } catch (err) { toastError(err); return; }
  storage.set(HOST_KEY, r.token);
  last = 0; lastCmd = 0; lastRemoved = 0; lastToken = r.token; storage.set(LAST_KEY, { token: r.token, n: 0 });
  active = true; changed(); poll();
  let base = location.origin;
  try { const rem = await api.get("/api/remote/url"); if (rem.mode === "public" && rem.url) base = rem.url.replace(/\/$/, ""); } catch { /* ignore */ }
  if (/^(localhost|127\.)/.test(location.hostname)) {
    try { const i = await api.get("/api/info"); if (i.urls?.[0]) base = i.urls[0].replace(/\/$/, ""); } catch { /* ignore */ }
  }
  const url = `${base}${r.path}`;
  openModal({
    title: "Mode soirée",
    body: `<div style="display:grid;gap:14px;justify-items:center;text-align:center">
      <img src="/api/qr.svg?text=${enc(url)}" alt="QR code" width="220" height="220" style="background:#fff;border-radius:14px;padding:10px">
      <p class="muted" style="margin:0">Tes potes scannent ce code (même Wi-Fi) : ils cherchent dans ta bibliothèque et ajoutent des titres à la file, <b>sans compte ni appli</b>. Ils ne peuvent rien supprimer.</p>
      <input class="field" readonly value="${esc(url)}" style="width:100%" onclick="this.select()"></div>`,
    foot: `<button class="btn danger" data-jam-stop>${icon("close")} Arrêter la soirée</button><button class="btn white" data-close>OK</button>`,
    onMount: (m, close) => {
      $("[data-jam-stop]", m).addEventListener("click", async () => {
        await api.del("/api/jam").catch(() => {});
        storage.set(HOST_KEY, null);
        active = false; changed(); close(); toast("Soirée terminée : le lien ne marche plus");
      });
    },
  });
}
