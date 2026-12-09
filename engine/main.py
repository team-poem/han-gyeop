"""Offline audio worker. Its only stdout messages are newline-delimited JSON."""
import argparse
from contextlib import redirect_stdout
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import warnings

from runtime_paths import app_config_dir

RATE = 44_100


def emit(kind, **fields):
    # ASCII escapes keep the JSON pipe readable even with a legacy Windows console code page.
    print(json.dumps({"type": kind, **fields}), file=sys.__stdout__, flush=True)


def progress(fraction, message):
    emit("progress", fraction=round(fraction, 4), message=message)


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    render = commands.add_parser("separate", help="Render the full song with the selected part removed")
    render.add_argument("--output", required=True, type=Path)
    render.add_argument("--target", required=True, choices=["electric", "lead", "rhythm", "vocals", "bass", "drums"])
    render.add_argument("--mode", required=True, choices=["full", "range", "solo"])
    render.add_argument("--start", type=float)
    render.add_argument("--end", type=float)
    scan = commands.add_parser("detect", help="Identify the primary guitar solo in the original song")
    for command in (render, scan):
        command.add_argument("--input", required=True, type=Path)
        command.add_argument("--cache-dir", type=Path, help="Cache raw stems and detection for this song")
    return parser.parse_args()


def decode(source, directory):
    import numpy as np

    # The native host already decoded a 44.1 kHz float stereo WAV for playback.
    # Map its sample data directly rather than writing a second copy for each edit.
    if source.suffix.lower() == ".wav":
        from scipy.io import wavfile

        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", wavfile.WavFileWarning)
                rate, samples = wavfile.read(source, mmap=True)
            if rate == RATE and samples.dtype == np.float32 and samples.ndim == 2 and samples.shape[1] == 2 and len(samples):
                return samples
        except (ValueError, OSError):
            pass
    destination = directory / "mix.f32"
    ffmpeg = os.environ.get("HAN_GYEOP_FFMPEG", "ffmpeg")
    result = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                             "-protocol_whitelist", "file,pipe,fd", "-i", str(source.resolve()),
                             "-map", "0:a:0", "-ac", "2", "-ar", "44100", "-f", "f32le",
                             "-c:a", "pcm_f32le", str(destination)], stderr=subprocess.PIPE,
                            encoding="utf-8", errors="replace",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise ValueError(f"음원을 읽을 수 없어요. {result.stderr.strip()}")
    if destination.stat().st_size < 8:
        raise ValueError("음원이 비어 있어요.")
    # The standalone CLI can also open compressed files. Close the temporary raw
    # file before cleaning up the directory on Windows. Desktop WAVs use mmap above.
    return np.fromfile(destination, dtype="<f4").reshape(-1, 2)


