// Corail nuit — apparence : 7 couleurs d'accent, mode sombre / clair / auto.
// Le choix est gardé dans le navigateur (localStorage) et appliqué avant l'affichage
// (petit script dans index.html, même logique) pour éviter le flash au chargement.
const MODE_KEY = "loom.mode";
const ACCENT_KEY = "loom.accent";
const NPSTYLE_KEY = "loom.npstyle";

export const ACCENTS = [
  ["spotify", "Spotify"], ["corail", "Corail"], ["lagon", "Lagon"], ["lavande", "Lavande"], ["ambre", "Ambre"],
  ["sakura", "Sakura"], ["ocean", "Océan"], ["sauge", "Sauge"],
];

export const ACCENT_HEX = {
  spotify: "#1db954", corail: "#ff7a6e", lagon: "#37c7d6", lavande: "#a48bff", ambre: "#ffb454",
  sakura: "#ff9ec4", ocean: "#4f8dff", sauge: "#8fcfa0",
};

const media = matchMedia("(prefers-color-scheme: light)");

export function applyTheme() {
  const root = document.documentElement;
  // « corail » était l'ancien accent par défaut : ceux qui ne l'avaient pas choisi
  // consciemment passent au vert Spotify (nouveau défaut).
  const saved = localStorage.getItem(ACCENT_KEY);
  const accent = saved && ACCENT_HEX[saved] && saved !== "corail" ? saved : "spotify";
  const mode = localStorage.getItem(MODE_KEY) || "auto";
  root.dataset.accent = ACCENT_HEX[accent] ? accent : "spotify";
  root.dataset.mode = mode === "auto" ? (media.matches ? "light" : "dark") : mode;
  root.dataset.npstyle = localStorage.getItem(NPSTYLE_KEY) === "apple" ? "apple" : "spotify";
  let meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", root.dataset.mode === "light" ? "#f4efe6" : "#161618");
}

export function mode() {
  return localStorage.getItem(MODE_KEY) || "auto";
}

export function accent() {
  const saved = localStorage.getItem(ACCENT_KEY);
  return saved && ACCENT_HEX[saved] && saved !== "corail" ? saved : "spotify";
}

export function setMode(value) {
  localStorage.setItem(MODE_KEY, value);
  applyTheme();
}

export function setAccent(value) {
  localStorage.setItem(ACCENT_KEY, value);
  applyTheme();
}

// Style du lecteur plein écran : Spotify (fond sombre, pochette en carte) ou Apple Music (pochette en fond flou)
export function npStyle() {
  return localStorage.getItem(NPSTYLE_KEY) === "apple" ? "apple" : "spotify";
}

export function setNpStyle(value) {
  localStorage.setItem(NPSTYLE_KEY, value === "apple" ? "apple" : "spotify");
  applyTheme();
}

media.addEventListener("change", () => { if (mode() === "auto") applyTheme(); });
