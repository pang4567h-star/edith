"""GET /api/system and /api/weather feed the full-screen HUD's left panels."""

import asyncio
import sys
import types

import server


def _call():
    return asyncio.run(server.system_load())


def test_reports_cpu_and_memory(monkeypatch):
    fake = types.SimpleNamespace(
        virtual_memory=lambda: types.SimpleNamespace(percent=62.5, total=1000, available=375),
        cpu_percent=lambda interval: 41.0 if interval is None else 1 / 0,
    )
    monkeypatch.setitem(sys.modules, "psutil", fake)
    assert _call() == {"available": True, "cpu": 41.0, "ram": 62.5,
                       "ram_used": 625, "ram_total": 1000}


def test_says_so_when_psutil_is_absent(monkeypatch):
    monkeypatch.setitem(sys.modules, "psutil", None)
    assert _call() == {"available": False}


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
