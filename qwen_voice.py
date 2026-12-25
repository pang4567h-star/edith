"""The Qwen3-TTS worker: EDITH's own voice, made on this PC's graphics card.

Runs in the Python of `.tts/venv`, not EDITH's -- the model needs PyTorch, and
none of that belongs in the server. `tts.QwenSpeech` starts it and talks to it
the way it talks to the Windows voice: one line in, one line out.

  in   "<speed> <base64 UTF-8 text>"
  out  "READY" once, then the base64 WAV, or "ERR <message>"

It ends when its stdin closes, so it cannot outlive the server and keep hold
of the graphics memory.
"""
from __future__ import annotations

import base64
import io
import os
import re
import sys


def token_cap(text: str) -> int:
    """How long an answer may get, in the model's 12.5 frames a second.

    Speech is about two frames a character. The model now and then fails to
    stop, and without a cap that sentence would run for minutes.
    """
    return min(2048, 60 + 7 * len(text))


def change_speed(wav, speed: float, rate: int):
    """Faster or slower at the same pitch, by overlapping short pieces cut
    where the waveform lines up (WSOLA). A phase vocoder, the usual library
    answer, smears a voice until it sounds like a slowed-down recording.
    """
    import numpy as np
    hop = rate // 50                        # 20 ms, in pieces of 40
    size, seek = 2 * hop, rate // 80        # look 12.5 ms either way: a full cycle of a low voice
    if len(wav) < 2 * size + seek:
        return wav
    window = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(size) / size)
    count = int(len(wav) / speed / hop)
    src = np.concatenate([wav, np.zeros(2 * size + 2 * seek, dtype=wav.dtype)])
    out = np.zeros((count + 1) * hop + size, dtype=np.float32)
    out[:hop] = src[:hop] * (1 - window[:hop])       # the first piece has nothing to fade from
    at = 0
    for i in range(count):
        if i:
            follow = src[at + hop:at + hop + size]   # what would come next if nothing changed
            low = max(0, int(i * hop * speed) - seek)
            area = src[low:low + 2 * seek + size]
            energy = np.convolve(area ** 2, np.ones(size), "valid")
            match = np.correlate(area, follow, "valid") / np.sqrt(energy + 1e-6)
            at = low + int(np.argmax(match))
        out[i * hop:i * hop + size] += src[at:at + size] * window
    return out[:int(len(wav) / speed)]


def main() -> None:
    # The libraries print; only the protocol may reach the real stdout.
    out = os.fdopen(os.dup(1), "w", encoding="ascii", newline="\n")
    os.dup2(2, 1)
    model_dir, speaker, instruct = sys.argv[1], sys.argv[2], sys.argv[3]

    import numpy as np
    import soundfile as sf
    import torch
    from faster_qwen3_tts import FasterQwen3TTS

    model = FasterQwen3TTS.from_pretrained(model_dir, local_files_only=True)

    def say(text: str):
        language = "Korean" if re.search(r"[\uac00-\ud7a3]", text) else "Auto"
        wavs, rate = model.generate_custom_voice(
            text=text, speaker=speaker, language=language, instruct=instruct or None,
            max_new_tokens=token_cap(text), temperature=0.7)
        return np.asarray(wavs[0], dtype=np.float32).reshape(-1), rate

    say("안녕하세요. 이디스입니다.")       # compiles the graphs, so the first real sentence is quick
    print("READY", file=out, flush=True)

    for line in sys.stdin.buffer:
        try:
            speed, b64 = line.split()
            wav, rate = say(base64.b64decode(b64).decode("utf-8"))
            if abs(float(speed) - 1.0) > 0.01:
                wav = change_speed(wav, float(speed), rate)
            buf = io.BytesIO()
            sf.write(buf, np.clip(wav, -1, 1), rate, format="WAV", subtype="PCM_16")
            print(base64.b64encode(buf.getvalue()).decode("ascii"), file=out, flush=True)
        except Exception as e:
            print("ERR " + ascii(f"{type(e).__name__}: {e}")[:300], file=out, flush=True)
            if isinstance(e, torch.cuda.OutOfMemoryError):
                return                  # let go of the card; the server speaks another way


if __name__ == "__main__":
    main()
