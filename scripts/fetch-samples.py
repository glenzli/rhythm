#!/usr/bin/env python3
"""Prepare the bundled samples from licensed recordings and the built-in Pad patch."""
from array import array
import argparse
import concurrent.futures
import hashlib
import json
import math
import pathlib
import subprocess
import sys
import tempfile
import wave

ROOT = pathlib.Path(__file__).resolve().parent.parent / "public" / "samples"
SAMPLE_RATE = 44_100
PREVIEW_SECONDS = {
    "piano": 8, "guitar": 5, "drums": 4,
    "steel-guitar": 5, "electric-bass": 6, "marimba": 4,
    "electric-piano": 7, "clean-guitar": 6,
}
FFMPEG = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"]
MP3_ENCODING = ["-codec:a", "libmp3lame", "-b:a", "112k"]


def read_pcm(source, duration, trim_start=0, cents=0):
    filters = []
    if cents:
        tuned_rate = round(SAMPLE_RATE * 2 ** (cents / 1200))
        filters = ["-af", f"aresample={SAMPLE_RATE},asetrate={tuned_rate},aresample={SAMPLE_RATE}"]
    pcm = array("f")
    pcm.frombytes(subprocess.check_output(FFMPEG + [
        "-i", str(source), "-ss", str(trim_start), "-t", str(duration), "-ac", "1",
        *filters, "-ar", str(SAMPLE_RATE), "-f", "f32le", "pipe:1",
    ]))
    if sys.byteorder != "little":
        pcm.byteswap()
    return pcm


def peak_level(pcm):
    return max((abs(value) for value in pcm), default=0)


def mix_layers(sample, open_source, duration):
    layers = []
    for layer in sample["layers"]:
        transpose = (sample["midi"] - layer["midi"]) * 100
        pcm = read_pcm(open_source(layer), duration, layer.get("trimStart", 0), transpose)
        peak = peak_level(pcm)
        if not peak:
            raise ValueError("Silent string layer: " + layer["sourcePath"])
        layers.append((layer["weight"] / peak, pcm))
    return array("f", (
        sum(weight * value for (weight, _), value in zip(layers, frame))
        for frame in zip(*(pcm for _, pcm in layers))
    ))


def warm_pad(sample):
    loop = sample["loop"]
    period = loop["end"] - loop["start"]
    fundamental = 440 * 2 ** ((sample["midi"] - 69) / 12)
    # Integral cycles across the sustain loop keep the unison voices in phase at the seam.
    partials = [
        (1, .55, 0), (.996, .24, 1.1), (1.004, .23, 2.2),
        (2, .23, .25), (2.008, .11, 1.7), (3, .12, .8), (4, .07, 2.5), (5, .04, 1.4),
    ]
    oscillators = [
        (math.tau * round(fundamental * ratio * period) / (period * SAMPLE_RATE), level, phase)
        for ratio, level, phase in partials
    ]
    attack = round(.38 * SAMPLE_RATE)
    return array("f", (
        min(1, frame / attack) ** 1.6
        * sum(level * math.sin(step * frame + phase) for step, level, phase in oscillators)
        for frame in range(round(loop["end"] * SAMPLE_RATE))
    ))


def write_preview(sample, pcm, destination, scratch):
    loop = sample.get("loop")
    if loop:
        start = round(loop["start"] * SAMPLE_RATE)
        end = round(loop["end"] * SAMPLE_RATE)
        fade = round(0.08 * SAMPLE_RATE)
        if not (fade < start < end <= len(pcm) and end - start > fade):
            raise ValueError("Invalid sustain loop: " + sample["file"])
        # Crossfade to the waveform immediately before the loop start.
        for offset in range(fade):
            blend = (1 - math.cos(math.pi * offset / (fade - 1))) / 2
            tail = end - fade + offset
            pcm[tail] = pcm[tail] * (1 - blend) + pcm[start - fade + offset] * blend
        del pcm[end:]

    # The source libraries were recorded at different gains. Leave headroom for chords.
    peak = peak_level(pcm)
    if peak == 0:
        raise ValueError("Silent sample: " + sample["file"])
    gain = 0.6 * 32767 / peak
    samples = array("h", (round(value * gain) for value in pcm))
    if sys.byteorder != "little":
        samples.byteswap()
    normalized = destination if loop else scratch / "normalized.wav"
    with wave.open(str(normalized), "wb") as wav:
        wav.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        wav.writeframes(samples.tobytes())
    if not loop:
        subprocess.run(FFMPEG + ["-i", str(normalized), *MP3_ENCODING, str(destination)], check=True)


def prepare(sample, open_source, destination, scratch):
    instrument = sample["instrument"]
    loop = sample.get("loop")
    if sample.get("generator") == "warm-pad":
        pcm = warm_pad(sample)
    elif "layers" in sample:
        pcm = mix_layers(sample, open_source, loop["end"] + 0.01)
    else:
        source = open_source(sample)
        if instrument in {"piano", "guitar", "drums"} and not sample.get("normalize"):
            subprocess.run(FFMPEG + [
                "-i", str(source), "-t", str(PREVIEW_SECONDS[instrument]), "-ac", "1",
                "-ar", str(SAMPLE_RATE), *MP3_ENCODING, str(destination),
            ], check=True)
            return
        duration = loop["end"] + 0.01 if loop else PREVIEW_SECONDS[instrument]
        pcm = read_pcm(source, duration, sample.get("trimStart", 0), sample.get("tuneCents", 0))
    write_preview(sample, pcm, destination, scratch)


def fetch_source(asset, folder):
    data = subprocess.check_output(["curl", "-fsSL", "--max-time", "45", "--retry", "2", asset["source"]])
    blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    if blob != asset["blobSha1"]:
        raise ValueError("Unexpected source content: " + asset["sourcePath"])
    source = folder / (blob + pathlib.Path(asset["sourcePath"]).suffix)
    source.write_bytes(data)
    return source


def download(sample):
    destination = ROOT / sample["file"]
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rhythm-sample-") as temp:
        scratch = pathlib.Path(temp)
        prepare(sample, lambda asset: fetch_source(asset, scratch), destination, scratch)
    return destination.name


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--instrument", help="Regenerate only this instrument")
    args = parser.parse_args()
    manifest = json.loads((ROOT / "manifest.json").read_text())
    samples = [sample for sample in manifest["samples"]
               if args.instrument is None or sample["instrument"] == args.instrument]
    if not samples:
        parser.error("No matching instrument in the sample manifest")
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as workers:
        for filename in workers.map(download, samples):
            print(filename, flush=True)
