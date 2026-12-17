"""Lucia's offline ears: toggle-to-talk speech recognition with faster-whisper. Free and local.

stdin  : {"op": "start", "session": "id"} | {"op": "stop"} | {"op": "cancel"} | {"op": "file", "path": "x.wav"}
stdout : ready {...} | {"event": "listening"} | {"event": "level", "value": 0.4}
         | {"event": "heard", "text": "...", "ms": 420} | {"event": "error", "error": "..."}

Audio is held in memory only while recording and is dropped after transcription.
"""
import json
import os
import sys
import threading
import time

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel

RATE = 16000
def load(size):
    for device, compute in (("cuda", "int8_float16"), ("cpu", "int8")):
        try:
            model = WhisperModel(size, device=device, compute_type=compute)
            silent = np.zeros(RATE // 2, dtype=np.float32)
            list(model.transcribe(silent, language="en", beam_size=1)[0])
            return model, device
        except Exception:
            continue
    raise RuntimeError("Whisper model unavailable. Run setup.ps1.")


model, DEVICE = load(os.environ.get("LUCIA_WHISPER", "base.en"))
out = threading.Lock()


def emit(event, **extra):
    with out:
        print(json.dumps({"event": event, **extra}), flush=True)


def transcribe(audio):
    start = time.perf_counter()
    if len(audio) < RATE * 0.25 or float(np.abs(audio).max(initial=0)) < 0.004:
        return "", 0
    segments, _ = model.transcribe(audio, language="en", beam_size=1, vad_filter=True,
                                   condition_on_previous_text=False)
    text = " ".join(s.text.strip() for s in segments).strip()
    return text, round(1000 * (time.perf_counter() - start))


class Recorder:
    def __init__(self):
        self.stream = None
        self.chunks = []
        self.session = None
        self.last_level = 0.0

    def start(self, session):
        self.cancel()
        self.session = session
        self.stream = sd.InputStream(samplerate=RATE, channels=1, dtype="float32", blocksize=1600, callback=self.feed)
        self.stream.start()
        emit("listening", device=DEVICE, session=self.session)

    def feed(self, data, frames, _time, _status):
        block = data[:, 0].copy()
        self.chunks.append(block)
        level = float(np.sqrt(np.mean(block ** 2)))
        now = time.monotonic()
        if now - self.last_level > 0.07:
            self.last_level = now
            emit("level", session=self.session, value=round(min(1.0, level * 9), 3))

    def close(self):
        stream, self.stream = self.stream, None
        if stream:
            stream.stop()
            stream.close()
        chunks, self.chunks = self.chunks, []
        return chunks

    def stop(self):
        if self.stream:
            chunks = self.close()
            threading.Thread(target=self.decode, args=(self.session, chunks), daemon=True).start()

    @staticmethod
    def decode(session, chunks):
        try:
            audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
            text, ms = transcribe(audio)
            emit("heard", session=session, text=text, ms=ms)
        except Exception as error:
            emit("error", session=session, error=str(error))

    def cancel(self):
        if self.stream:
            self.close()


def read_wav(path):
    import wave
    with wave.open(path, "rb") as wav:
        rate = wav.getframerate()
        audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    if rate != RATE:  # simple linear resample, enough for checks
        positions = np.linspace(0, len(audio) - 1, int(len(audio) * RATE / rate))
        audio = np.interp(positions, np.arange(len(audio)), audio).astype(np.float32)
    return audio


def main():
    recorder = Recorder()
    print("ready " + DEVICE, flush=True)
    for line in sys.stdin:
        try:
            request = json.loads(line)
            op = request.get("op")
            if op == "start":
                recorder.start(request.get("session"))
            elif op == "stop":
                recorder.stop()
            elif op == "cancel":
                recorder.cancel()
            elif op == "file":
                text, ms = transcribe(read_wav(request["path"]))
                emit("heard", text=text, ms=ms)
        except Exception as error:
            recorder.cancel()
            emit("error", session=recorder.session, error=str(error))
    recorder.cancel()


if __name__ == "__main__":
    if "--file" in sys.argv:
        text, ms = transcribe(read_wav(sys.argv[sys.argv.index("--file") + 1]))
        print(json.dumps({"text": text, "ms": ms, "device": DEVICE}))
        sys.exit(0)
    main()
