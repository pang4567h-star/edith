"""Hands on the user's PC: open an app, click, type, scroll. (Windows only.)

Used by `pc_mcp.py`, the one tool server a PC task's Claude Code process gets.
`Controller` holds the rules and knows nothing of Windows, so they are tested
against a fake; `_Windows` is the ctypes half.

The rules, each checked before EVERY action rather than once per task:

- **Never into a game.** Input would land in the game, and anti-cheat software
  cannot tell synthetic input from a cheat's.
- **The user's hand wins.** If the pointer is not where the last action left
  it, the user has taken the mouse. Everything is refused from then on, for
  the rest of the task: that is the emergency stop, and it needs no voice.
- **Not into a terminal, the registry editor, a password manager, or Claude
  itself.** A page on screen can carry an instruction aimed at the model, and
  those are where one would do the most harm (Claude's window is where
  permission prompts are answered). The Run dialog is shut for the same
  reason. This is a fence and not a wall: Explorer's address bar can still
  start a program.

Coordinates are pixels of the last picture taken, which is a shrunken display;
`to_screen` maps them back.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from typing import Optional

BLOCKED_PROCESSES = frozenset({
    "windowsterminal.exe", "cmd.exe", "powershell.exe", "pwsh.exe",
    "conhost.exe", "openconsole.exe", "wsl.exe", "bash.exe", "mintty.exe",
    "regedit.exe", "mmc.exe", "taskmgr.exe",
    "1password.exe", "bitwarden.exe", "keepass.exe", "keepassxc.exe",
    "claude.exe",
    "electron.exe",      # EDITH's own overlay
    # The Start menu's search box runs whatever is typed into it. `open_app`
    # is the way to start a program.
    "searchhost.exe", "startmenuexperiencehost.exe",
})

# How far the pointer may be from where we left it before it is the user's.
TAKEOVER_PX = 30
MAX_TEXT = 4000
MAX_WAIT_SEC = 5.0
# How long the screen gets to catch up before the picture after an action.
SETTLE_SEC = 0.7


class PCError(Exception):
    """Refused or failed. The message is written for the model to read."""


@dataclass(frozen=True)
class View:
    """Where the last picture came from: display rect, and the picture's size."""
    rect: tuple[int, int, int, int]
    width: int
    height: int


def to_screen(view: View, x: float, y: float) -> tuple[int, int]:
    if not (0 <= x < view.width and 0 <= y < view.height):
        raise PCError(f"({x}, {y}) is outside the picture, which is "
                      f"{view.width} by {view.height}")
    left, top, right, bottom = view.rect
    # The middle of the picture's pixel, not its corner.
    return (left + int((x + 0.5) * (right - left) / view.width),
            top + int((y + 0.5) * (bottom - top) / view.height))


KEYS = {
    "enter": 0x0D, "return": 0x0D, "esc": 0x1B, "escape": 0x1B, "tab": 0x09,
    "space": 0x20, "backspace": 0x08, "delete": 0x2E, "insert": 0x2D,
    "home": 0x24, "end": 0x23, "pageup": 0x21, "pagedown": 0x22,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    "ctrl": 0x11, "shift": 0x10, "alt": 0x12, "win": 0x5B,
    "hangul": 0x15, "printscreen": 0x2C,
    "volumemute": 0xAD, "volumedown": 0xAE, "volumeup": 0xAF,
    "nexttrack": 0xB0, "prevtrack": 0xB1, "playpause": 0xB3,
    "-": 0xBD, "=": 0xBB, "+": 0xBB, ",": 0xBC, ".": 0xBE, "/": 0xBF,
    ";": 0xBA, "'": 0xDE, "[": 0xDB, "]": 0xDD, "\\": 0xDC, "`": 0xC0,
    **{f"f{n}": 0x6F + n for n in range(1, 13)},
    **{c: ord(c.upper()) for c in "abcdefghijklmnopqrstuvwxyz0123456789"},
}
_MODIFIERS = {"ctrl", "shift", "alt", "win"}
# Win on its own opens the Start menu, Win+R the Run dialog, Win+X a menu full
# of terminals, Win+L locks the user out. These are the harmless ones.
_WIN_WITH = {"d", "e", "i", "tab", "left", "right", "up", "down"}


