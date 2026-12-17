# WebGrab 3 — Inspecteur réseau (CDP)

*[English version](README.en.md)*

WebGrab ne devine plus les fichiers en lisant du HTML : il observe les requêtes réellement faites par votre navigateur (Chrome, Brave, Edge) grâce au Chrome DevTools Protocol, comme l'onglet Network des DevTools, puis télécharge ce que vous sélectionnez.

## Utilisation

1. Double-clic sur `Lancer-WebGrab.bat` (Node.js 20+) — ou, plus tard, `WebGrab.exe` (voir « Compiler »).
2. **Lancer le navigateur** : WebGrab ouvre Chrome/Brave/Edge avec un profil dédié et un port de débogage limité à `127.0.0.1`. (« Autre » : chemin personnalisé, ou connexion à un port si vous avez lancé le navigateur vous-même.)
3. Choisissez l'onglet à surveiller, cliquez sur **Activer la capture**, puis naviguez normalement dans cet onglet. Les ressources apparaissent en direct. « Recharger l'onglet » recapture ce qui s'était déjà chargé.
4. Sélectionnez (clic, `Ctrl`/`Maj`, cases, `Ctrl+A`) puis **Télécharger la sélection**. Double-clic sur une ligne : détails (en-têtes utiles, état du corps).

## Comment le contenu est obtenu (et ce que signifient les étiquettes)

- **Contenu conservé** : le corps a été lu avec `Network.getResponseBody` dès la fin du chargement (avant éviction par le navigateur), jusqu'à la limite réglée (50 Mo par défaut). Copie fidèle, octet pour octet.
- **URL seule** : rien n'est encore enregistré. Au téléchargement, WebGrab essaie dans l'ordre : `getResponseBody` à la demande ; puis, pour une requête `GET`, un rejeu dans la session du navigateur (`Network.loadNetworkResource` : cookies et contexte de l'onglet utilisés par le navigateur lui-même, sans jamais être lus par WebGrab). Sinon : erreur explicite.
- **POST** : corps non conservé automatiquement (données de formulaire possibles) et jamais rejoué (effets de bord).
- **WebSocket / SSE** : listés avec compteurs de messages, non téléchargeables (ce sont des flux).
- **Streaming** : récupéré si le navigateur a pu le conserver, sinon rejeu `GET`.
- **Cache** : indiqué par l'étiquette « cache » ; le corps reste lisible.
- Les doublons (même SHA-256) ne sont enregistrés qu'une fois ; les noms identiques de contenus différents reçoivent « (1) ».

## Sécurité

- Seul l'onglet choisi est surveillé ; un autre onglet n'est jamais lu. Aucune autre application n'est interceptée.
- Jamais stockés : cookies, `Set-Cookie`, `Authorization`, en-têtes de requête, corps de requête (mots de passe/formulaires). Seuls des en-têtes de réponse utiles sont gardés.
- Le port de débogage écoute sur `127.0.0.1` ; WebGrab refuse tout autre hôte. L'interface exige un jeton et vérifie l'en-tête `Host`.
- Profil de navigateur dédié (les récents Chrome ignorent le port de débogage avec le profil par défaut).

## Architecture (peu de fichiers)

- `src/cdp/ws.js` : client WebSocket sans dépendance
- `src/cdp/cdp.js` : session CDP
- `src/capture.js` : capture, classification, corps, téléchargement
- `src/browsers.js` : détection/lancement
- `src/server.js` : API + SSE
- `src/web/` : interface
- `src/electron/` : fenêtre Windows

Choix A (navigateur externe via CDP) retenu : vous gardez votre vrai navigateur (extensions, connexions, DRM, comportement identique). B (Chromium intégré dans Electron, `webContents.debugger`) serait possible mais imposerait de réécrire un navigateur (onglets, barre d'adresse, extensions) et s'éloigne de « mon Chrome/Brave/Edge ».

## Tests

```bash
CHROME_PATH=<chromium> npm test
```

(ou navigateur détecté automatiquement) — lance un vrai Chromium et un site de test multi-domaines. Sans navigateur, les tests réseau sont ignorés.

## Compiler WebGrab.exe

```bash
npm install && npm run dist
```

Génère `dist/WebGrab.exe` (portable) et `dist/WebGrab-Setup.exe`, ou via GitHub Actions (`.github/workflows/build-electron.yml`).
