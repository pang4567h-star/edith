"""EDITH's own window by voice: hand control, the panels, big and small."""
import asyncio

import pytest

import server

HEARD = server.apply_speech_corrections


@pytest.mark.parametrize("text,actions", [
    ("손동작 켜 줘", ["hands_on"]), ("헤이 이디스, 손동작 켜줘", ["hands_on"]), ("제스처 시작", ["hands_on"]),
    ("손동작 꺼줘", ["hands_off"]), ("핸드컨트롤 꺼", ["hands_off"]), ("핸드 컨트롤 꺼 줘", ["hands_off"]),
    # said to her live, and refused
    ("송동작 꺼주고 원래대로 돌려", ["hands_off", "panels_reset"]),
    ("핸드 컨트롤 끄고 패널 기본 위치로 되돌려", ["hands_off", "panels_reset"]),
    ("손동작 커줘", ["hands_toggle"]), ("손동자 터져", ["hands_toggle"]), ("핸드 컨트롤 퍼져", ["hands_toggle"]),
    ("패널 제자리로", ["panels_reset"]), ("패널 위치 초기화해 줘", ["panels_reset"]),
    ("큰 화면으로 와", ["full"]), ("헤이 이디스 큰 화면으로 와와", ["full"]), ("전체 화면으로 바꿔 줘", ["full"]),
    ("손동작이 뭐야", []), ("손동작 켜는 법 알려줘", []), ("화면 켜줘", []), ("유튜브 전체 화면으로 해줘", [])])
def test_the_words(text, actions):
    assert server._window_command(HEARD(text)) == actions


@pytest.mark.parametrize("text", ["헤이디스", "헤이 디스", "Hey, it is... 큰 화면으로", "이 디스 할 일 알려줘", "헤이, 이 디스", "HADES", "네, 이디스", "헤이 이리스", "이리스"])
def test_her_name_as_the_recogniser_writes_it(text):
    assert server._is_summon(HEARD(text))


@pytest.mark.parametrize("text", ["이 디스크 용량 알려줘", "이 디스플레이 뭐야", "it is raining", "헤이디스크", "아이리스 드라마 틀어줘", "이리스 꽃 알려줘"])
def test_words_that_only_look_like_it(text):
    assert HEARD(text) == text and not server._is_summon(text)


def test_overlay_by_coming_or_going():
    assert server._is_dismiss_command("오버레이로 와")


def test_the_brain_can_do_it_too(monkeypatch):
    sent = []

    async def emit(msg):
        sent.append(msg)
    monkeypatch.setattr(server, "_voice_emit", emit)
    monkeypatch.setattr(server, "voice_clients", {object()})
    for action in server._WINDOW_MESSAGES:
        assert asyncio.run(server.tool_edith_window({"action": action})) == "Done."
    assert {"type": "hands", "action": "off"} in sent and {"type": "dismiss"} in sent
    assert "didn't work" in asyncio.run(server.tool_edith_window({"action": "quit"}))
    assert "edith_window" in server.ACTING_TOOLS


@pytest.mark.parametrize("text", ["이디스 쉐도우", "이디스 섀도우", "헤이 이디스 쉐도우", "Edith shadow", "이디스 쉐도우 모드로"])
def test_shadow_goes_back_to_the_overlay_and_never_off(text):
    text = HEARD(text)
    assert server._is_dismiss_command(text) and not server._is_shutdown_command(text)


def test_a_sentence_about_a_shadow_is_not_the_command():
    assert not server._is_dismiss_command("쉐도우 복싱 영상 찾아줘")


def test_the_brain_can_turn_her_off(monkeypatch):
    done = []

    async def bye():
        done.append(1)
    monkeypatch.setattr(server, "_voice_shutdown", bye)

    async def go():
        out = await server.tool_edith_window({"action": "shutdown"})
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return out
    assert "Write nothing more" in asyncio.run(go()) and done == [1]
