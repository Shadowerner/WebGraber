import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fsp from "node:fs/promises";
import { createServer } from "../src/server.js";
import { detectBrowsers, launchBrowser } from "../src/browsers.js";

const get = (port, p, headers = {}, method = "GET", body) => new Promise((res, rej) => {
  const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, x => { let d = ""; x.on("data", c => (d += c)); x.on("end", () => res({ status: x.statusCode, body: d })); }); r.on("error", rej); if (body) r.write(body); r.end();
});
test("API locale : jeton obligatoire, contrôle Host (anti DNS-rebinding), JSON obligatoire en POST", async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "wgs-")); const s = await createServer({ port: 0, dataDir: dir }); t.after(async () => { await s.close(); await fsp.rm(dir, { recursive: true, force: true }); });
  assert.equal((await get(s.port, "/api/state")).status, 401);
  assert.equal((await get(s.port, "/api/state", { "x-webgrab-token": s.token, Host: "evil.example.com" })).status, 403);
  const ok = await get(s.port, "/api/state", { "x-webgrab-token": s.token }); assert.equal(ok.status, 200); const st = JSON.parse(ok.body); assert.equal(st.capturing, false); assert.equal(st.connection.connected, false);
  assert.equal((await get(s.port, "/api/clear", { "x-webgrab-token": s.token, "content-type": "text/plain" }, "POST", "{}")).status, 415);
  const page = await get(s.port, "/"); assert.equal(page.status, 200); assert.ok(page.body.includes(s.token) && !page.body.includes("__WEBGRAB_TOKEN__"));
  assert.equal((await get(s.port, "/../package.json")).status, 404);
  const bad = await get(s.port, "/api/connect", { "x-webgrab-token": s.token, "content-type": "application/json" }, "POST", JSON.stringify({ port: 1 })); assert.equal(bad.status, 500); assert.match(JSON.parse(bad.body).error, /Aucun navigateur/);
  const noTab = await get(s.port, "/api/capture/start", { "x-webgrab-token": s.token, "content-type": "application/json" }, "POST", "{}"); assert.match(JSON.parse(noTab.body).error, /Connectez/);
});
test("le port de débogage du navigateur n'écoute que sur 127.0.0.1", { skip: detectBrowsers()[0] ? false : "pas de navigateur" }, async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "wgs-"));
  const b = await launchBrowser({ exe: detectBrowsers()[0].path, profileDir: path.join(dir, "p"), headless: true, extraArgs: ["--no-sandbox", "--disable-gpu"] }); t.after(() => { b.child.kill(); });
  const ext = Object.values(os.networkInterfaces()).flat().find(i => i && !i.internal && i.family === "IPv4");
  if (!ext) return t.diagnostic("aucune interface externe dans cet environnement : contrôle ignoré");
  const refused = await new Promise(res => { const c = net.connect({ host: ext.address, port: b.port, timeout: 1500 }, () => { c.destroy(); res(false); }); c.on("error", () => res(true)); c.on("timeout", () => { c.destroy(); res(true); }); });
  assert.ok(refused, "le port de débogage est joignable depuis " + ext.address);
});
