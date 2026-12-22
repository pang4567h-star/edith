"""How EDITH's voice sounds: volume, speed and pitch, in percent.

Kept in `<data>/voice.json` and applied from the next sentence, whichever
engine is speaking. Neither engine offers all three, so the work is split:
the page sets the volume, and gets the pitch by playing the audio faster or
slower; `synthesis_speed` is what the engine is asked for so that the speed
still comes out as chosen.
"""
from __future__ import annotations

import json
import os
import re

import data_paths

DEFAULTS = {"volume": 100, "speed": 100, "pitch": 100}
LIMITS = {"volume": (0, 150), "speed": (50, 200), "pitch": (80, 125)}


def _path():
    return data_paths.data_dir() / "voice.json"


def load() -> dict[str, int]:
    """The saved settings. Anything missing or unreadable is the default."""
    try:
        saved = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    out = dict(DEFAULTS)
    if isinstance(saved, dict):
        for name, value in saved.items():
            if name in out and isinstance(value, int) and not isinstance(value, bool):
                out[name] = _clamp(name, value)
    return out


def _clamp(name: str, value: int) -> int:
    low, high = LIMITS[name]
    return max(low, min(high, value))


def change(changes: dict) -> dict[str, int]:
    """Apply "80" (set to) or "+10" / "-10" (by), save, and return the result.

    ValueError for a name or value that is neither. Numbers are set to.
    """
    settings = load()
    for name, raw in changes.items():
        if name not in DEFAULTS:
            raise ValueError(f"{name} is not a voice setting")
        text = str(raw).strip().removesuffix("%")
        if not re.fullmatch(r"[+-]?[0-9]{1,4}", text):
            raise ValueError(f"{name} must be a percentage")
        base = settings[name] if text[0] in "+-" else 0
        settings[name] = _clamp(name, base + int(text))
    path = _path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(settings), encoding="utf-8")
    os.replace(tmp, path)
    return settings


def synthesis_speed(settings: dict[str, int]) -> float:
    return max(0.5, min(2.0, settings["speed"] / settings["pitch"]))
