"""Read raw little-endian PCM on stdin. Do not persist recordings or transcripts."""
import json
import os
import sys
from pathlib import Path


def main():
    try:
        import numpy as np
        from faster_whisper import WhisperModel
        from huggingface_hub import snapshot_download
        from opencc import OpenCC
        model_dir = os.getenv("ASR_MODEL_DIR") or snapshot_download(
            "Systran/faster-whisper-base", local_files_only=True
        )
        if not (Path(model_dir) / "model.bin").is_file() or not (Path(model_dir) / "tokenizer.json").is_file():
            return 3
        model = WhisperModel(model_dir, device="cpu", compute_type="int8",
                             cpu_threads=4, local_files_only=True)
    except (ImportError, OSError, RuntimeError, ValueError):
        return 3
    pcm = sys.stdin.buffer.read(640001)
    if not pcm or len(pcm) % 2 or len(pcm) > 640000:
        return 5
    waveform = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    segments, _ = model.transcribe(waveform, language="zh", beam_size=1, vad_filter=True,
                                   condition_on_previous_text=False)
    result = "".join(s.text for s in segments).strip()
    if not result:
        return 4
    print(json.dumps({"text": OpenCC("t2s").convert(result)}, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
