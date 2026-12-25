"""The holo desk: the webcam reaches the brain, and only sane models reach the page."""
import asyncio
import base64

import pytest

import holo
import server
from tests.test_voice_ws import client, _drain_until  # noqa: F401

JPEG = b"\xff\xd8\xff\xe0fake"


def test_card_and_model_are_bounded():
    c = holo.card({"name": " 컵\n라면 ", "box": [-1, 0.1, 0.5, 9]})
    assert c == {"name": "컵 라면", "detail": "", "box": [0, 0.1, 0.5, 1], "search": False}
    m = holo.model({"name": "x", "parts": [{"shape": "sphere", "size": [1e9], "opacity": 0}]})
    assert m["parts"] == [{"shape": "sphere", "size": [1000.0], "position": [0, 0, 0],
                           "rotation": [0, 0, 0], "colour": "#c8d8e0", "opacity": 0.05}]


@pytest.mark.parametrize("bad", [
    {}, {"name": "x"}, {"name": "x", "parts": []}, {"name": "x", "parts": ["cup"]},
    {"name": "x", "parts": [{"shape": "blob", "size": [1]}]},
    {"name": "x", "parts": [{"shape": "box", "size": [1, 2]}]},
    {"name": "x", "parts": [{"shape": "sphere", "size": [float("nan")]}]},
    {"name": "x", "parts": [{"shape": "sphere", "size": [1], "color": "red;}"}]},
    {"name": "x", "parts": [{"shape": "sphere", "size": [1]}] * 41},
])
def test_a_bad_model_is_refused(bad):
    with pytest.raises(ValueError):
        holo.model(bad)


@pytest.mark.parametrize("text,action", [
    ("홀로데스크 열어줘", "open"), ("이디스, 홀로데스크 켜줘.", "open"), ("홀로데스크 꺼줘", "close"),
    ("홀로데스크가 뭐야?", None), ("홀로데스크 열어서 스캔해줘", None)])
def test_opening_by_voice(text, action):
    assert server._holo_command(text) == action


def _answer(monkeypatch, reply):
    async def emit(msg):
        if msg["type"] == "camera_shot":
            server._camera_answer({"id": "someone-else", "data": base64.b64encode(JPEG).decode()})
            if reply is not None:
                server._camera_answer({"id": msg["id"], "data": reply})
    monkeypatch.setattr(server, "_voice_emit", emit)
    monkeypatch.setattr(server, "voice_clients", {object()})
    monkeypatch.setattr(server, "CAMERA_DEADLINE_SEC", 0.05)
    out = asyncio.run(server.tool_look_at_camera({}))
    assert server._camera_waits == {}
    return out


def test_a_frame_comes_back_as_a_picture(monkeypatch):
    out = _answer(monkeypatch, base64.b64encode(JPEG).decode())
    assert (out.png, out.mime) == (JPEG, "image/jpeg")


@pytest.mark.parametrize("reply", [None, "", "%%%", base64.b64encode(b"<html>").decode()])
def test_no_camera_is_said_in_words(monkeypatch, reply):
    assert "camera" in _answer(monkeypatch, reply)


def test_the_camera_needs_the_user_asking():
    assert {"holodesk", "look_at_camera"} <= server.ACTING_TOOLS
    assert "look_at_camera" in server.TAINTING_TOOLS


def test_the_desk_opens_without_a_brain_turn(client):  # noqa: F811
    c, srv = client
    with c.websocket_connect("/ws/voice") as ws:
        ws.send_json({"type": "transcript", "isFinal": True, "text": "홀로데스크 열어줘"})
        seen = _drain_until(ws, lambda m: m["type"] == "audio", limit=20)
        assert {"type": "holo", "action": "open"} in seen
        assert srv.brain_instance.turns == []


def test_an_article_is_bounded_and_needs_text():
    a = holo.article({"title": " 춘식이\n케이스 ", "text": ["하나", "", "둘"] + ["x" * 900] * 9,
                      "facts": "제조사: 카카오", "sources": ["나무위키"] * 9})
    assert a["title"] == "춘식이 케이스" and a["text"][:2] == ["하나", "둘"]
    assert len(a["text"]) <= holo.MAX_PARAGRAPHS and max(map(len, a["text"])) <= 600
    assert a["facts"] == ["제조사: 카카오"] and len(a["sources"]) == 4
    for bad in ({"text": ["a"]}, {"title": "a"}, {"title": "a", "text": [" "]}):
        with pytest.raises(ValueError):
            holo.article(bad)


def test_a_card_says_whether_a_search_follows():
    assert holo.card({"name": "컵", "search": True})["search"] is True
    assert holo.card({"name": "컵", "search": "yes"})["search"] is False
