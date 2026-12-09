"""Install the local Han-gyeop audio engine for this macOS or Windows user."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
# The installed engine lives inside the signed application bundle on macOS.
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "engine"))
from runtime_paths import app_config_dir


MODELS = (
    (
        "mega.ckpt",
        "https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/"
        "v1.0.21/mvsep_mega_model_bs_roformer_53_stems_v1.ckpt",
        "c62820893bbf86d4e734f966bd142d9157cfc8bb8e79e9d8f9ea553f3ff3519f",
    ),
    (
        "lead.ckpt",
        "https://huggingface.co/listra92/MyModels/resolve/"
        "aae55d81e0bce315bcb17bcf46c40f23cce41f5b/misc/"
        "model_mel_band_roformer_ep_72_sdr_3.2232.ckpt",
        "b3c47bca33609ca1ba0bb2d2076410bfd1eb941b051b72afc1f3e24d12b17eef",
    ),
    (
        "solo-detection/segment_guitar_cls_mjn.ckpt",
        "https://huggingface.co/LongshenOu/guitar-solo-segment-cls-mjn/resolve/"
        "9835a7a539d758e3d5832882fd50726218aba9cb/segment_guitar_cls_mjn.ckpt",
        "e38ea669afe63917d20fa778f81a95634ce6eb72aec80cba1129783948dccfd1",
    ),
)


def checksum(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def prepare_weights(directory, source=None):
    for relative, url, expected in MODELS:
        path = directory / relative
        if path.is_file() and checksum(path) == expected:
            print(f"모델 확인 · {relative}", flush=True)
            continue
        action = "가져오기" if source else "다운로드"
        print(f"모델 {action} · {relative}", flush=True)
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            partial = Path(temp.name)
        try:
            if source:
                shutil.copyfile(source / relative, partial)
            else:
                with urlopen(url, timeout=120) as response, partial.open("wb") as output:
                    shutil.copyfileobj(response, output, length=1024 * 1024)
            if checksum(partial) != expected:
                raise ValueError(f"모델 파일의 SHA-256이 다릅니다: {relative}")
            partial.replace(path)
        finally:
            partial.unlink(missing_ok=True)


def bootstrap_python():
    if sys.version_info[:2] == (3, 13):
        return [sys.executable]
    executable = shutil.which("python3.13")
    if executable:
        return [executable]
    if sys.platform == "win32" and (launcher := shutil.which("py")):
        return [launcher, "-3.13"]
    raise ValueError("64비트 Python 3.13을 설치한 뒤 다시 실행해 주세요.")


def find_ffmpeg(python):
    # Test the encoder used by the Save button, including on systems with a minimal FFmpeg.
    def encodes_mp3(executable):
        try:
            result = subprocess.run(
                [executable, "-v", "error", "-f", "s16le", "-ar", "44100", "-ac", "2",
                 "-i", "pipe:0", "-c:a", "libmp3lame", "-f", "mp3", "pipe:1"],
                input=bytes(4096), capture_output=True,
            )
        except OSError:
            return False
        return result.returncode == 0 and bool(result.stdout)

    system = shutil.which("ffmpeg")
    if system and encodes_mp3(system):
        return str(Path(system).absolute())
    # The imageio-ffmpeg wheel contains a native binary for each supported platform.
    lookup = subprocess.run(
        [python, "-c", "import imageio_ffmpeg, json; print(json.dumps(imageio_ffmpeg.get_ffmpeg_exe()))"],
        capture_output=True,
    )
    if lookup.returncode == 0:
        executable = shutil.which(json.loads(lookup.stdout))
        if executable and encodes_mp3(executable):
            return str(Path(executable).absolute())
    raise ValueError("MP3를 저장할 FFmpeg를 찾지 못했어요. 엔진 환경에 imageio-ffmpeg를 설치해 주세요.")


def check_packages(python, config):
    env = os.environ.copy()
    env.setdefault("NUMBA_CACHE_DIR", str(config / "numba-cache"))
    imports = "import torch, numpy, scipy, soundfile, bs_roformer; from librosa import filters"
    result = subprocess.run(
        [python, "-X", "utf8", "-c", imports], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace",
    )
    if result.returncode:
        # PyTorch prints this diagnostic if its MSVC runtime DLL probe fails.
        if sys.platform == "win32" and "Visual C++ Redistributable is not installed" in result.stdout:
            raise ValueError("Microsoft Visual C++ x64 런타임을 설치한 뒤 엔진 설정을 다시 실행해 주세요. "
                             "https://aka.ms/vc14/vc_redist.x64.exe")
        raise ValueError(f"Python에서 오디오 패키지를 불러오지 못했어요.\n{result.stdout.strip()}")


def main():
    parser = argparse.ArgumentParser(
        description="macOS 및 Windows용 로컬 엔진 설정. 64비트 Python 3.13이 필요합니다. "
        "기본 설치는 Python 패키지와 모델 세 개(약 2.8 GB)를 다운로드합니다."
    )
    parser.add_argument("--assets", type=Path, help="다운로드 대신 이 폴더에서 모델을 복사합니다.")
    parser.add_argument("--use-python", type=Path, help="모델 실행에 필요한 패키지가 설치된 Python")
    parser.add_argument("--config-dir", type=Path, default=app_config_dir(), help="앱 설정과 엔진을 보관할 폴더")
    args = parser.parse_args()
    config = args.config_dir.expanduser().resolve()
    config.mkdir(parents=True, exist_ok=True)
    if args.use_python:
        # Keep the path into the virtual environment, even when it is a symlink.
        python = args.use_python.expanduser().absolute()
    else:
        runtime = config / "runtime"
        python = runtime / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
        interpreter = [python] if python.is_file() else bootstrap_python()
        if sys.platform == "win32":
            platform = subprocess.check_output([*interpreter, "-c", "import sysconfig; print(sysconfig.get_platform())"])
            if platform.strip() != b"win-amd64":
                parser.error("Windows에서는 x64용 Python 3.13이 필요합니다.")
        if not python.is_file():
            subprocess.run([*interpreter, "-m", "venv", runtime], check=True)
        subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:",
                        "-r", ROOT / "engine/requirements.txt"], check=True)
    if not os.access(python, os.X_OK):
        parser.error(f"Python을 실행할 수 없습니다: {python}")
    check_packages(python, config)
    ffmpeg = find_ffmpeg(python)
    assets = config / "models"
    prepare_weights(assets, args.assets.expanduser().resolve() if args.assets else None)
    settings = {"python": str(python), "assets": str(assets), "ffmpeg": ffmpeg}
    with NamedTemporaryFile(mode="w", dir=config, encoding="utf-8", delete=False) as temp:
        json.dump(settings, temp, indent=2, ensure_ascii=False)
        temp.write("\n")
    Path(temp.name).replace(config / "runtime.json")
    print(f"로컬 엔진 준비 완료 · {config / 'runtime.json'}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"엔진 설정 실패 · {exc}")
