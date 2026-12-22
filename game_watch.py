"""Is a game filling the main monitor right now? (Windows only.)

The desktop overlay moves to the second monitor while one is. Windows has no
"this is a game" flag, so this is a judgement: the foreground window covers
the whole primary monitor, has no title bar, and is not one of the programs
that also do that (browsers, video players, slide shows).

A game stays "on" after the user clicks over to the other monitor, until its
window closes, is minimised, or stops filling the screen. Otherwise every
glance at a chat window would send the overlay back on top of the game.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from typing import Callable, Optional

NOT_GAMES = frozenset({
    # the shell itself
    "explorer.exe", "lockapp.exe", "searchhost.exe", "shellexperiencehost.exe",
    "startmenuexperiencehost.exe", "textinputhost.exe", "applicationframehost.exe",
    # browsers, and EDITH's own window
    "chrome.exe", "msedge.exe", "firefox.exe", "whale.exe", "brave.exe",
    "opera.exe", "vivaldi.exe", "electron.exe",
    # video, meetings, slides, remote desktops
    "vlc.exe", "mpc-hc64.exe", "potplayermini64.exe", "potplayermini.exe",
    "potplayer64.exe", "potplayer.exe", "powerpnt.exe", "zoom.exe",
    "ms-teams.exe", "discord.exe", "obs64.exe", "mstsc.exe",
    # editors people run full screen
    "claude.exe", "code.exe", "windowsterminal.exe",
})


@dataclass(frozen=True)
class Window:
    hwnd: int
    fills_primary: bool      # covers the whole primary monitor, taskbar too
    has_caption: bool
    process: str             # lower-case exe name; "" when it cannot be read


def looks_like_game(w: Optional[Window]) -> bool:
    # An unreadable name counts as a game: anti-cheat protects its process
    # from being asked, and ordinary programs do not.
    return bool(w and w.fills_primary and not w.has_caption and w.process not in NOT_GAMES)


class GameWatch:
    def __init__(self, foreground: Callable[[], int], inspect: Callable[[int], Optional[Window]]):
        self._foreground = foreground
        self._inspect = inspect      # None for a closed or minimised window
        self._game: Optional[int] = None

    def gaming(self) -> bool:
        if self._game is not None:
            if looks_like_game(self._inspect(self._game)):
                return True
            self._game = None
        hwnd = self._foreground()
        if hwnd and looks_like_game(self._inspect(hwnd)):
            self._game = hwnd
        return self._game is not None


def _windows_watch() -> GameWatch:
    import ctypes
    from ctypes import wintypes

    import psutil

    user32 = ctypes.WinDLL("user32")
    user32.GetForegroundWindow.restype = wintypes.HWND
    for name in ("IsWindow", "IsIconic", "IsWindowVisible"):
        getattr(user32, name).argtypes = [wintypes.HWND]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]

    GWL_STYLE, WS_CAPTION = -16, 0x00C00000

    def inspect(hwnd: int) -> Optional[Window]:
        if not user32.IsWindow(hwnd) or user32.IsIconic(hwnd) or not user32.IsWindowVisible(hwnd):
            return None
        r = wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(r)):
            return None
        # The primary monitor always starts at 0,0; metrics 0 and 1 are its size.
        fills = (r.left <= 0 and r.top <= 0 and r.right >= user32.GetSystemMetrics(0)
                 and r.bottom >= user32.GetSystemMetrics(1))
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        try:
            process = psutil.Process(pid.value).name().lower()
        except (psutil.Error, OSError):
            process = ""
        caption = (user32.GetWindowLongW(hwnd, GWL_STYLE) & WS_CAPTION) == WS_CAPTION
        return Window(hwnd, fills, caption, process)

    return GameWatch(lambda: user32.GetForegroundWindow() or 0, inspect)


_watch: Optional[GameWatch] = None


def gaming() -> bool:
    global _watch
    if sys.platform != "win32":
        return False
    if _watch is None:
        _watch = _windows_watch()
    return _watch.gaming()
