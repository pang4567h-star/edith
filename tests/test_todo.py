"""The to-do tool: asks the desktop app, and says plainly how it went."""
import asyncio

import pytest

import edith_mcp
import server


def _ask(monkeypatch, args, reply):
    asked = []

    async def emit(msg):
        asked.append(msg)
        server._todo_answer({"id": "not-this-one", "reply": {"items": []}})
        if reply is not None:
            server._todo_answer({"id": msg["id"], "reply": reply})
    monkeypatch.setattr(server, "_voice_emit", emit)
    monkeypatch.setattr(server, "voice_clients", {object()})
    monkeypatch.setattr(server, "TODO_DEADLINE_SEC", 0.05)
    said = asyncio.run(server.tool_todo(args))
    assert server._todo_waits == {}
    return said, asked


def test_adding_reads_the_list_back(monkeypatch):
    said, asked = _ask(monkeypatch, {"action": "add", "text": " 우유\n사기 "},
                       {"items": [{"text": "숙제"}, {"text": "우유 사기"}]})
    assert asked[0]["action"] == "add" and asked[0]["text"] == "우유 사기"
    assert said.startswith("Added.") and "- 숙제\n- 우유 사기" in said


@pytest.mark.parametrize("reply,word", [
    ({"error": "signed_out"}, "signed in"), ({"error": "edit_unclear"}, "check"),
    ({"error": "<b>"}, "could not be reached"), ("junk", "could not be reached"),
    (None, "too long"), ({"items": []}, "empty")])
def test_trouble_is_said_in_words(monkeypatch, reply, word):
    said, _ = _ask(monkeypatch, {"action": "list"}, reply)
    assert word in said


@pytest.mark.parametrize("args", [{}, {"action": "wipe"}, {"action": "add"}, {"action": "done", "text": " "}])
def test_a_half_request_never_reaches_the_note(monkeypatch, args):
    said, asked = _ask(monkeypatch, args, {"items": []})
    assert asked == [] and "didn't work" in said


def test_only_when_the_user_asks_and_with_time_to_finish():
    assert "todo" in server.ACTING_TOOLS and "todo" in server.TAINTING_TOOLS
    assert edith_mcp.SLOW_TOOLS["todo"] > server.TODO_DEADLINE_SEC
