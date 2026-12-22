"""When the overlay should get out of a game's way."""

import asyncio

import pytest

import game_watch
from game_watch import GameWatch, Window, looks_like_game


def win(hwnd=1, fills=True, caption=False, process="game.exe"):
    return Window(hwnd, fills, caption, process)


@pytest.mark.parametrize("window, expected", [
    (win(), True),
    (win(process=""), True),                 # protected by anti-cheat
    (win(fills=False), False),               # windowed, or on the other monitor
    (win(caption=True), False),              # maximised over a hidden taskbar
    (win(process="chrome.exe"), False),      # a full-screen video
    (win(process="explorer.exe"), False),    # the desktop
    (None, False),
])
def test_what_counts_as_a_game(window, expected):
    assert looks_like_game(window) is expected


def test_a_game_stays_on_while_the_user_clicks_elsewhere_and_ends_with_its_window():
    windows = {1: win(1), 2: win(2, fills=False, process="notepad.exe")}
    front = [2]
    w = GameWatch(lambda: front[0], windows.get)
    assert w.gaming() is False
    front[0] = 1
    assert w.gaming() is True
    front[0] = 2                 # clicked a window on the other monitor
    assert w.gaming() is True
    windows[1] = None            # closed or minimised
    assert w.gaming() is False


def test_endpoint(monkeypatch):
    import server
    monkeypatch.setattr(game_watch, "gaming", lambda: True)
    monkeypatch.setattr(server, "_active_pc_run", lambda: None)
    assert asyncio.run(server.game_state()) == {"gaming": True, "pc_task": False}
    monkeypatch.setattr(server, "_active_pc_run", lambda: {"id": "x"})
    assert asyncio.run(server.game_state())["pc_task"] is True
