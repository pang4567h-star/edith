// JARVIS desktop app: the voice page in its own window, no browser needed.
//
// The JARVIS server (port 8340) and the page server (port 5173) are started by
// scripts\start_jarvis.ps1, which then launches this. Speech recognition runs
// on the server (Whisper), so this window only needs the microphone and the
// speakers. Closing the window leaves JARVIS running in the background;
// "JARVIS Stop" ends it.

const { app, BrowserWindow, session, shell } = require("electron");
const path = require("path");

const URL = process.env.JARVIS_URL || "http://localhost:5173";
const ICON = path.join(__dirname, "..", "assets", "jarvis.ico");

// He speaks without being clicked first.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.setAppUserModelId("JARVIS.Desktop");

let win = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    // Microphone (and nothing else) for the JARVIS page only.
    const local = (u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u || "");
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
      cb(permission === "media" && local(details.requestingUrl || wc.getURL()));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => {
      return permission === "media" && local(origin + "/");
    });
    createWindow();
  });

  app.on("window-all-closed", () => app.quit());
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 640,
    minHeight: 480,
    title: "JARVIS",
    icon: ICON,
    backgroundColor: "#020507",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,      // keep listening while minimised
    },
  });
  win.setMenu(null);
  win.once("ready-to-show", () => { win.maximize(); win.show(); });

  // Links the page opens go to the user's normal browser, not into this window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // The page server may still be starting: keep trying until it answers.
  let tries = 0;
  const load = () => win.loadURL(URL).catch(() => {});
  win.webContents.on("did-fail-load", (_e, code, _desc, failedUrl, isMain) => {
    if (!isMain || code === -3) return;          // -3: aborted by a newer load
    if (++tries <= 60) setTimeout(load, 2000);
  });
  win.webContents.on("did-finish-load", () => { tries = 0; });

  // F5 reload, F12 developer tools, F11 full screen.
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F5") { win.webContents.reload(); e.preventDefault(); }
    if (input.key === "F12") { win.webContents.toggleDevTools(); e.preventDefault(); }
    if (input.key === "F11") { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });

  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("closed", () => { win = null; });
  load();
}
