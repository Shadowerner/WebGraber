// Capture du trafic réel d'UN onglet via le Chrome DevTools Protocol (domaine Network), conservation des corps et téléchargement.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { CdpSession } from "./cdp/cdp.js";

export const CATEGORIES = ["Images", "Vidéos", "Audio", "PDF", "Archives", "Documents", "JavaScript", "CSS", "Polices", "JSON", "XML", "HTML", "WebSocket", "Autres"];
const EXT_CAT = { png: "Images", jpg: "Images", jpeg: "Images", gif: "Images", webp: "Images", svg: "Images", avif: "Images", ico: "Images", bmp: "Images",
  mp4: "Vidéos", webm: "Vidéos", mkv: "Vidéos", mov: "Vidéos", avi: "Vidéos", m3u8: "Vidéos", ts: "Vidéos", mp3: "Audio", wav: "Audio", ogg: "Audio", flac: "Audio", aac: "Audio", m4a: "Audio",
  pdf: "PDF", zip: "Archives", rar: "Archives", "7z": "Archives", gz: "Archives", tar: "Archives", bz2: "Archives", xz: "Archives",
  doc: "Documents", docx: "Documents", xls: "Documents", xlsx: "Documents", ppt: "Documents", pptx: "Documents", odt: "Documents", ods: "Documents", rtf: "Documents", txt: "Documents", csv: "Documents", md: "Documents",
  js: "JavaScript", mjs: "JavaScript", css: "CSS", woff: "Polices", woff2: "Polices", ttf: "Polices", otf: "Polices", eot: "Polices", json: "JSON", xml: "XML", html: "HTML", htm: "HTML" };
const CDP_CAT = { Font: "Polices", Stylesheet: "CSS", Script: "JavaScript", Image: "Images", Media: "Vidéos", Document: "HTML", WebSocket: "WebSocket" };

export function classify({ mime = "", url = "", cdpType = "" }) {
  const m = mime.toLowerCase().split(";")[0].trim();
  if (m.startsWith("image/")) return "Images";
  if (m.startsWith("video/") || m === "application/vnd.apple.mpegurl" || m === "application/x-mpegurl" || m === "application/dash+xml") return "Vidéos";
  if (m.startsWith("audio/")) return "Audio";
  if (m === "application/pdf") return "PDF";
  if (/^application\/(zip|x-zip-compressed|x-rar-compressed|vnd\.rar|x-7z-compressed|gzip|x-gzip|x-tar|x-bzip2|x-xz)$/.test(m)) return "Archives";
  if (m.startsWith("font/") || /^application\/(font-|x-font|vnd\.ms-fontobject)/.test(m)) return "Polices";
  if (/javascript|ecmascript/.test(m)) return "JavaScript";
  if (m === "text/css") return "CSS";
  if (m === "application/json" || m.endsWith("+json")) return "JSON";
  if (m === "text/html" || m === "application/xhtml+xml") return "HTML";
  if (m === "text/xml" || m === "application/xml" || (m.endsWith("+xml") && !m.includes("svg"))) return "XML";
  if (/msword|officedocument|vnd\.ms-|opendocument|^application\/rtf|^text\/(plain|csv|markdown)/.test(m)) return "Documents";
  let ext = ""; try { ext = new URL(url).pathname.split(".").pop().toLowerCase(); } catch {}
  if (EXT_CAT[ext] && (!m || m === "application/octet-stream" || m === "binary/octet-stream" || m.startsWith("text/plain"))) return EXT_CAT[ext];
  if (CDP_CAT[cdpType]) return CDP_CAT[cdpType];
  return EXT_CAT[ext] || "Autres";
}

const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif", "application/pdf": "pdf", "application/zip": "zip",
  "application/json": "json", "application/xml": "xml", "text/xml": "xml", "text/css": "css", "text/javascript": "js", "application/javascript": "js", "text/html": "html", "video/mp4": "mp4", "video/webm": "webm",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "ttf", "text/plain": "txt", "text/csv": "csv", "application/octet-stream": "bin" };
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
export const sanitizeName = n => { n = n.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").trim(); if (!n || n === "." || n === "..") n = "_"; if (RESERVED.test(n)) n = "_" + n; return n.slice(0, 150); };
export function fileNameFor(e) {
  const cd = e.headers?.["content-disposition"] || "";
  let name = (/filename\*=(?:UTF-8|utf-8)''([^;]+)/.exec(cd) || [])[1];
  if (name) { try { name = decodeURIComponent(name); } catch {} } else name = (/filename="?([^";]+)"?/i.exec(cd) || [])[1];
  if (!name) { try { const u = new URL(e.url); name = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || ""); } catch { name = ""; } }
  if (!name) name = "index";
  name = sanitizeName(name);
  if (!/\.[A-Za-z0-9]{1,6}$/.test(name)) { const ext = MIME_EXT[(e.mime || "").split(";")[0]]; if (ext) name += "." + ext; }
  return name;
}

