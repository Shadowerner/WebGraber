// Site de test : plusieurs domaines (127.0.0.1 = site, localhost = « CDN »), images PNG valides, scripts, CSS, polices, PDF, binaires,
// ressources dynamiques, fetch/XHR/POST, gros fichier, flux lent, cache, redirection, cookie, WebSocket.
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
export function makePng(seed) {
  const w = 8, h = 8, raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = (seed * 37 + x * 11 + y * 5) & 255; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
export const sha = b => crypto.createHash("sha256").update(b).digest("hex");

export const FILES = {
  "/img/a.png": makePng(1), "/img/b.png": makePng(2), "/img/c.png": makePng(3), "/cdn/logo.png": makePng(4), "/img/dyn.png": makePng(5),
  "/files/doc.pdf": Buffer.concat([Buffer.from("%PDF-1.4\n"), crypto.randomBytes(5000), Buffer.from("\n%%EOF")]),
  "/files/blob.bin": crypto.randomBytes(200_000), "/files/archive.zip": Buffer.concat([Buffer.from("PK\x03\x04"), crypto.randomBytes(3000)]),
  "/files/big.bin": crypto.randomBytes(3 * 1024 * 1024), "/fonts/f.woff2": Buffer.concat([Buffer.from("wOF2"), crypto.randomBytes(1500)]),
  "/stream": Buffer.from(Array.from({ length: 6 }, (_, i) => `ligne-${i}\n`.repeat(2000)).join("")),
};
const TYPES = { ".png": "image/png", ".pdf": "application/pdf", ".bin": "application/octet-stream", ".zip": "application/zip", ".woff2": "font/woff2" };
const typeOf = p => TYPES[p.slice(p.lastIndexOf("."))] || "application/octet-stream";
export const JSON_BODY = JSON.stringify({ hello: "monde", n: [1, 2, 3] }), XML_BODY = "<?xml version=\"1.0\"?><r><x>1</x></r>";
const JS = `
document.cookie = "sid=SECRET_COOKIE_123; path=/";
window.__done = [];
fetch("/api/data.json").then(r => r.json()).then(() => window.__done.push("json"));
const x = new XMLHttpRequest(); x.open("GET", "/api/data.xml"); x.onload = () => window.__done.push("xml"); x.send();
fetch("/files/blob.bin").then(r => r.arrayBuffer()).then(() => window.__done.push("bin"));
fetch("/files/doc.pdf").then(r => r.arrayBuffer()).then(() => window.__done.push("pdf"));
fetch("/files/archive.zip").then(r => r.arrayBuffer()).then(() => window.__done.push("zip"));
fetch("/files/big.bin").then(r => r.arrayBuffer()).then(() => window.__done.push("big"));
fetch("/api/submit", { method: "POST", body: JSON.stringify({ password: "TOPSECRET_PASSWORD" }), headers: { "Content-Type": "application/json" } }).then(() => window.__done.push("post"));
fetch("/stream").then(r => r.text()).then(() => window.__done.push("stream"));
fetch("/cached.js").then(r => r.text()).then(() => fetch("/cached.js")).then(r => r.text()).then(() => window.__done.push("cached"));
fetch("/redir").then(r => r.arrayBuffer()).then(() => window.__done.push("redir"));
const ws = new WebSocket("ws://" + location.host + "/ws"); ws.onmessage = () => window.__done.push("ws");
setTimeout(() => {
  const im = document.createElement("img"); im.src = "/img/dyn.png"; document.body.append(im);
  const im2 = document.createElement("img"); im2.src = "/img/a.png?again=1"; document.body.append(im2);
  const s = document.createElement("script"); s.src = "/js/late.js"; document.body.append(s);
  window.__done.push("dynamic");
}, 300);
`;
export async function startTestSite() {
  const sockets = new Set();
  const handler = host => (req, res) => {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    const send = (code, body, type, extra = {}) => { const b = Buffer.isBuffer(body) ? body : Buffer.from(body); res.writeHead(code, { "Content-Type": type, "Content-Length": b.length, ...extra }); res.end(b); };
    if (p === "/" || p === "/page1.html") return send(200, `<!doctype html><html><head><meta charset="utf-8"><title>Page 1</title>
<link rel="stylesheet" href="/css/style.css"><link rel="stylesheet" href="http://localhost:${ports.cdn}/cdn/cdn.css"><script src="http://localhost:${ports.cdn}/cdn/lib.js"></script></head>
<body><p class="f">Bonjour</p><img src="/img/a.png"><img src="/img/b.png"><img src="/img/c.png"><img src="http://localhost:${ports.cdn}/cdn/logo.png"><script src="/js/app.js"></script></body></html>`, "text/html; charset=utf-8", { "Set-Cookie": "session=SECRET_SET_COOKIE; HttpOnly" });
    if (p === "/page2.html") return send(200, `<!doctype html><title>Page 2</title><img src="/img/dyn.png"><script src="/js/page2.js"></script>`, "text/html");
    if (p === "/css/style.css") return send(200, `@font-face{font-family:F;src:url(/fonts/f.woff2) format("woff2")} .f{font-family:F}`, "text/css");
    if (p === "/cdn/cdn.css") return send(200, "body{margin:0}", "text/css");
    if (p === "/cdn/lib.js") return send(200, "window.cdnLib=1;", "text/javascript");
    if (p === "/js/app.js") return send(200, JS, "text/javascript");
    if (p === "/js/late.js") return send(200, "window.late=1;", "application/javascript");
    if (p === "/js/page2.js") return send(200, "window.p2=1;", "text/javascript");
    if (p === "/cached.js") return send(200, "window.cached=1;", "text/javascript", { "Cache-Control": "max-age=3600" });
    if (p === "/api/data.json") return send(200, JSON_BODY, "application/json");
    if (p === "/api/data.xml") return send(200, XML_BODY, "application/xml");
    if (p === "/api/submit") { req.resume(); return send(200, JSON.stringify({ ok: true, echo: "reponse-post" }), "application/json"); }
    if (p === "/redir") return send(302, "", "text/plain", { Location: "/img/b.png" });
    if (p === "/stream") { res.writeHead(200, { "Content-Type": "text/plain" }); const body = FILES["/stream"], n = 6, step = Math.ceil(body.length / n); let i = 0; const t = setInterval(() => { if (i >= n) { clearInterval(t); return res.end(); } res.write(body.subarray(i * step, (i + 1) * step)); i++; }, 200); return; }
    if (FILES[p]) return send(200, FILES[p], typeOf(p), { "Accept-Ranges": "bytes" });
    send(404, "nf", "text/plain");
  };
  const ports = {};
  const main = http.createServer(handler("site")), cdn = http.createServer(handler("cdn"));
  for (const s of [main, cdn]) { s.on("connection", c => { sockets.add(c); c.on("close", () => sockets.delete(c)); }); }
  main.on("upgrade", (req, socket) => {
    if (req.url !== "/ws") return socket.destroy();
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const msg = Buffer.from("hello-ws"); socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg])); socket.on("error", () => {});
  });
  await new Promise(r => main.listen(0, "127.0.0.1", r)); await new Promise(r => cdn.listen(0, "127.0.0.1", r));
  ports.main = main.address().port; ports.cdn = cdn.address().port;
  return { ports, url: p => `http://127.0.0.1:${ports.main}${p}`, cdnUrl: p => `http://localhost:${ports.cdn}${p}`,
    close: () => { for (const c of sockets) c.destroy(); main.close(); cdn.close(); } };
}
