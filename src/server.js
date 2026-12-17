// Backend minimal : API locale (127.0.0.1, jeton, contrôle Host) + flux SSE pour l'actualisation en direct.
import http from "node:http";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Capture } from "./capture.js";
import { detectBrowsers, launchBrowser } from "./browsers.js";
import { listPages, browserVersion, assertLoopback } from "./cdp/cdp.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "web");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" };
export const defaultDataDir = () => process.env.WEBGRAB_DATA || (process.platform === "win32" ? path.join(process.env.APPDATA || os.homedir(), "WebGrab") : path.join(os.homedir(), ".webgrab"));
const DEFAULTS = () => ({ destDir: path.join(os.homedir(), "Downloads", "WebGrab"), autoBodies: true, maxBodyMb: 50, byDomain: false });

export async function createServer({ port = 0, dataDir = defaultDataDir() } = {}) {
  await fs.mkdir(dataDir, { recursive: true });
  let settings = DEFAULTS();
  try { Object.assign(settings, JSON.parse(await fs.readFile(path.join(dataDir, "settings.json"), "utf8"))); } catch {}
  const saveSettings = async patch => {
    const d = DEFAULTS();
    for (const k of Object.keys(d)) if (k in patch && typeof patch[k] === typeof d[k]) settings[k] = patch[k];
    settings.maxBodyMb = Math.max(1, Math.min(2000, Math.floor(settings.maxBodyMb) || 50));
    await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify(settings, null, 2)); return settings;
  };
  const cap = new Capture({ dataDir, getSettings: () => settings });
  const conn = { connected: false, port: null, version: "", name: "" };
  const token = crypto.randomBytes(24).toString("hex"), clients = new Set();
  let boundPort = port, pendingUp = new Set(), pendingRm = [], timer = null, lastTarget = null;

  const status = () => ({ connection: conn, capturing: cap.capturing, target: cap.target ? { id: cap.target.id, title: cap.target.title, url: cap.target.url } : null, count: cap.resources.size });
  const broadcast = obj => { const m = `data: ${JSON.stringify(obj)}\n\n`; for (const c of clients) c.write(m); };
  const flush = () => { timer = null; const items = [...pendingUp].map(id => cap.resources.get(id)).filter(Boolean).map(e => cap.view(e)); const removed = pendingRm; pendingUp = new Set(); pendingRm = []; if (items.length || removed.length) broadcast({ type: "resources", items, removed, status: status() }); };
  const schedule = () => { if (!timer) timer = setTimeout(flush, 120); };
  cap.on("upsert", id => { pendingUp.add(id); schedule(); });
  cap.on("removed", ids => { pendingRm.push(...ids); schedule(); });
  cap.on("status", () => broadcast({ type: "status", status: status() }));
  cap.on("download", d => broadcast({ type: "download", ...d }));

  const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
  const readBody = req => new Promise((ok, ko) => { let d = ""; req.on("data", c => { d += c; if (d.length > 2e6) ko(new Error("Requête trop volumineuse")); }); req.on("end", () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { ko(e); } }); });
  const hostOk = h => !!h && [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`].includes(h.toLowerCase());

  async function setConnection(p) {
    assertLoopback("127.0.0.1"); const v = await browserVersion(p);
    Object.assign(conn, { connected: true, port: p, version: v.Browser || "", name: /Edg\//.test(v["User-Agent"] || "") ? "Edge" : /Brave/i.test(v["User-Agent"] || "") ? "Brave" : "Chrome/Chromium" });
    broadcast({ type: "status", status: status() });
  }
  const routes = {
    async state() { return { ...status(), browsers: detectBrowsers(), settings, headless: !!process.env.WEBGRAB_HEADLESS }; },
    async launch(b) {
      const list = detectBrowsers(); const br = b.path ? { path: b.path, id: "custom" } : list.find(x => x.id === b.browserId) || list[0];
      if (!br) throw new Error("Aucun navigateur Chrome, Brave ou Edge détecté. Indiquez son chemin dans « Chemin personnalisé ».");
      if (b.path && !fsSync.existsSync(b.path)) throw new Error("Le fichier du navigateur est introuvable.");
      const r = await launchBrowser({ exe: br.path, profileDir: path.join(dataDir, "browser-profile-" + br.id), url: b.url || "about:blank", headless: !!process.env.WEBGRAB_HEADLESS, extraArgs: process.env.WEBGRAB_HEADLESS ? ["--no-sandbox", "--disable-gpu"] : [] });
      await setConnection(r.port); return status();
    },
    async connect(b) { const p = Number(b.port); if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error("Port invalide."); try { await setConnection(p); } catch { throw new Error(`Aucun navigateur n'écoute sur le port ${p} (127.0.0.1). Lancez-le depuis WebGrab ou avec --remote-debugging-port=${p} et un profil dédié.`); } return status(); },
    async tabs() { if (!conn.connected) throw new Error("Connectez d'abord un navigateur."); try { return await listPages(conn.port); } catch { conn.connected = false; throw new Error("Le navigateur ne répond plus. Reconnectez-le."); } },
    async "capture/start"(b) {
      const tab = (await routes.tabs()).find(t => t.id === b.tabId); if (!tab) throw new Error("Onglet introuvable : actualisez la liste.");
      await cap.start(tab); return status();
    },
    async "capture/stop"() { await cap.stop(); return status(); },
    async reload() { await cap.reloadTab(); return {}; },
    async resources() { return { items: cap.list(), status: status() }; },
    async remove(b) { cap.remove((b.ids || []).map(Number)); return {}; },
    async clear() { cap.clear(); return {}; },
    async download(b) {
      const ids = (b.ids || []).map(Number); const destDir = b.destDir || settings.destDir; const byDomain = b.byDomain ?? settings.byDomain;
      if (!ids.length) throw new Error("Aucune ressource sélectionnée.");
      cap.download(ids, { destDir, byDomain }).then(results => broadcast({ type: "downloadDone", results, destDir })).catch(e => broadcast({ type: "downloadDone", error: e.message, results: [] }));
      return { started: true, destDir };
    },
    async settings(b, method) { return method === "POST" ? saveSettings(b) : settings; },
    async "open-dest"() {
      const cmd = process.platform === "win32" ? ["explorer", [settings.destDir]] : process.platform === "darwin" ? ["open", [settings.destDir]] : ["xdg-open", [settings.destDir]];
      try { spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" }).on("error", () => {}).unref(); } catch {} return {};
    },
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req.headers.host)) { res.writeHead(403); return res.end("Hôte refusé"); }
      const u = new URL(req.url, "http://x");
      if (u.pathname.startsWith("/api/")) {
        if ((req.headers["x-webgrab-token"] || u.searchParams.get("token")) !== token) return json(res, 401, { error: "Jeton invalide : rouvrez WebGrab depuis son lanceur." });
        const name = u.pathname.slice(5);
        if (name === "events") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
          res.write(`data: ${JSON.stringify({ type: "status", status: status() })}\n\n`); clients.add(res); req.on("close", () => clients.delete(res)); return;
        }
        if (req.method === "POST" && !/application\/json/.test(req.headers["content-type"] || "")) return json(res, 415, { error: "Content-Type JSON requis" });
        const fn = routes[name]; if (!fn) return json(res, 404, { error: "Route inconnue" });
        return json(res, 200, await fn(req.method === "POST" ? await readBody(req) : {}, req.method));
      }
      const file = u.pathname === "/" ? "index.html" : path.basename(u.pathname);
      if (!["index.html", "app.js", "styles.css"].includes(file)) { res.writeHead(404); return res.end("Introuvable"); }
      let data = await fs.readFile(path.join(WEB, file));
      if (file === "index.html") data = Buffer.from(data.toString("utf8").replace("__WEBGRAB_TOKEN__", token));
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)], "Cache-Control": "no-store" }); res.end(data);
    } catch (e) { json(res, 500, { error: e.message || String(e) }); }
  });
  await new Promise(r => server.listen(port, "127.0.0.1", r));
  boundPort = server.address().port;
  return { server, cap, token, port: boundPort, url: `http://127.0.0.1:${boundPort}/`, settings: () => settings,
    close: async () => { for (const c of clients) c.end(); await cap.dispose(); server.closeAllConnections?.(); await new Promise(r => server.close(r)); } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await createServer({ port: Number(process.env.PORT) || 5174 }).catch(e => (e.code === "EADDRINUSE" ? createServer({ port: 0 }) : Promise.reject(e)));
  console.log(`\nWebGrab est prêt : ${s.url}\n(Laissez cette fenêtre ouverte. Fermez-la pour arrêter WebGrab.)\n`);
  if (process.argv.includes("--open")) {
    const cmd = process.platform === "win32" ? ["cmd", ["/c", "start", "", s.url]] : process.platform === "darwin" ? ["open", [s.url]] : ["xdg-open", [s.url]];
    spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  }
  process.on("SIGINT", async () => { await s.close(); process.exit(0); });
}
