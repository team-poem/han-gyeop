import os
from pathlib import Path
import sys


def app_config_dir():
    """Match Tauri's app_config_dir so the worker and installer share models."""
    if sys.platform == "win32":
        return Path(os.environ["APPDATA"]) / "dev.teampoem.hangyeop"
    return Path.home() / "Library/Application Support/dev.teampoem.hangyeop"
