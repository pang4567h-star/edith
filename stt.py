"""
stt.py — local speech recognition with faster-whisper.

Replaces the browser's Web Speech API, which only exists in Google Chrome, so
EDITH can run in its own app window. The page records one utterance at a time
(16 kHz mono PCM, cut by a simple voice-activity detector) and sends it here;
this turns it into text on the GPU when there is one, otherwise on the CPU.

The model loads once, in the background, the first time it is needed (or at
startup via `warm_up`). Everything heavy runs in a worker thread so the event
loop never blocks.

Settings (all optional, in .env):
  EDITH_STT_MODEL     model name (default "large-v3-turbo"; "small" is lighter)
  EDITH_STT_LANGUAGE  language code (default "ko"; "" lets Whisper detect it)
  EDITH_STT_DEVICE    "auto" (default), "cuda" or "cpu"
"""
from __future__ import annotations

import asyncio
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import Optional

log = logging.getLogger("edith.stt")

SAMPLE_RATE = 16000
# Whisper does not know the name: "헤이 이디스" came back as "HADES" and "헤이
# 이리스". Only the name is hinted; a longer list of command words was slower and
# leaked into other sentences.
NAME_HINT = "헤이 이디스"
_MODEL_DIR = Path(__file__).parent / "data" / "models"

_model = None
_model_desc = ""
_lock = threading.Lock()
_load_error: Optional[str] = None


def _add_cuda_dll_dirs() -> None:
    """pip's nvidia-* wheels put their DLLs where Windows will not look."""
    if sys.platform != "win32":
        return
    try:
        import nvidia  # type: ignore
    except ImportError:
        return
    for base in getattr(nvidia, "__path__", []):
        for sub in ("cublas", "cudnn", "cuda_nvrtc"):
            d = Path(base) / sub / "bin"
            if d.is_dir():
                os.add_dll_directory(str(d))
                os.environ["PATH"] = str(d) + os.pathsep + os.environ.get("PATH", "")


def _settings() -> tuple[str, Optional[str], str]:
    model = os.getenv("EDITH_STT_MODEL", "large-v3-turbo").strip() or "large-v3-turbo"
    lang = os.getenv("EDITH_STT_LANGUAGE", "ko").strip() or None
    device = os.getenv("EDITH_STT_DEVICE", "auto").strip().lower() or "auto"
    return model, lang, device


def _load():
    """Load the model once. GPU first (float16), CPU (int8) if that fails."""
    global _model, _model_desc, _load_error
    with _lock:
        if _model is not None:
            return _model
        from faster_whisper import WhisperModel
        name, _, device = _settings()
        _MODEL_DIR.mkdir(parents=True, exist_ok=True)
        tries = []
        if device in ("auto", "cuda"):
            tries.append(("cuda", "float16"))
        if device in ("auto", "cpu"):
            tries.append(("cpu", "int8"))
        last = None
        for dev, ctype in tries:
            try:
                if dev == "cuda":
                    _add_cuda_dll_dirs()
                t0 = time.monotonic()
                m = WhisperModel(name, device=dev, compute_type=ctype, download_root=str(_MODEL_DIR))
                # A tiny dry run: a GPU that loads but cannot compute fails here, not mid-sentence.
                import numpy as np
                list(m.transcribe(np.zeros(SAMPLE_RATE // 2, dtype=np.float32), language="en")[0])
                _model, _model_desc = m, f"{name} on {dev} ({ctype})"
                _load_error = None
                log.info(f"speech recognition ready: {_model_desc} in {time.monotonic() - t0:.1f}s")
                return _model
            except Exception as e:  # noqa: BLE001 -- any failure means: try the next device
                last = e
                log.warning(f"speech recognition could not start on {dev}: {e}")
        _load_error = str(last)
        raise RuntimeError(f"speech recognition unavailable: {last}")


def describe() -> str:
    return _model_desc or ("not loaded" if _load_error is None else f"failed: {_load_error}")


async def warm_up() -> None:
    """Load the model in the background so the first sentence is not slow."""
    try:
        await asyncio.to_thread(_load)
    except Exception as e:  # noqa: BLE001
        log.error(f"speech recognition warm-up failed: {e}")


def _transcribe_sync(pcm16: bytes) -> str:
    import numpy as np
    model = _load()
    _, lang, _ = _settings()
    audio = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32768.0
    if audio.size < SAMPLE_RATE // 4:          # under a quarter second: a click, not speech
        return ""
    segments, _info = model.transcribe(
        audio,
        language=lang,
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
        no_speech_threshold=0.6,
        hotwords=NAME_HINT,
    )
    text = " ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.8).strip()
    return _drop_hallucination(text)


# Whisper invents these from silence and room noise, especially in Korean.
_HALLUCINATIONS = (
    "시청해 주셔서 감사합니다", "시청해주셔서 감사합니다", "구독과 좋아요", "구독 좋아요",
    "다음 영상에서 만나요", "MBC 뉴스", "자막 제공",
)


def _drop_hallucination(text: str) -> str:
    t = text.strip()
    if not t:
        return ""
    if any(h in t for h in _HALLUCINATIONS) and len(t) < 30:
        return ""
    return t


async def transcribe(pcm16: bytes) -> str:
    """16 kHz mono signed 16-bit little-endian PCM in, text out ("" for nothing)."""
    t0 = time.monotonic()
    text = await asyncio.to_thread(_transcribe_sync, pcm16)
    secs = len(pcm16) / 2 / SAMPLE_RATE
    log.info(f"stt: {secs:.1f}s of audio -> {len(text)} chars in {time.monotonic() - t0:.2f}s")
    return text
