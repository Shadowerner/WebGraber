const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("webgrabShell", Object.freeze({ chooseDir: () => ipcRenderer.invoke("wg:chooseDir") }));
