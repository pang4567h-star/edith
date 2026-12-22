"""Volume, speed and pitch: kept, bounded, and handed to both engines."""
import asyncio
import json

import httpx
import pytest

import tts
import voice_settings as vs


@pytest.fixture(autouse=True)
def data(monkeypatch, tmp_path):
    monkeypatch.setenv("EDITH_DATA_DIR", str(tmp_path))
    return tmp_path


def test_set_change_by_clamp_and_keep():
    assert vs.load() == vs.DEFAULTS
    assert vs.change({"speed": 120})["speed"] == 120
    assert vs.change({"speed": "-15", "volume": "+500"}) == {"volume": 150, "speed": 105, "pitch": 100}
    assert vs.load()["speed"] == 105
    assert vs.change({"pitch": "10"})["pitch"] == 80


@pytest.mark.parametrize("bad", [{"speed": "fast"}, {"speed": ""}, {"nope": 1}, {"speed": 1.5},
                                 {"speed": None}, {"speed": True}])
def test_nonsense_is_refused_and_nothing_is_saved(bad):
    with pytest.raises(ValueError):
        vs.change({"volume": 50, **bad})
    assert vs.load() == vs.DEFAULTS


@pytest.mark.parametrize("text", ["", "[]", "not json", '{"speed": "x", "volume": 9999}'])
def test_a_damaged_file_still_loads(data, text):
    (data / "voice.json").write_text(text)
    out = vs.load()
    assert out["speed"] == 100 and 0 <= out["volume"] <= 150


def test_pitch_is_paid_back_in_speed():
    # Played 1.25 times as fast, so it must be spoken that much slower.
    assert vs.synthesis_speed({"volume": 100, "speed": 100, "pitch": 125}) == 0.8
    assert vs.synthesis_speed({"volume": 100, "speed": 200, "pitch": 80}) == 2.0


def test_each_engine_gets_the_speed():
    seen = []

    async def go(speed):
        def answer(request):
            seen.append(json.loads(request.content))
            return httpx.Response(200, content=b"mp3")
        async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as c:
            await tts.synthesize_chunk("x", api_key="k", voice_id="v", client=c, speed=speed)
    asyncio.run(go(1.0))
    asyncio.run(go(1.3))
    assert "prosody" not in seen[0] and seen[1]["prosody"] == {"speed": 1.3}
    assert (tts.sapi_rate(1.0), tts.sapi_rate(3.0), tts.sapi_rate(0.5)) == (0, 10, -6)


def test_the_tool_saves_and_tells_the_page(monkeypatch):
    import server
    sent = []

    async def emit(msg):
        sent.append(msg)
    monkeypatch.setattr(server, "_voice_emit", emit)
    said = asyncio.run(server.tool_adjust_voice({"speed": "-15"}))
    assert "speed 85" in said
    assert sent == [{"type": "voice_settings", "volume": 100, "speed": 85, "pitch": 100}]
    assert "didn't work" in asyncio.run(server.tool_adjust_voice({"speed": "slow"}))
    asyncio.run(server.tool_adjust_voice({"reset": True}))
    assert vs.load() == vs.DEFAULTS
    assert "adjust_voice" in server.ACTING_TOOLS
