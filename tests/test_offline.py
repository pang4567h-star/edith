"""When Claude's limit is spent: ask, switch to the local model, come back."""
import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest

import offline_brain
import server
from local_llm import LocalLLM, LocalLLMError


class Speech:
    def __init__(self):
        self.said = []

    async def say(self, text, priority=None, **k):
        self.said.append(text)

    def begin_turn(self):
        return SimpleNamespace(first_sent_at=None)

    async def end_turn(self, utt):
        pass

    async def wait_for(self, utt, timeout=None):
        pass


class Claude:
    ready, failed = True, False

    def __init__(self):
        self.limited, self.heard = True, []

    async def turn(self, text, **k):
        self.heard.append(text)
        reason = "rate_limited" if self.limited else "result"
        return SimpleNamespace(stop_reason=reason, rate_limit={"resetsAt": 1e10}, text="ok", error=None,
                               first_delta_sec=None, duration_sec=0, context_tokens=0,
                               output_tokens=0, tools=[])


class Local:
    def __init__(self, there=True):
        self.there, self.heard = there, []

    async def available(self):
        return self.there

    async def reply(self, text):
        self.heard.append(text)
        return "로컬: " + text

    def forget(self):
        pass

    async def warm(self):
        self.warmed = True


@pytest.fixture
def edith(monkeypatch):
    sent = []

    async def emit(msg):
        sent.append(msg)

    async def nothing():
        pass
    e = SimpleNamespace(speech=Speech(), claude=Claude(), local=Local(), sent=sent)
    monkeypatch.setattr(server, "speech", e.speech)
    monkeypatch.setattr(server, "brain_instance", e.claude)
    monkeypatch.setattr(server, "_offline", server._Offline(e.local))
    monkeypatch.setattr(server, "_voice_emit", emit)
    monkeypatch.setattr(server, "_maybe_rotate", nothing)
    e.hear = lambda *lines: [asyncio.run(server._handle_utterance(t)) for t in lines]
    return e


def test_asks_then_answers_what_was_waiting(edith):
    edith.hear("오늘 뭐 하지?")
    assert "전환할까요?" in edith.speech.said[-1] and edith.local.heard == []
    edith.hear("응, 전환해 줘")
    assert edith.local.heard == ["오늘 뭐 하지?"]
    assert edith.speech.said[-1] == "로컬: 오늘 뭐 하지?"
    assert {"type": "offline", "on": True} in edith.sent
    edith.hear("고마워")
    assert edith.claude.heard == ["오늘 뭐 하지?"]


def test_no_is_no_until_the_limit_passes(edith):
    edith.hear("안녕", "아니", "그럼 이건?")
    assert "전환할까요" not in edith.speech.said[-1] and edith.local.heard == []
    edith.hear("오프라인으로 전환해 줘")          # his own word still works
    assert edith.local.heard == ["그럼 이건?"]


def test_her_name_or_another_question_is_not_a_yes(edith):
    edith.hear("안녕", "이디스", "내일 날씨는 어때")
    assert not server._offline.on and edith.local.heard == []


def test_comes_back_when_the_limit_resets_and_claude_gets_the_question(edith):
    edith.hear("안녕", "네")
    edith.claude.limited = False
    edith.hear("다시 있어?")
    assert not server._offline.on and edith.claude.heard[-1] == "다시 있어?"
    assert any("풀려서" in s for s in edith.speech.said)


def test_going_back_early_and_a_yes_with_nothing_asked(edith):
    edith.hear("안녕", "네", "클로드로 돌아가")
    assert not server._offline.on
    edith.claude.limited = False
    edith.hear("네")
    assert not server._offline.on and edith.claude.heard[-1] == "네"


def test_without_a_model_only_the_wait_is_said_and_only_once(edith):
    edith.local.there = False
    asyncio.run(server._on_brain_state("rate_limited", {"resets_at": 1e10}))
    edith.hear("안녕")
    assert len(edith.speech.said) == 1 and "기다려야" in edith.speech.said[0]


def _model(content, seen):
    def answer(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})
    return offline_brain.OfflineBrain(LocalLLM(model="m", transport=httpx.MockTransport(answer)))


def test_thinking_is_not_spoken_and_history_is_bounded():
    seen = []
    brain = _model("<think>hmm</think>\n**네**, 있어요.", seen)
    for _ in range(20):
        assert asyncio.run(brain.reply("있어?")) == "네, 있어요."
    assert len(seen[-1]["messages"]) == offline_brain.KEEP_MESSAGES + 2
    assert seen[0]["reasoning_effort"] == "none"
    with pytest.raises(LocalLLMError):
        asyncio.run(_model("<think>never ends", seen).reply("x"))