const KEEP_HEADERS = ["content-type", "content-length", "content-encoding", "content-disposition", "content-range", "accept-ranges", "last-modified", "etag", "cache-control", "date", "age", "server", "content-md5", "digest"];
const pickHeaders = h => { const out = {}; for (const [k, v] of Object.entries(h || {})) if (KEEP_HEADERS.includes(k.toLowerCase())) out[k.toLowerCase()] = String(v); return out; };   // jamais Set-Cookie / Authorization
const domainOf = u => { try { return new URL(u).hostname; } catch { return ""; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256File = f => new Promise((res, rej) => { const h = crypto.createHash("sha256"); fs.createReadStream(f).on("data", d => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej); });

export class Capture extends EventEmitter {
  constructor({ dataDir, getSettings }) {
    super(); this.dataDir = dataDir; this.getSettings = getSettings;
    this.resources = new Map(); this.byRequest = new Map(); this.nextId = 1; this.session = null; this.target = null; this.capturing = false;
    this.bodyQueue = []; this.bodyActive = 0; this.hashes = new Map(); this.mainFrameId = null;
    this.bodyDir = path.join(dataDir, "captures", String(process.pid) + "-" + Date.now()); fs.mkdirSync(this.bodyDir, { recursive: true });
  }
  settings() { return { autoBodies: true, maxBodyMb: 50, ...this.getSettings() }; }

  // ---------- session ----------
  async openSession() {
    const s = await CdpSession.open(this.target.wsUrl);
    return s;
  }
  async start(target) {
    if (this.capturing) await this.stop();
    this.target = target; const s = await this.openSession(); this.session = s;
    s.on("event", (m, p) => this.#onEvent(m, p));
    s.on("close", () => { if (this.session === s) { this.session = null; this.capturing = false; this.emit("status"); } });
    await s.send("Network.enable", { maxTotalBufferSize: 500 * 1024 * 1024, maxResourceBufferSize: 100 * 1024 * 1024 });
    await s.send("Page.enable").catch(() => {});
    this.mainFrameId = (await s.send("Page.getFrameTree").catch(() => null))?.frameTree?.frame?.id ?? null;
    this.capturing = true; this.emit("status");
  }
  async stop() {
    const s = this.session; this.session = null; this.capturing = false;
    if (s) { await s.send("Network.disable").catch(() => {}); s.close(); }
    this.emit("status");
  }
  async reloadTab() { if (!this.session) throw new Error("Aucun onglet n'est capturé."); await this.session.send("Page.reload", { ignoreCache: false }); }

  // ---------- événements réseau ----------
  #upsert(e) { this.emit("upsert", e.id); }
  #create(requestId, p) {
    const e = { id: this.nextId++, requestId, frameId: p.frameId ?? null, url: p.request.url, name: "", method: p.request.method, cdpType: p.type || "Other", category: "Autres",
      status: null, statusText: "", mime: "", contentLength: null, transferred: null, received: 0, domain: domainOf(p.request.url),
      startedAt: Math.round((p.wallTime || Date.now() / 1000) * 1000), durationMs: null, ts0: p.timestamp, state: "pending", error: "", fromCache: false, fromServiceWorker: false, protocol: "",
      headers: {}, bodyState: "none", bodyNote: "", bodySize: null, bodyFile: null, sha256: null, saved: null, ws: null };
    e.name = fileNameFor(e); e.category = classify({ url: e.url, cdpType: e.cdpType });
    this.resources.set(e.id, e); this.byRequest.set(requestId, e); return e;
  }
  #onEvent(method, p) {
    if (!this.capturing && method !== "Network.loadingFinished") return;
    switch (method) {
      case "Network.requestWillBeSent": {
        const prev = this.byRequest.get(p.requestId);
        if (p.redirectResponse && prev) { this.#fillResponse(prev, p.redirectResponse); prev.state = "redirect"; prev.durationMs = Math.round((p.timestamp - prev.ts0) * 1000); prev.bodyState = "no-body"; prev.bodyNote = "Redirection (pas de corps)"; this.#upsert(prev); }
        if (p.request.url.startsWith("data:")) break;
        this.#upsert(this.#create(p.requestId, p)); break;
      }
      case "Network.requestServedFromCache": { const e = this.byRequest.get(p.requestId); if (e) { e.fromCache = true; this.#upsert(e); } break; }
      case "Network.responseReceived": { const e = this.byRequest.get(p.requestId); if (!e) break; e.cdpType = p.type || e.cdpType; this.#fillResponse(e, p.response); e.state = "receiving"; this.#upsert(e); break; }
      case "Network.dataReceived": { const e = this.byRequest.get(p.requestId); if (!e) break; e.received += p.dataLength; e.transferred = (e.transferred || 0) + p.encodedDataLength; this.#upsert(e); break; }
      case "Network.loadingFinished": {
        const e = this.byRequest.get(p.requestId); if (!e) break;
        e.state = "finished"; e.transferred = p.encodedDataLength ?? e.transferred; e.durationMs = Math.round((p.timestamp - e.ts0) * 1000); this.#upsert(e); this.#queueBody(e); break;
      }
      case "Network.loadingFailed": {
        const e = this.byRequest.get(p.requestId); if (!e) break;
        e.state = "failed"; e.error = p.blockedReason ? `Bloquée (${p.blockedReason})` : p.canceled ? "Annulée" : p.errorText || "Échec"; e.bodyState = "no-body"; e.bodyNote = "Requête échouée"; this.#upsert(e); break;
      }
      case "Network.eventSourceMessageReceived": { const e = this.byRequest.get(p.requestId); if (e) { e.bodyState = "unavailable"; e.bodyNote = "Flux d'événements (SSE) : corps non conservé"; this.#upsert(e); } break; }
      case "Network.webSocketCreated": {
        const e = this.#create(p.requestId, { request: { url: p.url, method: "GET" }, type: "WebSocket", timestamp: 0, wallTime: Date.now() / 1000 });
        Object.assign(e, { state: "websocket", category: "WebSocket", ws: { sent: 0, received: 0, closed: false }, bodyState: "unavailable", bodyNote: "WebSocket : flux de messages, pas un fichier téléchargeable", status: 101 }); this.#upsert(e); break;
      }
      case "Network.webSocketFrameReceived": { const e = this.byRequest.get(p.requestId); if (e?.ws) { e.ws.received++; e.received += (p.response?.payloadData?.length || 0); this.#upsert(e); } break; }
      case "Network.webSocketFrameSent": { const e = this.byRequest.get(p.requestId); if (e?.ws) { e.ws.sent++; this.#upsert(e); } break; }
      case "Network.webSocketClosed": { const e = this.byRequest.get(p.requestId); if (e?.ws) { e.ws.closed = true; this.#upsert(e); } break; }
    }
  }
  #fillResponse(e, r) {
    e.status = r.status; e.statusText = r.statusText || ""; e.mime = (r.mimeType || "").toLowerCase(); e.headers = pickHeaders(r.headers);
    const cl = e.headers["content-length"]; e.contentLength = cl != null && /^\d+$/.test(cl) ? Number(cl) : null;
    e.fromCache = e.fromCache || !!(r.fromDiskCache || r.fromPrefetchCache); e.fromServiceWorker = !!r.fromServiceWorker; e.protocol = r.protocol || "";
    e.name = fileNameFor(e); e.category = classify({ mime: e.mime, url: e.url, cdpType: e.cdpType });
  }

  // ---------- conservation des corps (avant que le navigateur ne les évince) ----------
  #queueBody(e) {
    const st = this.settings();
    if (e.state !== "finished") return;
    if (e.method !== "GET") { e.bodyState = "not-captured-post"; e.bodyNote = `Corps non conservé automatiquement (requête ${e.method} : peut contenir des données personnelles). Récupération possible à la demande tant que le navigateur le conserve.`; this.#upsert(e); return; }
    if ([204, 304].includes(e.status) || e.status >= 300 && e.status < 400) { e.bodyState = "no-body"; e.bodyNote = e.status === 304 ? "304 : validé par le cache, pas de corps" : "Pas de corps"; this.#upsert(e); return; }
    if (!st.autoBodies) { e.bodyState = "none"; e.bodyNote = "Conservation automatique désactivée"; this.#upsert(e); return; }
    if (e.received > st.maxBodyMb * 1048576 || (e.contentLength || 0) > st.maxBodyMb * 1048576) { e.bodyState = "too-large"; e.bodyNote = `Plus de ${st.maxBodyMb} Mo : non conservé en mémoire ; sera récupéré via la session du navigateur`; this.#upsert(e); return; }
    e.bodyState = "pending"; this.bodyQueue.push(e); this.#pump();
  }
  #pump() {
    while (this.bodyActive < 3 && this.bodyQueue.length) {
      const e = this.bodyQueue.shift(); this.bodyActive++;
      this.#fetchBody(e).catch(() => {}).finally(() => { this.bodyActive--; this.#pump(); });
    }
  }
  async #fetchBody(e) {
    try {
      if (!this.session) throw new Error("session fermée");
      const r = await this.session.send("Network.getResponseBody", { requestId: e.requestId });
      const buf = r.base64Encoded ? Buffer.from(r.body, "base64") : Buffer.from(r.body, "utf8");
      const file = path.join(this.bodyDir, `${e.id}.bin`); await fsp.writeFile(file, buf);
      Object.assign(e, { bodyState: "captured", bodyFile: file, bodySize: buf.length, bodyNote: "Corps conservé", sha256: crypto.createHash("sha256").update(buf).digest("hex") });
    } catch (err) {
      e.bodyState = "unavailable";
      e.bodyNote = /No (data|resource)|not found|identifier/i.test(err.message) ? "Le navigateur n'a plus (ou n'a pas) conservé ce corps (réponse en flux ou évincée)" : `Corps indisponible : ${err.message}`;
    }
    this.#upsert(e);
  }

  // ---------- liste ----------
  view(e) { const { requestId, frameId, ts0, bodyFile, ...pub } = e; return pub; }
  list() { return [...this.resources.values()].map(e => this.view(e)); }
  remove(ids) {
    for (const id of ids) { const e = this.resources.get(id); if (!e) continue; if (e.bodyFile) fsp.rm(e.bodyFile, { force: true }).catch(() => {}); this.resources.delete(id); if (this.byRequest.get(e.requestId) === e) this.byRequest.delete(e.requestId); }
    this.emit("removed", ids);
  }
  clear() { this.remove([...this.resources.keys()]); this.hashes.clear(); }
  async dispose() { await this.stop(); await fsp.rm(this.bodyDir, { recursive: true, force: true }).catch(() => {}); }

  // ---------- obtention du contenu ----------
  // 1) corps conservé  2) getResponseBody à la demande  3) requête rejouée DANS la session du navigateur (cookies inclus, sans jamais les lire).
  async #materialize(e, tmpFile, progress) {
    if (e.bodyState === "captured" && e.bodyFile && fs.existsSync(e.bodyFile)) { await fsp.copyFile(e.bodyFile, tmpFile); return { source: "capture", size: e.bodySize }; }
    let s = this.session, own = false;
    if (!s) { if (!this.target) throw new Error("Onglet inconnu : relancez la capture pour récupérer ce fichier."); try { s = await this.openSession(); own = true; } catch { throw new Error("L'onglet capturé n'est plus accessible, et le corps n'avait pas été conservé."); } }
    try {
      try {
        const r = await s.send("Network.getResponseBody", { requestId: e.requestId });
        const buf = r.base64Encoded ? Buffer.from(r.body, "base64") : Buffer.from(r.body, "utf8");
        await fsp.writeFile(tmpFile, buf); return { source: "cdp-body", size: buf.length };
      } catch {}
      if (e.method !== "GET") throw new Error(`Corps indisponible et requête ${e.method} non rejouable (cela pourrait modifier des données côté serveur).`);
      if (e.category === "WebSocket") throw new Error("WebSocket : flux de messages, pas un fichier.");
      let frameId = e.frameId;
      const tree = await s.send("Page.getFrameTree").catch(() => null); const main = tree?.frameTree?.frame?.id;
      const ids = new Set(); const walk = t => { if (!t) return; ids.add(t.frame.id); (t.childFrames || []).forEach(walk); }; walk(tree?.frameTree);
      if (!ids.has(frameId)) frameId = main;
      if (!frameId) throw new Error("Aucune page disponible pour rejouer la requête dans la session du navigateur.");
      const r = await s.send("Network.loadNetworkResource", { frameId, url: e.url, options: { disableCache: false, includeCredentials: true } });
      const res = r.resource;
      if (!res.success) throw new Error(`Le navigateur n'a pas pu recharger la ressource (${res.netErrorName || "erreur"}${res.httpStatusCode ? ", HTTP " + res.httpStatusCode : ""}).`);
      if (res.httpStatusCode && res.httpStatusCode >= 400) { if (res.stream) await s.send("IO.close", { handle: res.stream }).catch(() => {}); throw new Error(`Le serveur répond maintenant HTTP ${res.httpStatusCode} : la ressource n'est plus accessible.`); }
      const fh = await fsp.open(tmpFile, "w"); let size = 0;
      try { for (;;) { const c = await s.send("IO.read", { handle: res.stream, size: 1 << 20 }); const b = c.base64Encoded ? Buffer.from(c.data, "base64") : Buffer.from(c.data, "utf8"); await fh.write(b); size += b.length; progress?.(size); if (c.eof) break; } }
      finally { await fh.close(); await s.send("IO.close", { handle: res.stream }).catch(() => {}); }
      return { source: "session", size };
    } finally { if (own) s.close(); }
  }

  async download(ids, { destDir, byDomain = false } = {}) {
    if (!destDir) throw new Error("Choisissez un dossier de destination.");
    await fsp.mkdir(destDir, { recursive: true });
    const results = [];
    for (const id of ids) {
      const e = this.resources.get(id); const out = { id, state: "error", path: null, error: "", source: null };
      results.push(out);
      if (!e) { out.error = "Entrée supprimée."; continue; }
      const tmp = path.join(this.bodyDir, `dl-${e.id}-${Date.now()}.tmp`);
      try {
        if (e.category === "WebSocket") throw new Error("WebSocket : flux de messages, pas un fichier téléchargeable.");
        if (e.state === "redirect") { out.state = "skipped"; out.error = "Redirection : sélectionnez la ressource finale."; this.emit("download", { id, state: "skipped", error: out.error }); continue; }
        if (e.state === "failed") throw new Error(`Requête échouée (${e.error}) : rien à récupérer.`);
        if (e.state !== "finished" && e.state !== "redirect") throw new Error("Chargement non terminé.");
        e.saved = { state: "downloading" }; this.emit("download", { id, state: "downloading", bytes: 0, total: e.contentLength }); this.#upsert(e);
        const m = await this.#materialize(e, tmp, bytes => this.emit("download", { id, state: "downloading", bytes, total: e.contentLength }));
        const hash = await sha256File(tmp); out.source = m.source;
        const dir = byDomain ? path.join(destDir, sanitizeName(e.domain || "domaine")) : destDir; await fsp.mkdir(dir, { recursive: true });
        const known = this.hashes.get(hash);
        if (known && fs.existsSync(known)) { out.state = "duplicate"; out.path = known; await fsp.rm(tmp, { force: true }); }
        else {
          const base = fileNameFor(e), ext = path.extname(base), stem = base.slice(0, base.length - ext.length); let target = path.join(dir, base), n = 1;
          while (fs.existsSync(target)) { if (await sha256File(target) === hash) { out.state = "exists"; break; } target = path.join(dir, `${stem} (${n++})${ext}`); }
          if (out.state === "exists") await fsp.rm(tmp, { force: true }); else { await fsp.rename(tmp, target).catch(async () => { await fsp.copyFile(tmp, target); await fsp.rm(tmp, { force: true }); }); out.state = "saved"; }
          out.path = target; this.hashes.set(hash, target);
        }
        out.size = m.size; e.sha256 = hash; e.saved = { state: out.state, path: out.path, size: m.size, source: m.source };
      } catch (err) { out.error = err.message; e.saved = { state: "error", error: err.message }; await fsp.rm(tmp, { force: true }).catch(() => {}); }
      this.emit("download", { id, state: out.state, path: out.path, error: out.error, source: out.source }); this.#upsert(e);
    }
    return results;
  }
}
