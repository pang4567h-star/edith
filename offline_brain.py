"""EDITH's stand-in while Claude's usage limit is spent: a model on this PC.

It only talks. It has no tools, no files, no screen and no memory beyond the
last few exchanges, and is told so, because a small model will otherwise claim
to have done what it was asked. Off unless `EDITH_OFFLINE_MODEL` names a model
that the local server (Ollama by default, `EDITH_LOCAL_LLM_URL`) offers.

server.py owns when it is used: the user is always asked first.
"""

from __future__ import annotations

import asyncio
import os
import re
import subprocess
from datetime import datetime
from pathlib import Path

from local_llm import LocalLLM, LocalLLMError

KEEP_MESSAGES = 12
REPLY_TIMEOUT_SEC = 180.0         # the first reply also loads the model, 90 s off a cold disk
MAX_REPLY_CHARS = 600
_THINK_RE = re.compile(r"<think>.*?(?:</think>|$)", re.DOTALL)
_WEEKDAYS = "월화수목금토일"

PERSONA = """당신은 이디스(E.D.I.T.H), 침착하고 정확한 음성 비서입니다.
지금은 Claude 사용 한도가 다 되어, 사용자의 PC에서 도는 오프라인 모델로 대신 답하고 있습니다.
- 항상 자연스러운 한국어 존댓말(해요체)로, 한두 문장으로 짧게 답하세요. 소리 내어 읽히므로 목록, 기호, 이모지, 코드는 쓰지 마세요.
- 지금은 대화만 할 수 있습니다. PC 조작, 할 일 메모, 카메라, 화면 보기, 인터넷 검색, 코딩 작업은 할 수 없습니다. 부탁받으면 지금은 할 수 없다고 말하고, 한 척하지 마세요.
- 최신 소식이나 확실하지 않은 것은 모른다고 말하세요.
현재 시각: {now}"""


def _now() -> str:
    t = datetime.now()
    return f"{t.year}년 {t.month}월 {t.day}일 {_WEEKDAYS[t.weekday()]}요일 {t.hour}시 {t.minute}분"


class OfflineBrain:
    def __init__(self, llm: LocalLLM):
        self.llm = llm
        self._said: list[dict] = []

    @classmethod
    def from_env(cls) -> "OfflineBrain":
        llm = LocalLLM.from_env()
        llm.model = (os.getenv("EDITH_OFFLINE_MODEL") or "").strip()
        llm.timeout = REPLY_TIMEOUT_SEC
        return cls(llm)

    async def available(self) -> bool:
        """Whether the model is there to be used, starting Ollama if it is off."""
        if not self.llm.enabled:
            return False
        if await self._present():
            return True
        if not _start_ollama(self.llm.base_url):
            return False
        for _ in range(10):
            await asyncio.sleep(0.5)
            if await self._present():
                return True
        return False

    async def _present(self) -> bool:
        try:
            health = await asyncio.wait_for(self.llm.health(), 3.0)
        except asyncio.TimeoutError:
            return False
        return bool(health.get("ok") and health.get("model_present"))

    async def reply(self, text: str) -> str:
        """The answer to one utterance. Raises LocalLLMError."""
        asked = {"role": "user", "content": text}
        raw = await self.llm.chat(
            [{"role": "system", "content": PERSONA.format(now=_now())}, *self._said, asked],
            temperature=0.4, max_tokens=400, reasoning_effort="none")
        answer = " ".join(_THINK_RE.sub("", raw).replace("*", "").split())[:MAX_REPLY_CHARS]
        if not answer:
            raise LocalLLMError("the local model replied with nothing")
        self._said = [*self._said, asked, {"role": "assistant", "content": answer}][-KEEP_MESSAGES:]
        return answer

    async def warm(self) -> None:
        """Load the model before it is spoken to."""
        try:
            await self.llm.chat([{"role": "user", "content": "네"}], max_tokens=1,
                                reasoning_effort="none")
        except LocalLLMError:
            pass                  # the first reply will say so

    def forget(self) -> None:
        self._said.clear()


def _start_ollama(base_url: str) -> bool:
    """Start Ollama's own server if it is installed here and is what we use."""
    exe = Path(os.getenv("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe"
    if os.name != "nt" or "127.0.0.1:11434" not in base_url or not exe.is_file():
        return False
    try:
        subprocess.Popen([str(exe), "serve"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=subprocess.CREATE_NO_WINDOW)
    except OSError:
        return False
    return True
