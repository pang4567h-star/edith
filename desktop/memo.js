// The memo panel: iCloud Notes on the web, in a small always-on-top window.
//
// Apple has no Notes API, so this is icloud.com itself. The user signs in on
// Apple's page; EDITH never sees the password. The one note EDITH reads is the
// to-do list, and that is notes.js, not this panel. It
// has its own persistent session (cookies apart from the voice page), no
// preload, no permissions, and stays on Apple's sites.

const { BrowserWindow, WebContentsView, ipcMain, screen, session, shell } = require("electron");
const path = require("path");

const NOTES_URL = "https://www.icloud.com/notes";
const BAR = 34;
const MARGIN = 16;

let win = null;
let view = null;

function onApple(u) {
  try {
    const { protocol, hostname } = new URL(u);
    return protocol === "https:" && /(^|\.)(icloud|apple)\.com$/.test(hostname);
  } catch { return false; }
}

function defaultBounds(display) {
  const a = display.workArea;
  const width = Math.min(460, Math.round(a.width * 0.3));
  // Above EDITH's own place in the bottom right corner (420 high in main.js).
  const height = a.height - 420 - 3 * MARGIN;
  return { x: a.x + a.width - width - MARGIN, y: a.y + MARGIN, width, height };
}

// A saved place is only good while a screen is still there.
function usable(b) {
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return false;
  const a = screen.getDisplayMatching(b).workArea;
  return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 &&
         b.y >= a.y - 10 && b.y < a.y + a.height - 80;
}

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  view.setBounds({ x: 1, y: BAR, width: Math.max(0, w - 2), height: Math.max(0, h - BAR - 1) });
}

function create(icon, savedBounds, display, onBounds) {
  const ses = session.fromPartition("persist:icloud");
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);

  win = new BrowserWindow({
    ...(usable(savedBounds) ? savedBounds : defaultBounds(display)),
    minWidth: 320, minHeight: 260,
    frame: false, show: false, skipTaskbar: true, alwaysOnTop: true,
    title: "EDITH 메모", icon, backgroundColor: "#061219",
    webPreferences: {
      preload: path.join(__dirname, "memo-preload.js"),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, "memo.html"));

  view = new WebContentsView({
    webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.contentView.addChildView(view);
  const wc = view.webContents;
  wc.on("did-finish-load", () => wc.setZoomFactor(0.85));
  wc.on("will-navigate", (e, url) => {
    if (onApple(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  wc.loadURL(NOTES_URL).catch(() => {});

  layout();
  win.on("resize", layout);
  const save = () => { if (win) onBounds(win.getBounds()); };
  win.on("moved", save);
  win.on("resized", save);
  win.on("closed", () => { win = null; view = null; });
}

function isOpen() { return !!win && win.isVisible(); }

// Moves an open panel; one not created yet gets its place when it is.
function place(savedBounds, display) {
  if (!win) return;
  win.setBounds(usable(savedBounds) ? savedBounds : defaultBounds(display));
  layout();
}

function show(icon, savedBounds, display, onBounds) {
  if (!win) create(icon, savedBounds, display, onBounds);
  win.showInactive();
  // Again after showing: Windows drops the constructor's flag on a window that
  // was created hidden. Re-asserting also keeps the panel above the overlay.
  win.setAlwaysOnTop(true);
  win.moveTop();
  layout();
}

function keepOnTop() { if (isOpen()) win.setAlwaysOnTop(true); }

function hide() { if (win) win.hide(); }

function registerBar(onHide) {
  const fromBar = (e) => win && e.sender === win.webContents;
  ipcMain.on("memo-hide", (e) => { if (fromBar(e)) onHide(); });
  ipcMain.on("memo-home", (e) => { if (fromBar(e)) view.webContents.loadURL(NOTES_URL).catch(() => {}); });
}

module.exports = { show, hide, place, keepOnTop, registerBar };
