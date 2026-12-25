"""GET /api/system and /api/weather feed the full-screen HUD's left panels."""

import asyncio
import sys
import types

import pytest

import pc_stats
import server


def _call():
    return asyncio.run(server.system_load())


@pytest.fixture
def psutil(monkeypatch):
    fake = types.SimpleNamespace(
        Error=type("Error", (Exception,), {}),
        virtual_memory=lambda: types.SimpleNamespace(percent=62.5, total=1000, available=375),
        cpu_percent=lambda interval: 41.0 if interval is None else 1 / 0,
        net_io_counters=lambda: types.SimpleNamespace(bytes_recv=5000, bytes_sent=700),
        disk_usage=lambda drive: types.SimpleNamespace(percent=42.5),
        pids=lambda: [1, 2, 3],
    )
    monkeypatch.setitem(sys.modules, "psutil", fake)
    monkeypatch.setattr(pc_stats, "_net_last", None)
    monkeypatch.setattr(pc_stats, "_gpu_at", float("-inf"))
    monkeypatch.setattr(pc_stats.shutil, "which", lambda name: None)
    return fake


def test_reports_what_was_measured(psutil):
    d = _call()
    assert (d["available"], d["cpu"], d["ram"], d["ram_used"], d["ram_total"]) == (True, 41.0, 62.5, 625, 1000)
    assert d["disk"]["percent"] == 42.5 and d["processes"] == 3
    # No NVIDIA card, and nothing yet to measure the network against.
    assert "gpu" not in d and "net" not in d
    assert set(d["engine"]) == {"model", "local", "voice", "stt"}


def test_network_is_a_rate_and_survives_a_counter_reset(psutil, monkeypatch):
    clock = iter([10.0, 12.0, 14.0])
    monkeypatch.setattr(pc_stats, "time", types.SimpleNamespace(monotonic=lambda: next(clock)))
    assert pc_stats.network(psutil) is None
    psutil.net_io_counters = lambda: types.SimpleNamespace(bytes_recv=9000, bytes_sent=900)
    assert pc_stats.network(psutil) == {"down": 2000.0, "up": 100.0}
    psutil.net_io_counters = lambda: types.SimpleNamespace(bytes_recv=0, bytes_sent=0)
    assert pc_stats.network(psutil) == {"down": 0, "up": 0}


@pytest.mark.parametrize("out,want", [
    ("54, 1024, 16384, 50\n", {"load": 54.0, "vram_used": 1024 ** 3, "vram_total": 16 * 1024 ** 3, "temp": 50.0}),
    ("[N/A], 1024, 16384, 50\n", None),
    ("", None),
])
def test_gpu_is_read_or_left_out(psutil, monkeypatch, out, want):
    monkeypatch.setattr(pc_stats.shutil, "which", lambda name: "nvidia-smi")
    monkeypatch.setattr(pc_stats.subprocess, "run", lambda *a, **kw: types.SimpleNamespace(stdout=out))
    assert pc_stats.gpu() == want


def test_a_figure_that_fails_does_not_take_the_rest_with_it(psutil):
    def broken(drive):
        raise OSError("no such drive")
    psutil.disk_usage = broken
    d = _call()
    assert "disk" not in d and d["cpu"] == 41.0


def test_says_so_when_psutil_is_absent(monkeypatch):
    monkeypatch.setitem(sys.modules, "psutil", None)
    assert _call()["available"] is False


def test_media_buttons_press_only_known_keys(monkeypatch):
    pressed = []
    monkeypatch.setattr(server.quick_pc, "media_key", pressed.append)
    assert asyncio.run(server.media_button(server.MediaRequest(key="next"))) == {"ok": True}
    assert asyncio.run(server.media_button(server.MediaRequest(key="volume"))).status_code == 400
    assert pressed == ["next"]


class _Reply:
    def raise_for_status(self): pass

    def json(self):
        return {"current": {"temperature_2m": 2.3, "weather_code": 0},
                "daily": {"temperature_2m_max": [8.2], "temperature_2m_min": [-3.4],
                          "precipitation_probability_max": [10]}}


def _weather(monkeypatch, get):
    monkeypatch.setattr(server, "_weather_today", None)
    monkeypatch.setattr(server.httpx, "get", get)
    for k, v in {"LOCATION_LABEL": "진주", "LATITUDE": "35.18",
                 "LONGITUDE": "128.108", "UNIT": "celsius"}.items():
        monkeypatch.setenv(f"WEATHER_{k}", v)


def test_weather_is_for_the_configured_place_and_cached(monkeypatch):
    calls = []
    _weather(monkeypatch, lambda url, **kw: calls.append(kw["params"]) or _Reply())
    out = asyncio.run(server.weather_today())
    assert out == {"available": True, "label": "진주", "temp": 2.3, "sky": "맑음",
                   "high": 8.2, "low": -3.4, "rain": 10, "unit": "°C"}
    assert asyncio.run(server.weather_today()) == out
    assert [(c["latitude"], c["longitude"]) for c in calls] == [(35.18, 128.108)]


def test_a_failed_weather_fetch_is_not_cached(monkeypatch):
    def down(*a, **kw):
        raise server.httpx.ConnectError("offline")
    _weather(monkeypatch, down)
    assert asyncio.run(server.weather_today()) == {"available": False}
    monkeypatch.setattr(server.httpx, "get", lambda url, **kw: _Reply())
    assert asyncio.run(server.weather_today())["available"] is True
