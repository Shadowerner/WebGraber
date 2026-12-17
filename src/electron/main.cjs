// Electron : fenêtre WebGrab (interface HTML) + serveur local sur 127.0.0.1 ; navigation externe interdite.
const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let win, srv;
app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) return app.quit();
  const { createServer } = await import(pathToFileURL(path.join(__dirname, "..", "server.js")).href);
  srv = await createServer({ port: 0, dataDir: app.getPath("userData") });
  ipcMain.handle("wg:chooseDir", async e => {
    if (!e.senderFrame.url.startsWith(srv.url)) throw new Error("Origine non autorisée");
    const r = await dialog.showOpenDialog(win, { title: "Dossier de destination", properties: ["openDirectory", "createDirectory"], defaultPath: srv.settings().destDir });
    return r.canceled ? null : r.filePaths[0];
  });
  win = new BrowserWindow({ width: 1360, height: 860, minWidth: 980, minHeight: 600, backgroundColor: "#14161a", title: "WebGrab", icon: path.join(__dirname, "..", "..", "build", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(srv.url)) e.preventDefault(); });
  await win.loadURL(srv.url);
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
});
app.on("window-all-closed", async () => { try { await srv?.close(); } catch {} app.quit(); });
