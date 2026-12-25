import json
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))


def _client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.asyncio
async def test_sends_balanced_latency_and_assembles_stream():
    import tts
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, content=b"ID3" + b"\x00" * 100)

    async with _client(handler) as c:
        r = await tts.synthesize_chunk("Good evening, sir.", api_key="k", voice_id="v", client=c)
    assert seen["url"] == tts.FISH_TTS_URL
    assert seen["auth"] == "Bearer k"
    assert seen["body"] == {"text": "Good evening, sir.", "reference_id": "v",
                            "format": "mp3", "mp3_bitrate": 128, "latency": "balanced"}
    assert r is not None and r.audio.startswith(b"ID3") and len(r.audio) == 103
    assert r.first_byte_sec >= 0 and r.total_sec >= r.first_byte_sec


@pytest.mark.asyncio
async def test_non_200_returns_none():
    import tts
    async with _client(lambda req: httpx.Response(401, content=b"nope")) as c:
        assert await tts.synthesize_chunk("x", api_key="k", voice_id="v", client=c) is None


@pytest.mark.asyncio
async def test_transport_error_returns_none():
    import tts

    def boom(request):
        raise httpx.ConnectError("down")

    async with _client(boom) as c:
        assert await tts.synthesize_chunk("x", api_key="k", voice_id="v", client=c) is None


@pytest.mark.asyncio
async def test_empty_text_or_missing_key_short_circuits():
    import tts
    calls = []

    async with _client(lambda req: calls.append(1) or httpx.Response(200, content=b"x")) as c:
        assert await tts.synthesize_chunk("   ", api_key="k", voice_id="v", client=c) is None
        assert await tts.synthesize_chunk("hi", api_key="", voice_id="v", client=c) is None
    assert calls == []


def test_the_template_placeholder_is_not_a_usable_key():
    import tts
    assert tts.fish_key_usable("sk-real")
    assert not tts.fish_key_usable("")
    assert not tts.fish_key_usable(None)
    assert not tts.fish_key_usable("  your-fish-audio-api-key-here ")


def _wav(seconds: float, rate: int = 22050) -> bytes:
    import io, wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


def test_wav_length_is_read_from_its_header():
    from speech import wav_seconds, ack_floor_seconds, ACK_FLOOR_FACTOR
    assert abs(wav_seconds(_wav(2.0)) - 2.0) < 1e-6
    assert abs(ack_floor_seconds(_wav(2.0)) - 2.0 * ACK_FLOOR_FACTOR) < 1e-6
    assert wav_seconds(b"ID3" + b"\x00" * 100) == 0.0
    assert wav_seconds(b"RIFF\x00\x00\x00\x00WAVE") == 0.0     # no chunks: no floor
    assert wav_seconds(None) == 0.0


@pytest.mark.asyncio
@pytest.mark.skipif(sys.platform != "win32", reason="System.Speech is Windows-only")
async def test_windows_speech_returns_wav_and_survives_its_worker_dying():
    import tts
    from speech import wav_seconds
    w = tts.WindowsSpeech()
    try:
        r = await w.synthesize("Good evening, sir. Café — 100%.")
        assert r is not None and r.audio[:4] == b"RIFF" and wav_seconds(r.audio) > 0.5
        assert await w.synthesize("   ") is None
        w._proc.kill()
        await w._proc.wait()
        r = await w.synthesize("Back again.")
        assert r is not None and r.audio[:4] == b"RIFF"
    finally:
        await w.close()


# ── the voice made on this PC ────────────────────────────────────────────────

_FAKE_WORKER = '''
import base64, sys, time
print("READY", flush=True)
for line in sys.stdin.buffer:
    speed, b64 = line.split()
    text = base64.b64decode(b64).decode("utf-8")
    if text == "slow":
        time.sleep(0.4)
    if text == "bad":
        print("ERR no", flush=True)
    else:
        print(base64.b64encode(f"{speed.decode()}|{text}".encode()).decode(), flush=True)
'''


