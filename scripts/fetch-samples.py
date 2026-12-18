#!/usr/bin/env python3
"""Fetch the selected CC0 source recordings and prepare portable preview samples."""
import concurrent.futures
import hashlib
import json
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent / "public" / "samples"
MANIFEST = json.loads((ROOT / "manifest.json").read_text())


def download(sample):
    destination = ROOT / sample["file"]
    data = subprocess.check_output(["curl", "-fsSL", "--max-time", "45", "--retry", "2", sample["source"]])
    blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    if blob != sample["blobSha1"]:
        raise ValueError("Unexpected source content: " + sample["sourcePath"])
    with tempfile.TemporaryDirectory(prefix="rhythm-sample-") as temp:
        source = pathlib.Path(temp) / pathlib.Path(sample["sourcePath"]).name
        source.write_bytes(data)
        duration = {"piano": "8", "guitar": "5", "drums": "4"}[sample["instrument"]]
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
            "-t", duration, "-ac", "1", "-ar", "44100", "-codec:a", "libmp3lame",
            "-b:a", "112k", str(destination)
        ], check=True)
    return destination.name


if __name__ == "__main__":
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as workers:
        for filename in workers.map(download, MANIFEST["samples"]):
            print(filename, flush=True)
