"""Per-song inference cache. A partial render or a concurrent writer cannot mix entries."""
import hashlib
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np


def fingerprint(audio_hash, weights):
    # Setup verifies checkpoint checksums. Replacing an installed weight invalidates local results.
    files = []
    for path in weights:
        stat = path.stat()
        files.append((str(path.resolve()), stat.st_size, stat.st_mtime_ns, stat.st_ino))
    key = json.dumps([1, audio_hash, files], separators=(",", ":")).encode()
    return hashlib.sha256(key).hexdigest()


def read_stem(path, key, first, last):
    try:
        with path.open("rb") as stream:
            header = json.loads(stream.readline(4096))
            left, right = header["start"], header["end"]
            if (header["key"] != key or type(left) is not int or type(right) is not int
                    or not (0 <= left <= first < last <= right)):
                return None
            # The file contains interleaved little-endian float32 stereo samples.
            if os.fstat(stream.fileno()).st_size != stream.tell() + (right - left) * 8:
                return None
            stream.seek((first - left) * 8, os.SEEK_CUR)
            values = np.fromfile(stream, dtype="<f4", count=(last - first) * 2)
            return values.reshape(-1, 2)
    except (OSError, ValueError, KeyError, TypeError):
        return None


def read_detection(path, key, duration):
    try:
        value = json.loads(path.read_text())
        if value["key"] == key and 0 <= value["start"] < value["end"] <= duration:
            return value["start"], value["end"]
    except (OSError, KeyError, ValueError, TypeError):
        pass
    return None


def store(path, key, start, end, samples=None):
    partial = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            partial = Path(stream.name)
            stream.write((json.dumps({"key": key, "start": start, "end": end}) + "\n").encode())
            if samples is not None:
                np.asarray(samples, dtype="<f4").tofile(stream)
        os.replace(partial, path)
    except OSError:
        # A full or read-only cache must not prevent the requested edit.
        pass
    finally:
        if partial is not None:
            try:
                partial.unlink(missing_ok=True)
            except OSError:
                pass
