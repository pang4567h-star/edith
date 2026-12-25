"""Called by name, EDITH opens the full screen; told to, she shrinks again."""
import asyncio

import pytest

import server
from tests.test_voice_ws import client, _drain_until  # noqa: F401


@pytest.mark.parametrize("text", ["이디스", "이디스.", "이디스야", "이디스, 오늘 날씨 어때?", "에디스 메모장 열어줘",
                                  "안녕, 이디스!", "Hey Edith", "헤이 이디스 뭐해", "헤이이디스", "해이 이디스",
                                  "이디스 하이디", "헤이디스", "헤이 이리스", "HADES", "테이 이디스", "히디스"])
def test_a_call_by_name_is_a_summon(text):
    assert server._is_summon(text)


@pytest.mark.parametrize("text", ["", "이디스가 뭐야?", "이디스는 영화에 나와", "오늘 날씨 어때?", "그 이디스 말이야", "헤이 이디스가 뭐야",
                                  "edithing a file", "안녕하세요 반가워요",
                                  "헤이리스트 보여줘", "하데스 게임 켜줘", "hades 2 언제 나와", "디스크 용량 알려줘"])
def test_talking_about_the_name_is_not(text):
    assert not server._is_summon(text)


@pytest.mark.parametrize("text", ["이디스 작게 해줘", "헤이 이디스 작게 해줘", "이제 들어가", "오버레이로 가", "작아져", "화면 닫아줘",
                                  "쉐도우", "쇠도우", "이 디스 쉐이 도", "이 디스 오버이 로드로와", "우버레이로 돌아가", "오버데이로 돌아가."])
def test_going_back_to_the_overlay(text):
    assert server._is_dismiss_command(text)


@pytest.mark.parametrize("text", ["폰트를 작게 해줘", "그 방에 들어가도 돼?", "이디스", "오버레이가 뭐야?", "효도", "새 도구 찾아줘", "셧다운"])
def test_a_request_that_only_mentions_it(text):
    assert not server._is_dismiss_command(text)


def test_the_page_is_told(client):  # noqa: F811
    c, _ = client
    with c.websocket_connect("/ws/voice") as ws:
        ws.send_json({"type": "transcript", "isFinal": True, "text": "이디스, 오늘 뭐 할까?"})
        seen = _drain_until(ws, lambda m: m["type"] == "audio", limit=20)
        kinds = [m["type"] for m in seen]
        assert kinds.index("said") < kinds.index("summon") < kinds.index("audio")
        assert {"type": "said", "text": "이디스, 오늘 뭐 할까?"} in seen


def test_shrinking_costs_no_brain_turn(client):  # noqa: F811
    c, srv = client
    with c.websocket_connect("/ws/voice") as ws:
        ws.send_json({"type": "transcript", "isFinal": True, "text": "이제 들어가"})
        _drain_until(ws, lambda m: m["type"] == "dismiss")
        assert srv.brain_instance.turns == []


@pytest.mark.parametrize("fails", [False, True])
def test_a_look_at_the_screen_moves_edith_out_of_the_picture(monkeypatch, fails):
    order = []

    async def emit(msg):
        order.append(msg["on"])

    async def capture(display=None):
        order.append("shot")
        if fails:
            raise RuntimeError("no")
        return type("Shot", (), {"width": 1, "height": 1, "png": b"x"})()

    monkeypatch.setattr(server, "_voice_emit", emit)
    monkeypatch.setattr(server, "voice_clients", {object()})
    monkeypatch.setattr(server, "STEP_ASIDE_SEC", 0)
    monkeypatch.setattr(server.screen, "capture_screen", capture)
    asyncio.run(server.tool_look_at_screen({}))
    assert order == [True, "shot", False]