def render_file(path, source, stem, first, last, rate):
    import numpy as np
    import soundfile as sf
    from scipy.ndimage import maximum_filter1d, uniform_filter1d

    # Keep both stereo channels linked during peak protection and fade only at cut boundaries.
    mixed = source[first:last] - stem
    peak = maximum_filter1d(np.max(np.abs(mixed), axis=1), size=441, mode="nearest")
    gain = np.minimum(1.0, 0.995 / np.maximum(peak, 1e-9))
    mixed *= uniform_filter1d(gain, size=147, mode="nearest")[:, None]
    fade = min(round(rate * 0.04), len(mixed) // 2)
    if fade:
        ramp = (0.5 - 0.5 * np.cos(np.linspace(0, np.pi, fade))).astype(np.float32)[:, None]
        if first > 0:
            dry = source[first:first + fade]
            mixed[:fade] = dry + ramp * (mixed[:fade] - dry)
        if last < len(source):
            dry = source[last - fade:last]
            mixed[-fade:] = dry + ramp[::-1] * (mixed[-fade:] - dry)
    with sf.SoundFile(path, "w", samplerate=rate, channels=2, subtype="FLOAT", format="WAV") as out:
        out.write(source[:first])
        out.write(mixed)
        out.write(source[last:])


def find_solo(source, checkpoint, cache, audio_hash, portion):
    import session_cache

    if cache:
        key = session_cache.fingerprint(audio_hash, [checkpoint])
        path = cache / "solo.json"
        interval = session_cache.read_detection(path, key, len(source) / RATE)
        if interval is not None:
            return interval
    import torch
    from detection import detect

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    interval = detect(source, RATE, checkpoint, lambda p, m: progress(0.02 + portion * p, m))
    if cache:
        session_cache.store(path, key, *interval)
    return interval


def separate_stem(source, first, last, target, assets, weights, cache, audio_hash, base):
    import session_cache

    if cache:
        key = session_cache.fingerprint(audio_hash, weights)
        path = cache / (target + ".stem")
        stem = session_cache.read_stem(path, key, first, last)
        if stem is not None:
            progress(0.9, "앞서 분리한 악기 소리로 구간을 편집하는 중")
            return stem, True
    import torch
    from separation import estimate

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    device = torch.device(os.environ.get("HAN_GYEOP_DEVICE") or
                          ("mps" if torch.backends.mps.is_available() else "cpu"))
    stem = estimate(source, first, last, target, assets, device,
                    lambda p, m: progress(base + (0.96 - base) * p, m))
    if cache:
        session_cache.store(path, key, first, last, stem)
    return stem, False


def run(args):
    if not args.input.is_file():
        raise ValueError("원본 음원 파일을 찾을 수 없어요.")
    configured = os.environ.get("HAN_GYEOP_ASSETS")
    assets = Path(configured).expanduser() if configured else app_config_dir() / "models"
    only_scan = args.command == "detect"
    automatic = only_scan or args.mode == "solo"
    if not only_scan:
        if args.mode == "solo" and args.target != "lead":
            raise ValueError("기타 솔로 모드에서는 리드 기타를 선택해 주세요.")
        if args.input.resolve() == args.output.resolve():
            raise ValueError("원본과 다른 출력 파일을 지정해 주세요.")
    checkpoint = assets / "solo-detection/segment_guitar_cls_mjn.ckpt"
    weights = []
    if not only_scan:
        weights.append(assets / "mega.ckpt")
        if args.target in {"lead", "rhythm"}:
            weights.append(assets / "lead.ckpt")
    for path in weights + ([checkpoint] if automatic else []):
        if not path.is_file():
            raise FileNotFoundError(f"모델 파일을 찾을 수 없어요: {path}")
    progress(0.01, "원본 음원을 읽는 중")
    with TemporaryDirectory(prefix="han-gyeop-", dir=None if only_scan else args.output.parent) as temp:
        directory = Path(temp)
        source = decode(args.input, directory)
        duration = len(source) / RATE
        cache = args.cache_dir
        audio_hash = hashlib.sha256(source).hexdigest() if cache else None
        if automatic:
            start, end = find_solo(source, checkpoint, cache, audio_hash, 0.95 if only_scan else 0.33)
            if only_scan:
                return {"start": start, "end": end}
        elif args.mode == "range":
            start, end = args.start, args.end
            if start is None or end is None or not (math.isfinite(start) and math.isfinite(end)):
                raise ValueError("구간 시작과 끝을 초 단위로 지정해 주세요.")
        else:
            start, end = 0.0, duration

        # Container timestamps sometimes round a few samples beyond the decoded audio.
        if not (0 <= start < end <= duration + 0.05):
            raise ValueError(f"구간은 0초와 곡 끝({duration:.2f}초) 사이여야 해요.")
        first, last = round(start * RATE), min(len(source), round(end * RATE))
        if first >= last:
            raise ValueError("선택한 구간이 너무 짧아요.")
        stem, cached = separate_stem(source, first, last, args.target, assets, weights, cache,
                                     audio_hash, 0.35 if automatic else 0.02)
        progress(0.97, "전체 길이의 편집본을 저장하는 중")
        rendered = directory / "rendered.wav"
        render_file(rendered, source, stem, first, last, RATE)
        os.replace(rendered, args.output)
        return {"start": first / RATE, "end": last / RATE, "cached": cached}


if __name__ == "__main__":
    opts = arguments()
    try:
        # Some upstream libraries print diagnostics; keep the app's progress stream structured.
        with redirect_stdout(sys.stderr):
            result = run(opts)
        emit("done", **result)
    except (ImportError, OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr, flush=True)
        sys.exit(1)
