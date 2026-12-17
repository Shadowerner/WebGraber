// Client WebSocket minimal (RFC 6455) sans dépendance : suffisant pour parler au Chrome DevTools Protocol en local.
import http from "node:http";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export class WebSocketClient extends EventEmitter {
  static connect(url, { timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(url), key = crypto.randomBytes(16).toString("base64");
      const req = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13" } });
      const timer = setTimeout(() => req.destroy(new Error("Délai dépassé pendant la connexion WebSocket")), timeoutMs);
      req.on("upgrade", (res, socket, head) => {
        clearTimeout(timer);
        const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== accept) { socket.destroy(); return reject(new Error("Réponse WebSocket invalide")); }
        resolve(new WebSocketClient(socket, head));
      });
      req.on("response", res => { clearTimeout(timer); res.resume(); reject(new Error(`Le navigateur a refusé la connexion WebSocket (HTTP ${res.statusCode})`)); });
      req.on("error", e => { clearTimeout(timer); reject(e); });
      req.end();
    });
  }
  constructor(socket, head) {
    super(); this.socket = socket; this.buf = head?.length ? Buffer.from(head) : Buffer.alloc(0); this.frag = []; this.closed = false;
    socket.on("data", d => { this.buf = Buffer.concat([this.buf, d]); this.#parse(); });
    socket.on("close", () => this.#closed()); socket.on("error", () => this.#closed());
    if (this.buf.length) this.#parse();
  }
  #closed() { if (!this.closed) { this.closed = true; this.emit("close"); } }
  #parse() {
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80); let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (masked) off += 4;
      if (b.length < off + len) return;
      let payload = b.subarray(off, off + len);
      if (masked) { const m = b.subarray(off - 4, off); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
      this.buf = b.subarray(off + len);
      if (op === 8) { this.close(); return; }
      if (op === 9) { this.#send(10, payload); continue; }
      if (op === 10) continue;
      this.frag.push(payload);
      if (fin) { const whole = Buffer.concat(this.frag); this.frag = []; this.emit("message", op === 1 || op === 0 ? whole.toString("utf8") : whole); }
    }
  }
  #send(op, payload) {
    if (this.closed) return;
    const len = payload.length, mask = crypto.randomBytes(4); let head;
    if (len < 126) head = Buffer.from([0x80 | op, 0x80 | len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(len), 2); }
    const body = Buffer.from(payload); for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
    this.socket.write(Buffer.concat([head, mask, body]));
  }
  send(text) { this.#send(1, Buffer.from(text, "utf8")); }
  close() { if (!this.closed) { try { this.#send(8, Buffer.alloc(0)); } catch {} this.socket.end(); setTimeout(() => this.socket.destroy(), 200).unref(); } }
}
