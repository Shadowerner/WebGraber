// Tests réels : un vrai Chromium est lancé (CHROME_PATH ou navigateur détecté), WebGrab s'y connecte par CDP et capture le trafic.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startTestSite, FILES, sha, JSON_BODY, XML_BODY } from "./testsite.js";
import { detectBrowsers, launchBrowser } from "../src/browsers.js";
import { listPages, httpJson, assertLoopback } from "../src/cdp/cdp.js";
import { Capture, classify, fileNameFor } from "../src/capture.js";

const exe = detectBrowsers()[0]?.path;
const skip = exe ? false : "aucun navigateur Chromium trouvé (définir CHROME_PATH)";
const waitFor = async (fn, ms = 15000, step = 100) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("délai dépassé : " + fn.toString().slice(0, 80)); await new Promise(r => setTimeout(r, step)); } };

async function setup(settings = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "wgn-"));
  const site = await startTestSite();
  const b = await launchBrowser({ exe, profileDir: path.join(dir, "profile"), headless: true, extraArgs: ["--no-sandbox", "--disable-gpu"] });
  const pages = await listPages(b.port);
  const cap = new Capture({ dataDir: dir, getSettings: () => settings });
  const nav = async url => { const c = (await import("../src/cdp/cdp.js")).CdpSession; const s = await c.open(pages[0].wsUrl); await s.send("Page.navigate", { url }); s.close(); };
  const idle = async (n = 15) => { let last = -1, stable = 0; await waitFor(async () => { const all = cap.list(); const open = all.filter(e => ["pending", "receiving"].includes(e.state)).length; const cur = all.length; stable = cur === last && open === 0 ? stable + 1 : 0; last = cur; return stable >= 8; }, 30000, 200); };
  const find = (pred) => cap.list().find(pred);
  const close = async () => { await cap.dispose(); b.child.kill(); site.close(); await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); };
  return { dir, site, b, pages, cap, nav, idle, find, close };
}

