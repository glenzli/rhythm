"""Run a provisioned YAMNet model on Rhythm's mono PCM WAV, without networking."""
import json
import os
from pathlib import Path
import sys
import wave

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("TF_NUM_INTRAOP_THREADS", "2")
os.environ.setdefault("TF_NUM_INTEROP_THREADS", "1")

import numpy as np


def audio_16k(path):
    with wave.open(path, "rb") as wav:
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2:
            raise ValueError("YAMNet expects a mono 16-bit PCM file")
        rate = wav.getframerate()
        audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
    if rate == 16000:
        return audio
    return np.interp(np.arange(round(len(audio) * 16000 / rate)) * (rate / 16000), np.arange(len(audio)), audio).astype(np.float32)


def load_model(path):
    if path.is_dir():
        import tensorflow as tf

        model = tf.saved_model.load(str(path))
        return lambda audio: model(audio)[0].numpy()

    try:
        from ai_edge_litert.interpreter import Interpreter
    except ImportError:
        from tensorflow.lite import Interpreter

    model = Interpreter(model_path=str(path), num_threads=2)
    model.allocate_tensors()
    source = model.get_input_details()[0]
    target = next(item for item in model.get_output_details() if item["shape"][-1] == 521)
    width = int(source["shape"][-1])
    hop = 7680
    scale, zero = target["quantization"]

    def infer(audio):
        count = max(1, int(np.ceil(max(0, len(audio) - width) / hop)) + 1)
        padded = np.pad(audio, (0, max(0, (count - 1) * hop + width - len(audio))))
        scores = []
        for offset in range(0, count * hop, hop):
            samples = padded[offset:offset + width].reshape(source["shape"])
            model.set_tensor(source["index"], samples)
            model.invoke()
            values = model.get_tensor(target["index"]).reshape(-1)
            if scale:
                values = (values.astype(np.float32) - zero) * scale
            scores.append(values)
        return np.asarray(scores)

    return infer


def frames(scores):
    if scores.ndim != 2 or scores.shape[1] != 521 or not np.isfinite(scores).all():
        raise ValueError("YAMNet did not return valid AudioSet scores")
    # AudioSet indices in the official YAMNet class map.
    return [{"start": round(index * 0.48, 4), "end": round(index * 0.48 + 0.96, 4),
             "speech": float(np.max(score[:13])), "melody": float(np.max(score[[24, 25, 32, 35]]))}
            for index, score in enumerate(scores)]


def main():
    model, path = sys.argv[1:]
    infer = load_model(Path(model))
    if path != "--stdio":
        print(json.dumps(frames(infer(audio_16k(path))), allow_nan=False))
        return
    infer(np.zeros(16_000, dtype=np.float32))
    print("ready", flush=True)
    for line in sys.stdin:
        try:
            print(json.dumps(frames(infer(audio_16k(json.loads(line)))), allow_nan=False), flush=True)
        except (ValueError, OSError):
            print("null", flush=True)


if __name__ == "__main__":
    main()
