// Démarre le site de test + WebGrab (API/UI) pour un test d'interface automatisé (voir README).
import os from "node:os"; import path from "node:path"; import fs from "node:fs";
import { startTestSite } from "./testsite.js";
import { createServer } from "../src/server.js";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "wgn-e2e-"));
const site = await startTestSite();
const app = await createServer({ port: 0, dataDir: path.join(root, "data") });
console.log(JSON.stringify({ app: app.url, site: site.url("/page1.html"), site2: site.url("/page2.html"), dest: path.join(root, "out") }));
setInterval(() => {}, 1e6);
