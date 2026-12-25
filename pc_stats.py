"""What the full screen's PC panels show: CPU, memory, GPU, disk and network.

Every figure is measured. One that cannot be read is left out, so the page
hides its row instead of showing a made-up number.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import time

GPU_EVERY_SEC = 4.0          # nvidia-smi is a process of its own
_gpu: dict | None = None
_gpu_at = float("-inf")
_net_last: tuple[float, int, int] | None = None


def gpu() -> dict | None:
    """Load, memory and temperature of the first NVIDIA card, or None."""
    global _gpu, _gpu_at
    if time.monotonic() - _gpu_at < GPU_EVERY_SEC:
        return _gpu
    _gpu_at = time.monotonic()
    _gpu = None
    exe = shutil.which("nvidia-smi")
    if exe:
        try:
            out = subprocess.run(
                [exe, "--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu",
                 "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=3,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
            load, used, total, temp = (float(x) for x in out.splitlines()[0].split(","))
            _gpu = {"load": load, "vram_used": used * 1024 ** 2,
                    "vram_total": total * 1024 ** 2, "temp": temp}
        except (OSError, subprocess.SubprocessError, ValueError, IndexError):
            pass                     # "[N/A]" for a figure ends here too
    return _gpu


def network(psutil) -> dict | None:
    """Bytes a second since the previous call; None on the first."""
    global _net_last
    now, io = time.monotonic(), psutil.net_io_counters()
    last, _net_last = _net_last, (now, io.bytes_recv, io.bytes_sent)
    if last is None or now <= last[0]:
        return None
    sec = now - last[0]
    # The counters start over when an adapter goes away.
    return {"down": max(0, io.bytes_recv - last[1]) / sec, "up": max(0, io.bytes_sent - last[2]) / sec}


def read() -> dict:
    """Everything at once. Blocks for as long as nvidia-smi: call it in a thread."""
    try:
        import psutil
    except ImportError:
        return {"available": False}
    mem = psutil.virtual_memory()
    out = {"available": True, "cpu": psutil.cpu_percent(None), "ram": mem.percent,
           "ram_used": mem.total - mem.available, "ram_total": mem.total}
    drive = os.environ.get("SystemDrive", "") + os.sep
    for name, look in (("gpu", gpu), ("net", lambda: network(psutil)),
                       ("disk", lambda: {"name": drive.rstrip("\\"), "percent": psutil.disk_usage(drive).percent}),
                       ("processes", lambda: len(psutil.pids()))):
        try:
            value = look()
        except (OSError, AttributeError, psutil.Error):
            value = None
        if value is not None:
            out[name] = value
    return out
