"""Lucia's own offline voice (Kokoro-82M, Apache-2.0). No cloud, no subscription.

stdin  : {"op": "say", "text": "...", "voice": "Lucía", "speed": 1.0} | {"op": "stop"}
stdout : ready | {"event": "speaking"} | {"event": "done"} | {"event": "failed", "error": "..."}

Sentences are synthesized one ahead of playback so the first words start quickly.
"""
import json
import re
import sys
import threading
from pathlib import Path
from queue import Empty, Queue

import numpy as np
import onnxruntime as ort
import sounddevice as sd
from kokoro_onnx import Kokoro

MODELS = Path(__file__).resolve().parent.parent / "models"
options = ort.SessionOptions()
options.intra_op_num_threads = 4
session = ort.InferenceSession(str(MODELS / "kokoro.onnx"), sess_options=options, providers=["CPUExecutionProvider"])
engine = Kokoro.from_session(session, str(MODELS / "voices.bin"))
style = engine.get_voice_style

# Three female voices. Lucía is her signature voice: warm American English with a touch of
# Kokoro's Spanish speaker, because Lucía is Puerto Rican.
VOICES = {
    "Lucía": style("af_heart") * 0.50 + style("af_bella") * 0.30 + style("ef_dora") * 0.20,
    "Isabel": style("af_bella") * 0.75 + style("af_nicole") * 0.25,
    "Elena": style("bf_emma") * 0.80 + style("bf_isabella") * 0.20,
}

# Puerto Rican Spanish pronounces her name [lu.ˈsi.a] (seseo: an "s", never "th"; stress on the í).
# English phonemizers say "LOO-shuh", so the name is spliced in as fixed phonemes.
NAME = re.compile(r"\bluc[ií]a\b", re.IGNORECASE)
NAME_PHONEMES = "lusˈia"


def phonemes(text):
    parts = NAME.split(text)
    spoken = [engine.tokenizer.phonemize(part, "en-us") if part.strip() else "" for part in parts]
    joined = ""
    for i, piece in enumerate(spoken):
        if i:
            joined += " " + NAME_PHONEMES + " "
        joined += piece
    return re.sub(r"\s+", " ", joined).strip()


def clean(text):
    text = re.sub(r"```.*?```", " ", text, flags=re.S)          # never read code blocks aloud
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"[*_#>`|\[\]]", "", text)
    return re.sub(r"\s+", " ", text).strip()


def sentences(text):
    chunks = re.split(r"(?<=[.!?…])\s+", clean(text))
    merged = []
    for chunk in chunks:
        if merged and len(merged[-1]) < 40:
            merged[-1] += " " + chunk
        elif chunk:
            merged.append(chunk)
    return merged[:8]


def synthesize(text, voice="Lucía", speed=1.0):
    samples, rate = engine.create(phonemes(text), voice=VOICES.get(voice, VOICES["Lucía"]),
                                  speed=float(speed), is_phonemes=True)
    return np.asarray(samples, dtype=np.float32), rate


def wav_bytes(samples, rate):
    import io
    import wave
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return buffer.getvalue()


generation = 0
lock = threading.Lock()
out = threading.Lock()


def emit(event, **extra):
    with out:
        print(json.dumps({"event": event, **extra}), flush=True)


def speak(ticket, request):
    audio = Queue()

    def produce():
        try:
            for sentence in sentences(request.get("text", "")):
                if ticket != generation:
                    break
                audio.put(synthesize(sentence, request.get("voice", "Lucía"), request.get("speed", 1.0)))
        except Exception as error:  # report, never crash the sidecar
            emit("failed", error=str(error))
        audio.put(None)

    threading.Thread(target=produce, daemon=True).start()
    started = False
    while True:
        try:
            item = audio.get(timeout=30)
        except Empty:
            break
        if item is None or ticket != generation:
            break
        with lock:
            if ticket != generation:
                break
            samples, rate = item
            sd.play(samples, rate)
            if not started:
                emit("speaking")
                started = True
        sd.wait()
    if ticket == generation and started:
        emit("done")


def main():
    global generation
    synthesize("Ready.", "Lucía")  # warm the model so the first reply is quick
    print("ready", flush=True)
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            continue
        with lock:
            generation += 1
            ticket = generation
            sd.stop()
        if request.get("op") == "say" and request.get("text"):
            threading.Thread(target=speak, args=(ticket, request), daemon=True).start()


if __name__ == "__main__":
    if "--check" in sys.argv:
        assert phonemes("LUCIA") == phonemes("Lucía") == NAME_PHONEMES, phonemes("Lucía")
        for name in VOICES:
            samples, rate = synthesize("Hi, I'm Lucía. Your reply is ready.", name)
            assert len(samples) > rate, name
            print(name, f"{len(samples) / rate:.2f}s")
        if "--wav" in sys.argv:
            target = sys.argv[sys.argv.index("--wav") + 1]
            text = sys.argv[sys.argv.index("--wav") + 2]
            voice = sys.argv[sys.argv.index("--wav") + 3] if len(sys.argv) > sys.argv.index("--wav") + 3 else "Lucía"
            Path(target).write_bytes(wav_bytes(*synthesize(text, voice)))
        sys.exit(0)
    main()
