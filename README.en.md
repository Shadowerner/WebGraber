# WebGrab 3 — Network Inspector (CDP)

*[Version française](README.md)*

WebGrab no longer guesses files by reading HTML: it observes the requests actually made by your browser (Chrome, Brave, Edge) through the Chrome DevTools Protocol, just like the DevTools Network tab, and downloads what you select.

## Usage

1. Double-click `Lancer-WebGrab.bat` (Node.js 20+) — or, later, `WebGrab.exe` (see "Build").
2. **Launch browser**: WebGrab opens Chrome/Brave/Edge with a dedicated profile and a debugging port restricted to `127.0.0.1`. ("Other": custom path, or connect to a port if you launched the browser yourself.)
3. Pick the tab to monitor, click **Enable capture**, then browse normally in that tab. Resources appear live. "Reload tab" recaptures what had already loaded.
4. Select (click, `Ctrl`/`Shift`, checkboxes, `Ctrl+A`) then **Download selection**. Double-click a row: details (useful headers, body status).

## How content is retrieved (and what the labels mean)

- **Body kept**: the body was read with `Network.getResponseBody` as soon as loading finished (before browser eviction), up to the configured limit (50 MB by default). Exact byte-for-byte copy.
- **URL only**: nothing is saved yet. On download, WebGrab tries in order: `getResponseBody` on demand; then, for a `GET` request, a replay in the browser session (`Network.loadNetworkResource`: cookies and tab context used by the browser itself, never read by WebGrab). Otherwise: explicit error.
- **POST**: body not kept automatically (possible form data) and never replayed (side effects).
- **WebSocket / SSE**: listed with message counters, not downloadable (they are streams).
- **Streaming**: retrieved if the browser kept it, otherwise `GET` replay.
- **Cache**: marked with the "cache" label; the body remains readable.
- Duplicates (same SHA-256) are saved only once; identical names with different contents get "(1)".

## Security

- Only the chosen tab is monitored; no other tab is ever read. No other application is intercepted.
- Never stored: cookies, `Set-Cookie`, `Authorization`, request headers, request bodies (passwords/forms). Only useful response headers are kept.
- The debugging port listens on `127.0.0.1`; WebGrab refuses any other host. The interface requires a token and checks the `Host` header.
- Dedicated browser profile (recent Chrome versions ignore the debugging port with the default profile).

## Architecture (few files)

- `src/cdp/ws.js`: zero-dependency WebSocket client
- `src/cdp/cdp.js`: CDP session
- `src/capture.js`: capture, classification, body, download
- `src/browsers.js`: detection/launch
- `src/server.js`: API + SSE
- `src/web/`: interface
- `src/electron/`: Windows window

Choice A (external browser via CDP) was kept: you keep your real browser (extensions, logins, DRM, identical behavior). B (embedded Chromium in Electron, `webContents.debugger`) would be possible, but it would mean rewriting a browser (tabs, address bar, extensions) and moves away from "my Chrome/Brave/Edge".

## Tests

```bash
CHROME_PATH=<chromium> npm test
```

(or auto-detected browser) — launches a real Chromium and a multi-domain test site. Without a browser, network tests are skipped.

## Build WebGrab.exe

```bash
npm install && npm run dist
```

Produces `dist/WebGrab.exe` (portable) and `dist/WebGrab-Setup.exe`, or via GitHub Actions (`.github/workflows/build-electron.yml`).
