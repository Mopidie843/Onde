// « Loom a été mis à jour » : une carte moderne affichée une fois après chaque nouvelle version.
import { esc, icon, storage } from "./util.js";
import { openModal } from "./ui.js";

const NEWS = {
  "1.5.7": [
    ["video", "Lecteur vidéo complet + lectures plus solides", "La bibliothèque de lecture vidéo embarque maintenant la version complète (elle gérait mal la combinaison image + son). Côté podcasts : quand un épisode bute sur un petit raté réseau, la lecture se relance au lieu de déclarer le titre illisible."],
  ],
  "1.5.6": [
    ["check", "Compte YouTube : format de fichier vérifié", "Si le fichier cookies déposé n'est pas au bon format, l'appli le signale clairement et la recherche continue de marcher sans compte, au lieu de tout bloquer."],
  ],
  "1.5.5": [
    ["video", "Le son des vidéos est de retour", "YouTube sépare l'image et le son dans ses flux : la lecture n'embarquait que l'image. Les deux sont maintenant combinés automatiquement — image ET son dans chaque vidéo."],
  ],
  "1.5.4": [
    ["mic", "Podcasts en français + compte YouTube en option", "La recherche de podcasts fouille maintenant le catalogue français d'Apple. Côté vidéos, tu peux connecter ton compte Google (fichier cookies déposé sur le NAS) pour débloquer les vidéos privées et les limites d'âge — la page Vidéos t'explique comment, en 4 étapes."],
  ],
  "1.5.3": [
    ["check", "Podcasts réparés + Vidéos plus bavardes", "Les épisodes de podcasts refusaient de se lancer (une adresse mal formée) : c'est corrigé. Côté vidéos, si un flux ne démarre pas, un message clair s'affiche dans la fenêtre au lieu de rester bloqué, et la lecture se relance toute seule en cas de petit pépin réseau."],
  ],
  "1.5.2": [
    ["video", "Vidéos réparées + Podcasts en un clic", "YouTube a changé son moteur : les vidéos se lisent maintenant par flux adaptatif (hls.js livré avec l'appli), avec la barre de progression qui marche. Côté podcasts, plus besoin de lien RSS : tape un nom (ex. \u00ab Transfert \u00bb) et abonne-toi en un clic depuis le catalogue public."],
  ],
  "1.5.1": [
    ["video", "Nouveau : Vid\u00e9os YouTube et Podcasts", "Deux nouvelles pages dans le menu de gauche. \u00ab Vid\u00e9os \u00bb : cherche un clip, un live, un concert et regarde-le sur place (ou garde juste l'audio dans ta biblioth\u00e8que). \u00ab Podcasts \u00bb : colle l'adresse RSS d'un podcast pour t'abonner, \u00e9couter les \u00e9pisodes dans le lecteur habituel et les t\u00e9l\u00e9charger pour l'\u00e9coute hors connexion."],
  ],
  "1.5.0": [
    ["expand", "LOOM — le grand renommage", "L'appli s'appelle désormais LOOM, partout : serveur, base de données, préférences, sauvegardes. Tes musiques, tes likes, tes playlists et tes réglages sont conservés (migration automatique). C'est la même appli, avec son vrai nom."],
  ],
  "1.4.19": [
    ["check", "Préparation au grand renommage", "Étape technique invisible : l'installateur intégré sait désormais reconnaître la prochaine génération de l'appli (LOOM). Mets à jour vers 1.5.0 juste après."],
  ],
  "1.4.18": [
    ["play", "Mini-lecteur : les icônes reviennent", "Les triangles play/précédent/suivant, le cœur et la croix étaient invisibles dans la fenêtre (un effacement technique) : tout est rétabli et re-testé à toutes les tailles de fenêtre."],
  ],
  "1.4.17": [
    ["close", "Mini-lecteur : boutons toujours visibles", "Les commandes sont épinglées : quelle que soit la taille ou la forme de la fenêtre (même une bande de 200px), play, précédent, suivant et la barre de temps restent à l'écran. Nouveau bouton ✕ dans la fenêtre, et quand tu fermes, plus rien ne se rouvre tout seul."],
  ],
  "1.4.16": [
    ["expand", "Mini-lecteur : s'adapte à toutes les formes", "Redimensionne la fenêtre comme tu veux : pochette, textes et boutons se resserrent automatiquement, et en fenêtre aplatie tout passe en mode compact sur une ligne — les boutons ne sortent plus jamais de l'écran."],
  ],
  "1.4.15": [
    ["queue", "Mini-lecteur : tout est cliquable", "Le mini-lecteur sorti est maintenant une vraie petite fenêtre de l'appli, sans aucun bouton de Chrome dedans : play/pause, précédent, suivant, cœur (il devient vert), barre de temps déplaçable et file d'attente où tu cliques un titre pour le lancer."],
  ],
  "1.4.14": [
    ["play", "PiP : boutons cliquables au survol", "La fenêtre mini-lecteur envoie maintenant un flux audio (silencieux) : les boutons play/pause et suivant/précédent de Chrome apparaissent au survol et pilotent vraiment la lecture. Le bouton play dessiné pointe aussi dans le bon sens."],
  ],
  "1.4.13": [
    ["queue", "PiP : s'adapte à ta fenêtre", "Le mini-lecteur épouse maintenant la taille exacte de la fenêtre (même si Chrome a gardé l'ancien format) : en paysage la file d'attente est à droite, en portrait le titre passe à côté de la pochette et la file se met en bas. Redimensionne-la, tout suit."],
  ],
  "1.4.12": [
    ["queue", "PiP : la fenêtre mini-lecteur de Spotify", "Le mini-lecteur flottant adopte le format de la fenêtre Spotify : pochette en haut à gauche, titre et artiste, barre de progression pleine largeur, rangée ⏮ ▶ ⏭ avec cœur vert, et la file d'attente des titres à venir à droite."],
  ],
  "1.4.11": [
    ["expand", "PiP : rendu calqué sur Spotify", "Fenêtre PiP sur fond sombre uni, pochette carrée centrée en haut, titre et artiste dessous, et en bas la rangée ⏮ ▶ ⏭ avec la barre de progression et le cœur vert — exactement comme la fenêtre Spotify."],
  ],
  "1.4.10": [
    ["expand", "PiP redessiné : grand et propre", "Fenêtre PiP en format portrait comme Spotify : grande pochette nette aux coins arrondis sur fond flouté, gros titre, progression en bas. Et le bouton mini-lecteur ouvre directement la fenêtre (plus qu'un clic)."],
  ],
  "1.4.9": [
    ["expand", "PiP : la fenêtre qui reste", "Le mini-lecteur sorti utilise maintenant la fenêtre PiP vidéo du navigateur (comme YouTube) : toujours au-dessus, même Loom réduit — pochette, titre, progression et boutons du système."],
  ],
  "1.4.8": [
    ["expand", "Le mini-lecteur sort de l'appli", "Le bouton flèche de la carte PiP ouvre une vraie petite fenêtre du navigateur, toujours visible — même Loom réduit ou devant une autre appli (Chrome/Edge sur PC)."],
  ],
  "1.4.7": [
    ["mini", "Spotify desktop au pixel près", "Pill de recherche centrée dans la barre du haut, sections d'accueil en grilles de cartes carrées avec « Tout afficher », sidebar et barre de lecture alignées sur la référence."],
    ["expand", "Mini-lecteur flottant (PiP)", "Le nouveau bouton dans la barre de lecture ouvre une petite carte déplaçable : pochette sur fond flouté, titre, progression et commandes — sans quitter la page."],
  ],
  "1.3.9": [
    ["user", "Playlists partagées", "Partage une playlist avec d'autres profils : ils y ajoutent, retirent et réordonnent des titres, tu gardes la main sur le reste."],
    ["chart", "Écoutes propres à chaque profil", "L'accueil, les mixes et les playlists intelligentes ne tiennent plus compte de ce qu'écoutent les autres profils."],
    ["radio", "Scrobbling ListenBrainz", "Envoie tes écoutes à ListenBrainz (ou un serveur compatible) : Réglages → Scrobbling."],
    ["shuffle", "Aléatoire équilibré et filtre de liste", "Plus deux fois le même artiste d'affilée ; filtre dans les playlists et les titres likés ; pochettes en fondu ; démarrage instantané même si le Pi tarde."],
  ],
  "1.3.8": [
    ["speaker", "Raspberry éteint : plus d'écran noir", "Si le Pi est éteint, l'appli s'ouvre quand même, avec ta musique téléchargée et les dernières pages vues, et revient toute seule quand le Pi répond.", ],
    ["refresh", "Page blanche corrigée", "Sur iPhone, l'accueil pouvait rester vide au démarrage : la copie des pages sur l'appareil ne bloque plus jamais l'appli."],
  ],
  "1.3.7": [
    ["download-circle", "Pages sans réseau", "Accueil, bibliothèque, playlists et albums récents sont gardés sur l'appareil : sans Wi-Fi, tu retrouves les dernières pages vues (la musique, elle, vient de tes téléchargements).", ],
    ["play", "Lecteur plus fiable", "Un fichier absent ou une session expirée ne bloquent plus tout un format ; fondu, minuterie et barre de progression corrigés."],
    ["radio", "Radios et mixes", "« Radio de l'artiste », radios d'album et de playlist, et lecture d'un mix depuis le téléphone fonctionnent."],
    ["refresh", "Mises à jour plus sûres", "Le zip doit contenir la version annoncée et une empreinte vérifiée ; l'appli Android demande confirmation avant d'ajouter un serveur."],
  ],
  "1.3.6": [
    ["lock", "Plus sûr", "Réinitialisation de mot de passe, adresses de connexion, import par lien et profils supprimés : plusieurs failles fermées."],
    ["disc", "Bibliothèque protégée", "Un disque débranché ne vide plus ta bibliothèque, et les pochettes ou nouveautés sont retentées après une coupure de réseau."],
    ["refresh", "Playlists et notifications", "L'annulation d'un retrait remet le titre à la bonne place ; les notifications ne vont plus qu'au bon profil."],
  ],
  "1.3.5": [
    ["sparkles", "Ton année", "Ton bilan d'écoute façon « Wrapped » : un bouton sur la page Statistiques ouvre tes tops, tes records et tes habitudes en diapositives."],
    ["refresh", "Mise à jour automatique plus fiable", "Loom retrouve le bon zip même si le dépôt publie aussi Loom.exe et Loom.apk."],
  ],
  "1.3.3": [
    ["lock", "Mot de passe oublié", "Le bouton de la page de connexion prévient l'admin par notification ; il crée un lien depuis le Tableau de bord."],
  ],
  "1.3.2": [
    ["link", "Mot de passe oublié", "Dans Profils, le bouton « lien » crée un lien (24 h, usage unique) à envoyer à un pote pour qu'il choisisse un nouveau mot de passe, sans mail."],
    ["speaker", "Le son ne coupe plus", "Si la lecture avance sans son, Loom le détecte et relance tout seul."],
  ],
  "1.3.1": [
    ["speaker", "Le son ne coupe plus", "Si la lecture avance sans son (changement de page), Loom le détecte et relance tout seul."],
  ],
  "1.3.0": [
    ["upload", "Demandes de titres", "Tes potes en écoute seule demandent un titre ; sans réponse en 5 min, une mini IA décide."],
    ["disc", "Espace par profil", "Chaque profil a sa limite d'espace, et peut demander plus."],
    ["link", "Partage de playlist", "Un lien d'écoute seule, sans compte, que tu peux couper quand tu veux."],
    ["chart", "Tableau de bord", "Qui est connecté, ce qui s'écoute, l'espace, les erreurs d'import."],
    ["sparkles", "Mix selon l'heure", "Énergique le matin, calme le soir."],
    ["refresh", "Plus fluide", "Pages gardées sur l'appareil et titre suivant préchargé : la musique ne coupe plus sur un réseau faible."],
  ],
};

export function showWhatsNew(info) {
  const v = info?.version;
  if (!v) return;
  const seen = storage.get("loom.version", null);
  storage.set("loom.version", v);
  if (!seen || seen === v) return; // (premier lancement sur cet appareil : rien à annoncer)
  const items = NEWS[v] || [];
  openModal({
    title: "Mise à jour installée",
    body: `<div class="wn-hero"><div class="wn-badge">${icon("sparkles")}</div><div><b>Loom ${esc(v)}</b><span>installé automatiquement · avant : ${esc(seen)}</span></div></div>
      ${items.length ? `<div class="wn-list">${items.map(([ic, t, d]) => `<div class="wn-item"><span class="wn-ic">${icon(ic)}</span><div><b>${esc(t)}</b><p>${esc(d)}</p></div></div>`).join("")}</div>` : ""}`,
    foot: `<button class="btn white" data-close>Super</button>`,
  });
}
