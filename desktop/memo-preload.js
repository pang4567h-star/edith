// For the memo panel's own title bar (memo.html) only. iCloud's page lives in
// a separate view with no preload at all.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("memoBar", {
  hide: () => ipcRenderer.send("memo-hide"),
  home: () => ipcRenderer.send("memo-home"),
});