def parse_keys(combo: str) -> list[int]:
    """"ctrl+shift+s" as virtual-key codes, modifiers first."""
    text = combo.strip().lower().replace(" ", "")
    # "ctrl++" is ctrl and the plus key; "=" is the same key.
    names = (text[:-2] + "+=" if text.endswith("++") else text).split("+")
    unknown = [n for n in names if n not in KEYS]
    if not names or unknown:
        raise PCError(f"I don't know the key {', '.join(unknown) or 'given'}")
    if any(n not in _MODIFIERS for n in names[:-1]):
        raise PCError("one key at a time, with modifiers before it: ctrl+s")
    if "win" in names and names[-1] not in _WIN_WITH:
        raise PCError("that Windows-key shortcut is not allowed; use open_app "
                      "to start a program")
    if "ctrl" in names and names[-1] in ("esc", "escape"):
        raise PCError("that opens the Start menu or Task Manager, which is not "
                      "allowed; use open_app to start a program")
    return [KEYS[n] for n in names]


def _squash(text: str) -> str:
    return re.sub(r"[\s\-_.]", "", text).casefold()


def match_app(name: str, apps: list[tuple[str, str]]) -> tuple[str, str]:
    """The one (name, id) meant, or a PCError naming the candidates."""
    want = _squash(name)
    if not want:
        raise PCError("no app was named")
    for test in (lambda n: n == want, lambda n: n.startswith(want), lambda n: want in n):
        hits = [a for a in apps if test(_squash(a[0]))]
        if len({h[0] for h in hits}) == 1:
            return hits[0]
        if hits:
            listed = ", ".join(sorted({h[0] for h in hits})[:12])
            raise PCError(f"several apps match: {listed}. Use the exact name")
    raise PCError(f"no app called {name!r} is in the Start menu. Try its name in "
                  f"the other language (Korean or English), or look for it on screen")


class Controller:
    def __init__(self, backend, gaming, sleep=time.sleep):
        self._os = backend
        self._gaming = gaming
        self._sleep = sleep
        self._view: Optional[View] = None
        self._display = 1
        self._pointer: Optional[tuple[int, int]] = None
        self._taken_over = False

    # -- the rules ----------------------------------------------------------

    def _may_act(self) -> None:
        if self._gaming():
            raise PCError("a game is running full screen, so I must not touch the "
                          "mouse or keyboard. Stop here and say so")
        if self._pointer is not None and not self._taken_over:
            x, y = self._os.pointer()
            self._taken_over = (abs(x - self._pointer[0]) > TAKEOVER_PX
                                or abs(y - self._pointer[1]) > TAKEOVER_PX)
        if self._taken_over:
            raise PCError("the user has taken the mouse, which means STOP. Do "
                          "nothing more; say what was done and what was not")

    def _fence(self, process: str) -> None:
        if process.lower() in BLOCKED_PROCESSES:
            raise PCError(f"{process} is off limits. Do it another way, or stop "
                          f"and tell the user this part is theirs")

    def _may_type(self) -> None:
        self._may_act()
        self._fence(self._os.foreground_process())

    def _acted(self) -> None:
        self._pointer = self._os.pointer()

    def _point(self, x, y) -> tuple[int, int]:
        if self._view is None:
            raise PCError("take a screenshot first; coordinates are read off it")
        try:
            return to_screen(self._view, float(x), float(y))
        except (TypeError, ValueError):
            raise PCError("x and y must be numbers")

    # -- looking ------------------------------------------------------------

    def screenshot(self, display: Optional[int] = None) -> tuple[bytes, str]:
        if display:
            self._display = display
        png, self._view = self._os.capture(self._display)
        return png, (f"Display {self._display}, {self._view.width} by "
                     f"{self._view.height}. In front: {self._os.foreground_title()!r}")

    def after(self) -> tuple[bytes, str]:
        """The picture that follows an action."""
        self._sleep(SETTLE_SEC)
        return self.screenshot()

    def windows(self) -> str:
        return "\n".join(self._os.windows()) or "No windows are open."

    # -- acting -------------------------------------------------------------

    def click(self, x, y, button: str = "left", count: int = 1) -> None:
        if button not in ("left", "right", "middle"):
            raise PCError("button is left, right or middle")
        px, py = self._point(x, y)
        self._may_act()
        self._fence(self._os.process_at(px, py))
        self._os.click(px, py, button, max(1, min(3, int(count))))
        self._acted()

    def drag(self, x, y, to_x, to_y) -> None:
        start, end = self._point(x, y), self._point(to_x, to_y)
        self._may_act()
        for p in (start, end):
            self._fence(self._os.process_at(*p))
        self._os.drag(start, end)
        self._acted()

    def scroll(self, x, y, amount) -> None:
        px, py = self._point(x, y)
        self._may_act()
        self._fence(self._os.process_at(px, py))
        self._os.scroll(px, py, max(-30, min(30, int(amount))))
        self._acted()

    def type_text(self, text: str) -> None:
        if not text:
            raise PCError("there was no text to type")
        if len(text) > MAX_TEXT:
            raise PCError(f"at most {MAX_TEXT} characters at a time")
        self._may_type()
        self._os.type_text(text)
        self._acted()

    def press(self, combo: str) -> None:
        codes = parse_keys(combo)
        self._may_type()
        self._os.press(codes)
        self._acted()

    def open_app(self, name: str) -> str:
        self._may_act()
        found, app_id = match_app(name, self._os.apps())
        exe = re.split(r"[\\/]", app_id)[-1]
        self._fence(exe)
        if "windowsterminal" in app_id.lower():
            self._fence("WindowsTerminal.exe")
        self._os.launch_app(app_id)
        self._sleep(2.0)
        self._acted()
        return found

    def open_url(self, url: str) -> None:
        if not re.fullmatch(r"https?://[^\s\"'<>]+", url or "", re.IGNORECASE):
            raise PCError("only a full http or https address can be opened")
        self._may_act()
        self._os.launch_url(url)
        self._sleep(2.0)
        self._acted()

    def focus_window(self, title: str) -> str:
        if not title.strip():
            raise PCError("no window was named")
        self._may_act()
        found = self._os.focus(title)
        if not found:
            raise PCError(f"no open window has {title!r} in its title")
        self._acted()
        return found

    def wait(self, seconds) -> None:
        self._sleep(max(0.0, min(MAX_WAIT_SEC, float(seconds))))