test("classification par MIME, extension et type CDP", () => {
  const c = (mime, url = "http://x/a", cdpType = "") => classify({ mime, url, cdpType });
  assert.equal(c("image/png"), "Images"); assert.equal(c("video/mp4"), "Vidéos"); assert.equal(c("audio/mpeg"), "Audio"); assert.equal(c("application/pdf"), "PDF");
  assert.equal(c("application/zip"), "Archives"); assert.equal(c("application/x-rar-compressed"), "Archives"); assert.equal(c("application/x-7z-compressed"), "Archives");
  assert.equal(c("text/javascript"), "JavaScript"); assert.equal(c("text/css"), "CSS"); assert.equal(c("font/woff2"), "Polices"); assert.equal(c("application/json"), "JSON");
  assert.equal(c("application/ld+json"), "JSON"); assert.equal(c("application/xml"), "XML"); assert.equal(c("image/svg+xml"), "Images"); assert.equal(c("text/html"), "HTML");
  assert.equal(c("application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "Documents");
  assert.equal(c("application/octet-stream", "http://x/video.mp4"), "Vidéos");   // pas seulement l'extension… mais aussi quand le MIME est générique
  assert.equal(c("application/octet-stream", "http://x/f.rar"), "Archives"); assert.equal(c("", "http://x/noext", "Font"), "Polices"); assert.equal(c("", "http://x/noext", ""), "Autres");
  assert.equal(c("image/png", "http://x/trompeur.zip"), "Images", "le MIME prime sur l'extension");
});
test("noms de fichiers : URL, Content-Disposition, caractères Windows, extension depuis le MIME", () => {
  assert.equal(fileNameFor({ url: "http://x/a/b/photo%20un.png?x=1", headers: {}, mime: "image/png" }), "photo un.png");
  assert.equal(fileNameFor({ url: "http://x/dl?id=3", headers: { "content-disposition": 'attachment; filename="rapport.pdf"' }, mime: "application/pdf" }), "rapport.pdf");
  assert.equal(fileNameFor({ url: "http://x/", headers: {}, mime: "text/html" }), "index.html");
  assert.equal(fileNameFor({ url: "http://x/data", headers: {}, mime: "application/json" }), "data.json");
  assert.ok(!/[<>:"|?*]/.test(fileNameFor({ url: "http://x/CON", headers: {}, mime: "" })));
});
test("sécurité : le port de débogage n'est joignable que sur la boucle locale", () => {
  assert.throws(() => assertLoopback("192.168.1.20"), /local/); assert.throws(() => assertLoopback("example.com"), /local/); assertLoopback("127.0.0.1"); assertLoopback("localhost");
});

test("capture réelle : images, scripts, CSS, polices, multi-domaines, CDN, dynamique, fetch/XHR, binaires, PDF, ZIP, WebSocket, redirection", { skip, timeout: 90000 }, async t => {
  const e = await setup({ maxBodyMb: 1 }); t.after(e.close);
  const seen = []; e.cap.on("upsert", id => seen.push(id));
  await e.cap.start(e.pages[0]); assert.equal(e.cap.capturing, true);
  await e.nav(e.site.url("/page1.html"));
  await waitFor(() => e.find(x => x.url.endsWith("/js/late.js") && x.state === "finished"), 20000);
  await e.idle();
  const L = e.cap.list(), by = suffix => L.filter(x => x.url.includes(suffix));
  // « apparition automatique pendant la navigation »
  assert.ok(seen.length >= L.length, "des événements upsert ont été émis en direct");
  // images
  for (const n of ["a.png", "b.png", "c.png"]) { const r = L.find(x => x.url === e.site.url("/img/" + n)); assert.ok(r, n); assert.equal(r.status, 200); assert.equal(r.category, "Images"); assert.equal(r.mime, "image/png"); assert.equal(r.method, "GET"); assert.equal(r.domain, "127.0.0.1"); assert.equal(r.state, "finished"); assert.equal(r.contentLength, FILES["/img/" + n].length); }
  // multi-domaines + CDN
  const cdn = L.filter(x => x.domain === "localhost"); assert.ok(cdn.length >= 3, "domaine CDN : " + cdn.map(x => x.url));
  assert.ok(cdn.find(x => x.url.endsWith("/cdn/logo.png") && x.category === "Images"));
  assert.ok(cdn.find(x => x.url.endsWith("/cdn/lib.js") && x.category === "JavaScript")); assert.ok(cdn.find(x => x.url.endsWith("/cdn/cdn.css") && x.category === "CSS"));
  assert.ok(new Set(L.map(x => x.domain)).size >= 2);
  // scripts, CSS, police, dynamique
  assert.equal(by("/js/app.js")[0].category, "JavaScript"); assert.equal(by("/css/style.css")[0].category, "CSS");
  assert.equal(by("/fonts/f.woff2")[0]?.category, "Polices"); assert.ok(by("/img/dyn.png").length >= 1, "image ajoutée dynamiquement"); assert.ok(by("/js/late.js").length === 1, "script ajouté dynamiquement");
  // fetch / XHR
  const js = by("/api/data.json")[0]; assert.equal(js.cdpType, "Fetch"); assert.equal(js.category, "JSON"); const xml = by("/api/data.xml")[0]; assert.equal(xml.cdpType, "XHR"); assert.equal(xml.category, "XML");
  // binaire, PDF, zip
  assert.equal(by("/files/blob.bin")[0].category, "Autres"); assert.equal(by("/files/doc.pdf")[0].category, "PDF"); assert.equal(by("/files/archive.zip")[0].category, "Archives");
  assert.equal(by("/files/doc.pdf")[0].contentLength, FILES["/files/doc.pdf"].length);
  assert.ok(by("/files/blob.bin")[0].transferred >= 200000);
  // redirection : l'étape 302 puis la cible
  const redir = by("/redir")[0]; assert.equal(redir.status, 302); assert.equal(redir.state, "redirect"); assert.ok(L.filter(x => x.url === e.site.url("/img/b.png")).length >= 1);
  // WebSocket
  const ws = L.find(x => x.category === "WebSocket"); assert.ok(ws, "WebSocket détecté"); assert.equal(ws.state, "websocket"); assert.ok(ws.ws.received >= 1); assert.equal(ws.bodyState, "unavailable");
  // cache : la 2e lecture de /cached.js est servie par le cache (indicateur remonté)
  const cached = by("/cached.js"); assert.ok(cached.length >= 1); assert.ok(cached.some(x => x.fromCache) || cached.length === 1, "indicateur de cache");
  // POST : entrée visible mais corps non conservé automatiquement
  const post = by("/api/submit")[0]; assert.equal(post.method, "POST"); assert.equal(post.bodyState, "not-captured-post");
  // SÉCURITÉ : aucun cookie, mot de passe ni en-tête sensible dans les données de WebGrab
  const dump = JSON.stringify(L); for (const secret of ["SECRET_COOKIE_123", "SECRET_SET_COOKIE", "TOPSECRET_PASSWORD"]) assert.ok(!dump.includes(secret), secret + " ne doit jamais être stocké");
  assert.ok(!L.some(x => Object.keys(x.headers).some(k => /cookie|authorization/i.test(k))));
  assert.ok(!L.some(x => x.url.includes("devtools")));
});

test("corps capturés identiques aux octets du serveur ; gros fichier via la session ; téléchargement fidèle sans doublons", { skip, timeout: 90000 }, async t => {
  const e = await setup({ maxBodyMb: 1 }); t.after(e.close);
  await e.cap.start(e.pages[0]); await e.nav(e.site.url("/page1.html"));
  await waitFor(() => e.find(x => x.url.endsWith("/js/late.js") && x.state === "finished"), 20000); await e.idle(); await new Promise(r => setTimeout(r, 500));
  const L = e.cap.list();
  // corps conservés = octets du serveur (hash)
  let verified = 0;
  for (const x of L) {
    const p = new URL(x.url).pathname, srv = FILES[p]; if (!srv || x.method !== "GET" || x.status !== 200) continue;
    if (x.bodyState === "captured") { const raw = await fsp.readFile(e.cap.resources.get(x.id).bodyFile); assert.equal(sha(raw), sha(srv), "corps différent pour " + p); verified++; }
  }
  assert.ok(verified >= 7, "au moins 7 corps vérifiés, obtenu " + verified);
  const json = L.find(x => x.url.endsWith("data.json")); assert.equal(fs.readFileSync(e.cap.resources.get(json.id).bodyFile, "utf8"), JSON_BODY);
  assert.equal(fs.readFileSync(e.cap.resources.get(L.find(x => x.url.endsWith("data.xml")).id).bodyFile, "utf8"), XML_BODY);
  // gros fichier : non conservé automatiquement
  const big = L.find(x => x.url.endsWith("/files/big.bin")); assert.equal(big.bodyState, "too-large"); assert.equal(big.saved, null, "une URL capturée n'est pas un fichier récupéré");
  // téléchargement : tout ce qui est téléchargeable
  const dest = path.join(e.dir, "out");
  const ids = L.filter(x => ["finished"].includes(x.state) && x.category !== "WebSocket" && x.method === "GET").map(x => x.id);
  const res = await e.cap.download(ids, { destDir: dest });
  const errs = res.filter(r => r.state === "error"); assert.deepEqual(errs.map(r => r.error), [], "aucune erreur attendue");
  const bigRes = res.find(r => r.id === big.id); assert.equal(bigRes.state, "saved"); assert.ok(["cdp-body", "session"].includes(bigRes.source), "gros fichier récupéré à la demande (corps encore retenu par le navigateur, ou rejeu dans sa session) : " + bigRes.source);
  assert.equal(sha(await fsp.readFile(path.join(dest, "big.bin"))), sha(FILES["/files/big.bin"]));
  for (const [name, p] of [["doc.pdf", "/files/doc.pdf"], ["blob.bin", "/files/blob.bin"], ["archive.zip", "/files/archive.zip"], ["a.png", "/img/a.png"], ["logo.png", "/cdn/logo.png"]]) assert.equal(sha(await fsp.readFile(path.join(dest, name))), sha(FILES[p]), name);
  assert.equal(fs.readFileSync(path.join(dest, "data.json"), "utf8"), JSON_BODY);
  // doublons : a.png?again=1 a le même contenu que a.png ; b.png (redirection) idem → pas de copies
  const files = await fsp.readdir(dest); assert.ok(!files.some(f => /\(\d+\)/.test(f)), "aucune copie « (1) » : " + files);
  assert.ok(res.some(r => r.state === "duplicate"), "doublons détectés par empreinte");
  const sig = Object.values({}).length; assert.ok(files.length >= 10);
  // les entrées gardent l'état de leur récupération
  assert.equal(e.cap.list().find(x => x.id === big.id).saved.source, bigRes.source);
  // WebSocket refusé honnêtement
  const ws = L.find(x => x.category === "WebSocket"); const [r2] = await e.cap.download([ws.id], { destDir: dest }); assert.equal(r2.state, "error"); assert.match(r2.error, /WebSocket/);
  // POST : pas rejouable
  const post = L.find(x => x.method === "POST"); const [r3] = await e.cap.download([post.id], { destDir: dest });
  assert.ok(r3.state === "saved" || /non rejouable|indisponible/.test(r3.error), JSON.stringify(r3));
});

test("flux lent (streaming) : état honnête et contenu identique si récupérable", { skip, timeout: 60000 }, async t => {
  const e = await setup({ maxBodyMb: 50 }); t.after(e.close);
  await e.cap.start(e.pages[0]); await e.nav(e.site.url("/page1.html"));
  const s = await waitFor(() => e.find(x => x.url.endsWith("/stream") && x.state === "finished"), 20000); await e.idle();
  const dest = path.join(e.dir, "o"); const [r] = await e.cap.download([s.id], { destDir: dest });
  assert.equal(r.state, "saved", r.error); assert.equal(sha(await fsp.readFile(r.path)), sha(FILES["/stream"]), "source=" + r.source);
});

test("seul l'onglet choisi est surveillé ; capture en direct pendant la navigation ; arrêt, suppression", { skip, timeout: 90000 }, async t => {
  const e = await setup(); t.after(e.close);
  // deuxième onglet, NON sélectionné
  await httpJson(e.b.port, "/json/new?" + encodeURIComponent(e.site.url("/page2.html")), { method: "PUT" });
  await new Promise(r => setTimeout(r, 1000));
  const pages = await listPages(e.b.port); assert.ok(pages.length >= 2);
  const tab1 = pages.find(p => p.id === e.pages[0].id);
  await e.cap.start(tab1);
  await e.nav(e.site.url("/page1.html")); await waitFor(() => e.find(x => x.url.endsWith("/js/late.js") && x.state === "finished"), 20000); await e.idle();
  assert.ok(!e.cap.list().some(x => x.url.includes("page2") || x.url.endsWith("/js/page2.js")), "l'autre onglet ne doit pas être capturé");
  const n1 = e.cap.list().length;
  // navigation dans l'onglet surveillé : de nouvelles ressources apparaissent
  await e.nav(e.site.url("/page2.html")); await waitFor(() => e.find(x => x.url.endsWith("/js/page2.js") && x.state === "finished"), 15000);
  assert.ok(e.cap.list().length > n1);
  // arrêt : plus rien n'est enregistré
  await e.cap.stop(); const n2 = e.cap.list().length; await e.nav(e.site.url("/page1.html")); await new Promise(r => setTimeout(r, 1500)); assert.equal(e.cap.list().length, n2);
  // suppression d'entrées
  const ids = e.cap.list().slice(0, 3).map(x => x.id); e.cap.remove(ids); assert.equal(e.cap.list().length, n2 - 3); e.cap.clear(); assert.equal(e.cap.list().length, 0);
});

test("ressource dont le corps n'est plus disponible : erreur explicite, jamais de faux succès", { skip, timeout: 60000 }, async t => {
  const e = await setup({ autoBodies: false }); t.after(e.close);
  await e.cap.start(e.pages[0]); await e.nav(e.site.url("/page1.html")); await waitFor(() => e.find(x => x.url.endsWith("/js/late.js") && x.state === "finished"), 20000); await e.idle();
  const img = e.find(x => x.url === e.site.url("/img/a.png")); assert.equal(img.bodyState, "none");
  await e.cap.stop();                         // session fermée, corps non conservé : seul le rejeu dans la session est possible… sans onglet ouvert via WebGrab
  const dest = path.join(e.dir, "o"); const [r] = await e.cap.download([img.id], { destDir: dest });
  // l'onglet existe toujours : WebGrab rouvre brièvement une session et rejoue la requête (GET) dans le contexte du navigateur
  assert.equal(r.state, "saved", r.error); assert.equal(r.source, "session"); assert.equal(sha(await fsp.readFile(r.path)), sha(FILES["/img/a.png"]));
  // onglet fermé → erreur claire
  await httpJson(e.b.port, "/json/close/" + e.pages[0].id).catch(() => {}); await new Promise(r => setTimeout(r, 700));
  const c = e.find(x => x.url === e.site.url("/img/b.png")); const [r2] = await e.cap.download([c.id], { destDir: path.join(e.dir, "o2") });
  assert.equal(r2.state, "error"); assert.ok(r2.error.length > 10);
});
