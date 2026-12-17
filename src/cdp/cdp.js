// Connexion CDP vers UN onglet (jamais vers d'autres cibles) + découverte via l'API HTTP de débogage (loopback uniquement).
import http from "node:http";
import { EventEmitter } from "node:events";
import { WebSocketClient } from "./ws.js";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export function assertLoopback(host) { if (!LOOPBACK.has(host)) throw new Error("Pour votre sécurité, WebGrab ne se connecte qu'à un navigateur local (127.0.0.1)."); }

export function httpJson(port, pathname, { method = "GET", host = "127.0.0.1" } = {}) {
  assertLoopback(host);
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: pathname, method, timeout: 4000 }, res => {
      let d = ""; res.on("data", c => (d += c));
      res.on("end", () => { try { resolve(JSON.parse(d)); } catch { reject(new Error(`Réponse inattendue du navigateur (${res.statusCode})`)); } });
    });
    req.on("timeout", () => req.destroy(new Error("Le navigateur ne répond pas sur ce port.")));
    req.on("error", reject); req.end();
  });
}
export const browserVersion = (port, host) => httpJson(port, "/json/version", { host });
// Onglets « page » uniquement (pas de service workers, extensions, devtools…).
export async function listPages(port, host) {
  const all = await httpJson(port, "/json/list", { host });
  return all.filter(t => t.type === "page" && !t.url.startsWith("devtools://")).map(t => ({ id: t.id, title: t.title, url: t.url, wsUrl: t.webSocketDebuggerUrl }));
}

export class CdpSession extends EventEmitter {
  static async open(wsUrl) {
    const u = new URL(wsUrl); assertLoopback(u.hostname);
    const s = new CdpSession(await WebSocketClient.connect(wsUrl)); return s;
  }
  constructor(ws) {
    super(); this.ws = ws; this.nextId = 1; this.pending = new Map(); this.closed = false;
    ws.on("message", m => {
      let msg; try { msg = JSON.parse(m); } catch { return; }
      if (msg.id != null) { const p = this.pending.get(msg.id); if (!p) return; this.pending.delete(msg.id); msg.error ? p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code })) : p.resolve(msg.result); }
      else if (msg.method) this.emit("event", msg.method, msg.params);
    });
    ws.on("close", () => { this.closed = true; for (const p of this.pending.values()) p.reject(new Error("Connexion au navigateur perdue")); this.pending.clear(); this.emit("close"); });
  }
  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("Connexion au navigateur fermée"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  close() { this.ws.close(); }
}
