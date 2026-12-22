"""The PC commands that need no looking: volume, music keys, opening a program.

`control_pc` works the screen like a person and takes many seconds. These are
one Windows call each, so they are done before EDITH has finished saying so.
Windows only; every function raises PCError where it cannot work.
"""

from __future__ import annotations

import sys
import time
import uuid

from pc_control import PCError, windows_controller

MEDIA_KEYS = {"next": 0xB0, "previous": 0xB1, "playpause": 0xB3}
_CLSID_ENUMERATOR = "BCDE0395-E52F-467C-8E3D-C4579291692E"
_IID_ENUMERATOR = "A95664D2-9614-4F35-A746-DE8DB63617E6"
_IID_VOLUME = "5CDF2C82-841E-4546-9722-0CF74078229A"
_IID_METER = "C02216F6-8C67-4B5B-9D00-D008E73E0064"


def _method(obj, index, *argtypes):
    """Method `index` of a COM object, raising on a failed HRESULT."""
    import ctypes
    table = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    raw = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *argtypes)(table[index])

    def call(*args):
        if raw(obj, *args) < 0:
            raise PCError("Windows refused the sound setting")
    return call


def _with_speakers(iid: str, use):
    """Run `use(interface)` on the default speakers' interface `iid`."""
    if sys.platform != "win32":
        raise PCError("only a Windows PC can be controlled")
    import ctypes
    ole = ctypes.OleDLL("ole32")
    guid = lambda s: ctypes.create_string_buffer(uuid.UUID(s).bytes_le, 16)  # noqa: E731
    held = []
    started = ctypes.WinDLL("ole32").CoInitializeEx(None, 0) >= 0
    try:
        enum, device, found = ctypes.c_void_p(), ctypes.c_void_p(), ctypes.c_void_p()
        ptr = ctypes.c_void_p
        ole.CoCreateInstance(guid(_CLSID_ENUMERATOR), None, 1, guid(_IID_ENUMERATOR), ctypes.byref(enum))
        held.append(enum)
        _method(enum, 4, ctypes.c_int, ctypes.c_int, ptr)(0, 1, ctypes.byref(device))
        held.append(device)
        _method(device, 3, ptr, ctypes.c_uint, ptr, ptr)(guid(iid), 1, None, ctypes.byref(found))
        held.append(found)
        return use(found)
    except OSError as e:
        raise PCError("no sound device was found") from e
    finally:
        for obj in reversed(held):
            _method(obj, 2)()
        if started:
            ctypes.WinDLL("ole32").CoUninitialize()


def get_volume() -> int:
    import ctypes

    def use(v):
        level = ctypes.c_float()
        _method(v, 9, ctypes.c_void_p)(ctypes.byref(level))
        return round(level.value * 100)
    return _with_speakers(_IID_VOLUME, use)


def set_volume(percent: int) -> int:
    import ctypes
    percent = max(0, min(100, int(percent)))
    _with_speakers(_IID_VOLUME, lambda v: _method(v, 7, ctypes.c_float, ctypes.c_void_p)(percent / 100, None))
    return percent


def set_mute(on: bool) -> None:
    import ctypes
    _with_speakers(_IID_VOLUME, lambda v: _method(v, 14, ctypes.c_int, ctypes.c_void_p)(int(on), None))


def sounding(for_sec: float = 0.5) -> bool:
    """Whether anything is coming out of the speakers right now."""
    import ctypes

    def use(m):
        peak, until = ctypes.c_float(), time.monotonic() + for_sec
        while time.monotonic() < until:
            _method(m, 3, ctypes.c_void_p)(ctypes.byref(peak))
            if peak.value > 0.001:
                return True
            time.sleep(0.05)
        return False
    return _with_speakers(_IID_METER, use)


def media_key(name: str) -> None:
    if sys.platform != "win32":
        raise PCError("only a Windows PC can be controlled")
    import ctypes
    for flags in (0, 2):
        ctypes.windll.user32.keybd_event(MEDIA_KEYS[name], 0, flags, 0)


def play(on: bool) -> bool:
    """Start or pause the music. The key is a toggle, so listen first.
    Returns whether it was pressed."""
    if sounding() == on:
        return False
    media_key("playpause")
    return True


def open_app(name: str) -> str:
    return windows_controller().open_app(name)
