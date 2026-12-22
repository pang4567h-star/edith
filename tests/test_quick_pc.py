"""Immediate PC commands and work mode, on a pretend PC."""
import asyncio

import pytest

import quick_pc
import server


@pytest.fixture
def pc(monkeypatch):
    state = {"volume": 60, "muted": False, "playing": False, "opened": [], "keys": [], "said": [], "sent": []}

    def toggle(name):
        state["keys"].append(name)
        if name == "playpause":
            state["playing"] = not state["playing"]
    monkeypatch.setattr(quick_pc, "get_volume", lambda: state["volume"])
    monkeypatch.setattr(quick_pc, "set_volume",
                        lambda v: state.update(volume=max(0, min(100, v))) or state["volume"])
    monkeypatch.setattr(quick_pc, "set_mute", lambda on: state.update(muted=on))
    monkeypatch.setattr(quick_pc, "sounding", lambda *a: state["playing"])
    monkeypatch.setattr(quick_pc, "media_key", toggle)
    monkeypatch.setattr(quick_pc, "open_app", lambda n: state["opened"].append(n) or n)
    monkeypatch.setattr(server.game_watch, "gaming", lambda: state.get("game", False))
    monkeypatch.setattr(server, "_work", {"on": False, "volume": None, "music": False})

    async def emit(msg):
        state["sent"].append(msg)

    class Speech:
        async def say(self, text, *a, **k):
            state["said"].append(text)
    monkeypatch.setattr(server, "_voice_emit", emit)
    monkeypatch.setattr(server, "speech", Speech())
    return state


def ask(action, value=None):
    return asyncio.run(server.tool_quick_pc({"action": action, "value": value}))


def test_volume(pc):
    assert "30" in ask("volume", "30") and pc["volume"] == 30
    ask("volume_down")
    assert pc["volume"] == 15
    for bad in ("loud", None, "nan", "900", "-1"):
        assert "didn't work" in ask("volume", bad)
    assert pc["volume"] == 15


def test_play_does_not_pause_what_is_playing(pc):
    ask("play")
    ask("play")
    assert pc["playing"] and pc["keys"] == ["playpause"]
    ask("pause")
    assert not pc["playing"]


def test_open_but_not_over_a_game(pc):
    ask("open", "계산기")
    pc["game"] = True
    assert "game" in ask("open", "메모장")
    assert pc["opened"] == ["계산기"] and "didn't work" in ask("format")


def test_only_the_user_can_ask():
    assert "quick_pc" in server.ACTING_TOOLS


def test_work_mode_puts_everything_back(pc):
    asyncio.run(server._work_mode(True))
    assert pc["volume"] == server.WORK_VOLUME and pc["playing"]
    asyncio.run(server._work_mode(True))
    asyncio.run(server._work_mode(False))
    assert pc["volume"] == 60 and not pc["playing"]
    assert [m["on"] for m in pc["sent"]] == [True, False]


def test_work_mode_leaves_his_own_music_on(pc):
    pc["playing"] = True
    asyncio.run(server._work_mode(True))
    asyncio.run(server._work_mode(False))
    assert pc["playing"]


@pytest.mark.parametrize("text,on", [("작업 시작하자", True), ("헤이 이디스, 작업 시작하자", True), ("집중 모드 켜 줘", True),
                                     ("작업 끝내자", False), ("집중 모드 꺼줘", False), ("작업 멈춰", None),
                                     ("작업 시작하자마자 끝났어", None), ("집중 모드가 뭐야", None)])
def test_the_words(text, on):
    assert server._work_command(text) is on