@pytest.fixture
def qwen(monkeypatch, tmp_path):
    """QwenSpeech with its model swapped for an echo, run by this Python."""
    import tts
    monkeypatch.setenv("EDITH_DATA_DIR", str(tmp_path))
    (tmp_path / "qwen_voice.py").write_text(_FAKE_WORKER, encoding="utf-8")
    monkeypatch.setattr(tts, "_HERE", tmp_path)
    monkeypatch.setattr(tts, "QWEN_PYTHON", Path(sys.executable))
    return tts.QwenSpeech()


@pytest.mark.asyncio
async def test_qwen_speaks_only_once_loaded(qwen):
    assert await qwen.synthesize("안녕") is None and not qwen.ready
    try:
        assert await qwen.load() and qwen.ready
        assert (await qwen.synthesize("안녕", speed=1.25)).audio == "1.250|안녕".encode()
        assert await qwen.synthesize("bad") is None
        assert qwen.ready, "one bad sentence must not cost a reload"
    finally:
        await qwen.close()
    assert not qwen.ready


@pytest.mark.asyncio
async def test_a_cancelled_sentence_is_never_heard_in_place_of_the_next(qwen):
    import asyncio
    try:
        await qwen.load()
        cut_off = asyncio.create_task(qwen.synthesize("slow"))
        await asyncio.sleep(0.1)
        cut_off.cancel()
        assert (await qwen.synthesize("next")).audio == b"1.000|next"
    finally:
        await qwen.close()


@pytest.mark.asyncio
async def test_the_worker_is_not_given_the_keys(qwen, monkeypatch):
    import tts
    monkeypatch.setenv("FISH_API_KEY", "sk-secret")
    seen = {}

    async def spawn(*args, env, **kw):
        seen.update(env)
        raise OSError("enough")

    monkeypatch.setattr(tts.asyncio, "create_subprocess_exec", spawn)
    assert not await qwen.load()
    assert "FISH_API_KEY" not in seen and seen["HF_HUB_OFFLINE"] == "1"


@pytest.mark.asyncio
async def test_a_failing_qwen_voice_falls_back(monkeypatch):
    import server

    class Dead:
        ready = True

        async def synthesize(self, text, speed=1.0):
            return None

    async def windows(text):
        return b"windows"

    monkeypatch.setattr(server, "_qwen_speech", Dead())
    monkeypatch.setattr(server, "FISH_API_KEY", "")
    monkeypatch.setattr(server, "_windows_fallback_ok", lambda: True)
    monkeypatch.setattr(server, "_synth_windows", windows)
    assert server.voice_backend() == "qwen"
    assert await server._synth_for_speech("안녕") == b"windows"


def test_a_game_or_the_offline_model_gets_the_graphics_card(monkeypatch):
    import server
    monkeypatch.setattr(server.tts, "qwen_available", lambda: True)
    monkeypatch.setattr(server.game_watch, "gaming", lambda: False)
    assert server._qwen_wanted()
    monkeypatch.setattr(server._offline, "on", True)
    assert not server._qwen_wanted()
    monkeypatch.setattr(server._offline, "on", False)
    monkeypatch.setattr(server.game_watch, "gaming", lambda: True)
    assert not server._qwen_wanted()


@pytest.mark.parametrize("speed", [0.5, 0.85, 1.25, 2.0])
def test_changing_the_speed_keeps_the_pitch_and_the_loudness(speed):
    np = pytest.importorskip("numpy")
    from qwen_voice import change_speed
    rate = 24000
    wav = (0.5 * np.sin(2 * np.pi * 200 * np.arange(rate * 2) / rate)).astype(np.float32)
    out = change_speed(wav, speed, rate)
    assert abs(len(out) / rate - 2 / speed) < 0.01
    body = out[rate // 10:-rate // 10]
    peak = np.argmax(np.abs(np.fft.rfft(body))) * rate / len(body)
    assert abs(peak - 200) < 3
    assert abs(np.sqrt(np.mean(body ** 2)) - 0.3535) < 0.02