# ── Windows ────────────────────────────────────────────────────────────────

class _Windows:
    def __init__(self):
        import ctypes
        from ctypes import wintypes

        import psutil

        import screen_windows as sw

        self._c, self._w, self._sw, self._psutil = ctypes, wintypes, sw, psutil
        u = self._u = ctypes.WinDLL("user32", use_last_error=True)
        ulong_ptr = ctypes.c_size_t

        class MOUSEINPUT(ctypes.Structure):
            _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG),
                        ("mouseData", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
                        ("time", wintypes.DWORD), ("dwExtraInfo", ulong_ptr)]

        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD),
                        ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD),
                        ("dwExtraInfo", ulong_ptr)]

        class _U(ctypes.Union):
            _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT)]

        class INPUT(ctypes.Structure):
            _anonymous_ = ("u",)
            _fields_ = [("type", wintypes.DWORD), ("u", _U)]

        self._INPUT, self._MOUSE, self._KEY = INPUT, MOUSEINPUT, KEYBDINPUT
        u.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
        u.SendInput.restype = wintypes.UINT
        u.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
        u.WindowFromPoint.argtypes = [wintypes.POINT]
        u.WindowFromPoint.restype = wintypes.HWND
        u.GetForegroundWindow.restype = wintypes.HWND
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.SetForegroundWindow.argtypes = [wintypes.HWND]
        u.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        u.IsIconic.argtypes = [wintypes.HWND]
        self._apps: Optional[list[tuple[str, str]]] = None

    # -- input --------------------------------------------------------------

    def _send(self, events: list) -> None:
        array = (self._INPUT * len(events))(*events)
        if self._u.SendInput(len(events), array, self._c.sizeof(self._INPUT)) != len(events):
            raise PCError("Windows refused the input: that window probably runs as "
                          "administrator. This part is the user's to do")

    def _mouse(self, flags: int, data: int = 0):
        return self._INPUT(type=0, mi=self._MOUSE(
            dwFlags=flags, mouseData=data & 0xFFFFFFFF))

    def _key(self, vk: int = 0, scan: int = 0, flags: int = 0):
        return self._INPUT(type=1, ki=self._KEY(wVk=vk, wScan=scan, dwFlags=flags))

    def _move(self, x: int, y: int) -> None:
        with self._sw._dpi_aware():
            self._u.SetCursorPos(x, y)
        time.sleep(0.05)

    def pointer(self) -> tuple[int, int]:
        p = self._w.POINT()
        with self._sw._dpi_aware():
            self._u.GetCursorPos(self._c.byref(p))
        return p.x, p.y

    def click(self, x, y, button, count) -> None:
        down, up = {"left": (2, 4), "right": (8, 16), "middle": (32, 64)}[button]
        self._move(x, y)
        for _ in range(count):
            self._send([self._mouse(down), self._mouse(up)])
            time.sleep(0.04)

    def drag(self, start, end) -> None:
        self._move(*start)
        self._send([self._mouse(2)])
        try:
            for i in range(1, 13):
                self._move(start[0] + (end[0] - start[0]) * i // 12,
                           start[1] + (end[1] - start[1]) * i // 12)
        finally:
            self._send([self._mouse(4)])      # never leave the button held

    def scroll(self, x, y, amount) -> None:
        self._move(x, y)
        self._send([self._mouse(0x0800, amount * 120)])

    def type_text(self, text: str) -> None:
        # As characters rather than keys, so Hangul needs no input method and
        # the state of the 한/영 key does not matter.
        for ch in text.replace("\r\n", "\n"):
            if ch == "\n":
                events = [self._key(vk=0x0D), self._key(vk=0x0D, flags=2)]
            else:
                raw = ch.encode("utf-16-le")
                units = [int.from_bytes(raw[i:i + 2], "little") for i in range(0, len(raw), 2)]
                events = ([self._key(scan=c, flags=4) for c in units]
                          + [self._key(scan=c, flags=6) for c in units])
            self._send(events)
            time.sleep(0.004)

    # Keys Windows tells apart from the number pad's by this flag.
    _EXTENDED = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E,
                 0x5B, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB3}

    def press(self, codes: list[int]) -> None:
        ext = {c: (1 if c in self._EXTENDED else 0) for c in codes}
        self._send([self._key(vk=c, flags=ext[c]) for c in codes]
                   + [self._key(vk=c, flags=ext[c] | 2) for c in reversed(codes)])

    # -- windows ------------------------------------------------------------

    def _process(self, hwnd) -> str:
        pid = self._w.DWORD()
        self._u.GetWindowThreadProcessId(hwnd, self._c.byref(pid))
        try:
            return self._psutil.Process(pid.value).name()
        except (self._psutil.Error, OSError):
            return ""

    def foreground_process(self) -> str:
        return self._process(self._u.GetForegroundWindow())

    def process_at(self, x: int, y: int) -> str:
        with self._sw._dpi_aware():
            return self._process(self._u.WindowFromPoint(self._w.POINT(x, y)))

    def _title(self, hwnd) -> str:
        buf = self._c.create_unicode_buffer(300)
        self._u.GetWindowTextW(hwnd, buf, 300)
        return buf.value.strip()

    def foreground_title(self) -> str:
        return self._title(self._u.GetForegroundWindow())

    def windows(self) -> list[str]:
        return [f"{w.app}: {w.title}" + (" (front)" if w.frontmost else "")
                for w in self._sw.list_windows()]

    def focus(self, title: str) -> str:
        want, found = title.casefold(), []

        def visit(hwnd, _data):
            if self._sw._is_users_window(hwnd) and want in self._title(hwnd).casefold():
                found.append(hwnd)
                return False
            return True

        callback = self._sw._WNDENUMPROC(visit)
        self._sw._user32.EnumWindows(callback, 0)
        if not found:
            return ""
        hwnd = found[0]
        if self._u.IsIconic(hwnd):
            self._u.ShowWindow(hwnd, 9)
        # Windows only lets the process that had the last input change the
        # foreground window. An unassigned key makes that this one, and unlike
        # the usual Alt tap it does not open anybody's menu bar.
        self._send([self._key(vk=0xE8), self._key(vk=0xE8, flags=2)])
        self._u.SetForegroundWindow(hwnd)
        time.sleep(0.2)
        if self._u.GetForegroundWindow() != hwnd:
            raise PCError("Windows would not bring that window forward; click it instead")
        return self._title(hwnd)

    def capture(self, display: int) -> tuple[bytes, View]:
        from screen import ScreenError
        try:
            shot = self._sw.capture_screen(display)
            with self._sw._dpi_aware():
                rect = self._sw._displays()[display - 1]
        except (ScreenError, IndexError) as e:
            raise PCError(f"could not see display {display}: {e}")
        return shot.png, View(rect, shot.width, shot.height)

    # -- starting things ----------------------------------------------------

    def apps(self) -> list[tuple[str, str]]:
        """Everything in the Start menu, desktop programs and Store apps alike."""
        if self._apps is None:
            script = ("[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
                      "ConvertTo-Json -Compress @(Get-StartApps)")
            try:
                out = subprocess.run(
                    ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                    capture_output=True, timeout=15, stdin=subprocess.DEVNULL,
                    creationflags=0x08000000).stdout
                rows = json.loads(out.decode("utf-8-sig"))
            except (OSError, ValueError, subprocess.TimeoutExpired):
                raise PCError("could not read the Start menu")
            self._apps = [(r["Name"], r["AppID"]) for r in rows]
        return self._apps

    def launch_app(self, app_id: str) -> None:
        subprocess.Popen(["explorer.exe", f"shell:AppsFolder\\{app_id}"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)

    def launch_url(self, url: str) -> None:
        import os
        os.startfile(url)


def windows_controller() -> Controller:
    if sys.platform != "win32":
        raise PCError("PC control only works on Windows")
    import game_watch
    return Controller(_Windows(), game_watch.gaming)
