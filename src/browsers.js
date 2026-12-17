// Détection, lancement (profil dédié, port local uniquement) de Chrome / Brave / Edge.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import os from "node:os";
import { spawn } from "node:child_process";
import { browserVersion } from "./cdp/cdp.js";

const env = k => process.env[k] || "";
const CANDIDATES = () => {
  const pf = env("ProgramFiles"), pf86 = env("ProgramFiles(x86)"), la = env("LocalAppData");
  return [
    ["chrome", "Google Chrome", [pf && `${pf}\\Google\\Chrome\\Application\\chrome.exe`, pf86 && `${pf86}\\Google\\Chrome\\Application\\chrome.exe`, la && `${la}\\Google\\Chrome\\Application\\chrome.exe`, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]],
    ["brave", "Brave", [pf && `${pf}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`, pf86 && `${pf86}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`, la && `${la}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`, "/usr/bin/brave-browser", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"]],
    ["edge", "Microsoft Edge", [pf86 && `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`, pf && `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`, "/usr/bin/microsoft-edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]],
  ];
};
export function detectBrowsers() {
  const found = [];
  for (const [id, name, paths] of CANDIDATES()) { const p = paths.filter(Boolean).find(x => fs.existsSync(x)); if (p) found.push({ id, name, path: p }); }
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) found.push({ id: "custom", name: "Chromium (CHROME_PATH)", path: process.env.CHROME_PATH });
  return found;
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); s.on("error", rej); });

// Profil DÉDIÉ : requis par Chrome récent (le port de débogage est ignoré avec le profil par défaut) et sépare vos données personnelles.
export async function launchBrowser({ exe, profileDir, url = "about:blank", headless = false, extraArgs = [] }) {
  const port = await freePort();
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", ...extraArgs];
  if (headless) args.push("--headless=new");
  args.push(url);
  const child = spawn(exe, args, { detached: !headless, stdio: "ignore" });
  let exited = null; child.on("exit", c => (exited = c)); child.on("error", e => (exited = e));
  for (let i = 0; i < 80; i++) {
    if (exited !== null) throw new Error("Le navigateur s'est fermé au démarrage. Fermez les autres fenêtres de ce navigateur lancées par WebGrab, puis réessayez.");
    try { const v = await browserVersion(port); if (!headless) child.unref(); return { port, child, version: v.Browser }; } catch { await new Promise(r => setTimeout(r, 250)); }
  }
  child.kill(); throw new Error("Le navigateur n'a pas ouvert son port de débogage à temps.");
}
export const defaultProfileDir = base => path.join(base || path.join(os.homedir(), ".webgrab"), "browser-profile");
