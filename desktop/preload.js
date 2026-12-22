// The only bridge between the voice page and the desktop shell. The page can
// ask for a mode or the memo panel and say whether the pointer is on something
// clickable; it gets no Node and no other IPC.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("edithDesktop", {
  onMode: (cb) => ipcRenderer.on("mode", (_e, mode) => cb(mode)),
  ready: () => ipcRenderer.send("page-ready"),
  setGaming: (on) => ipcRenderer.send("gaming", !!on),
  dragStart: () => ipcRenderer.send("drag-start"),
  dragEnd: () => ipcRenderer.send("drag-end"),
  setInteractive: (on) => ipcRenderer.send("interactive", !!on),
  toggleMode: () => ipcRenderer.send("toggle-mode"),
  toggleMemo: () => ipcRenderer.send("toggle-memo"),
});
