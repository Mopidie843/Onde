// Position de lecture : chaque appareil dit régulièrement au serveur où il en est
// (l'accueil affiche passivement le dernier titre écouté, sans jamais le lancer).
import { api } from "./api.js";
import { storage } from "./util.js";
import { deviceName } from "./sync.js";

const deviceId = (() => {
  let id = storage.get("loom.deviceId");
  if (!id) { id = Math.random().toString(36).slice(2, 12); storage.set("loom.deviceId", id); }
  return id;
})();
let player = null;
let lastSent = 0;
let lastKey = "";

function payload() {
  const i = player.index;
  const from = Math.max(0, i - 50);
  return {
    trackId: player.currentId, position: Math.round(player.position), queue: player.queue.slice(from, from + 300),
    index: i - from, device: deviceName, deviceId, source: player.source, playing: !player.paused,
  };
}

function send(force = false) {
  if (!player || player.mode !== "local" || !player.hasTrack) return;
  const now = Date.now();
  const key = `${player.currentId}:${player.paused}`;
  if (!force && key === lastKey && now - lastSent < 20000) return;
  lastSent = now;
  lastKey = key;
  storage.set("loom.resumeAt", now / 1000);
  api.post("/api/resume", payload()).catch(() => {});
}

export function bindResume(p) {
  player = p;
  player.addEventListener("track", () => send(true));
  player.addEventListener("state", () => send());
  player.addEventListener("time", () => { if (!player.paused) send(); });
  addEventListener("pagehide", () => {
    if (!player.hasTrack || player.mode !== "local") return;
    try { navigator.sendBeacon?.("/api/resume", new Blob([JSON.stringify(payload())], { type: "application/json" })); } catch { /* ignore */ }
  });
}
