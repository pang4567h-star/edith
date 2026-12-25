// The only bridge between the voice page and the desktop shell. The page can
// ask for a mode or the memo panel and say whether the pointer is on something
// clickable; it gets no Node and no other IPC beyond the to-do list.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("edithDesktop", {
  onMode: (cb) => ipcRenderer.on("mode", (_e, mode, visiting) => cb(mode, !!visiting)),
  onCommand: (cb) => ipcRenderer.on("command", (_e, command) => cb(command)),
  ready: () => ipcRenderer.send("page-ready"),
  setGaming: (on) => ipcRenderer.send("gaming", !!on),
  dragStart: () => ipcRenderer.send("drag-start"),
  dragEnd: () => ipcRenderer.send("drag-end"),
  setInteractive: (on) => ipcRenderer.send("interactive", !!on),
  setMode: (mode, visiting) => ipcRenderer.send("set-mode", mode === "full" ? "full" : "overlay", !!visiting),
  // The user's "to do list" note: "list", "add" or "done". See notes.js.
  todo: (action, text) => ipcRenderer.invoke("todo", String(action), String(text ?? "")),
  toggleMode: () => ipcRenderer.send("toggle-mode"),
  toggleMemo: () => ipcRenderer.send("toggle-memo"),
});
