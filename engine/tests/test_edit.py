"""Regression tests for audio decoding and editing cached stems."""
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from main import RATE, decode, render_file
from session_cache import read_stem, store
from setup_engine import find_ffmpeg


class DecodeTests(unittest.TestCase):
    def test_pcm_fallback_releases_temporary_file_with_samples_still_in_use(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            source = folder / "기타 연습.wav"
            sf.write(source, np.full((16, 2), 0.25), RATE, subtype="PCM_16")
            with patch.dict(os.environ, HAN_GYEOP_FFMPEG=find_ffmpeg(sys.executable)):
                samples = decode(source, folder)
            # Windows forbids unlinking a live mapped file, even if its handle is closed.
            (folder / "mix.f32").unlink()
            np.testing.assert_array_equal(samples, np.full((16, 2), 0.25))


class CachedEditTests(unittest.TestCase):
    def test_narrow_edit_keeps_original_outside_the_new_interval(self):
        source = np.full((RATE, 2), 0.5, dtype=np.float32)
        stem = np.full((RATE // 2, 2), 0.2, dtype=np.float32)
        original_start = 2000
        start, end = 6000, 14000
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            path = directory / "lead.stem"
            store(path, "recording-a", original_start, original_start + len(stem), stem)
            cached = read_stem(path, "recording-a", start, end)
            self.assertIsNotNone(cached)
            self.assertIsNone(read_stem(path, "recording-b", start, end))
            self.assertIsNone(read_stem(path, "recording-a", 0, end))
            output = directory / "edit.wav"
            render_file(output, source, cached, start, end, RATE)
            actual, rate = sf.read(output, dtype="float32")
            self.assertEqual(rate, RATE)
            self.assertEqual(len(actual), len(source))
            np.testing.assert_array_equal(actual[:start], source[:start])
            np.testing.assert_array_equal(actual[end:], source[end:])
            np.testing.assert_allclose(actual[(start + end) // 2], 0.3)

    def test_incomplete_cache_is_ignored(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "lead.stem"
            path.write_bytes(b'{"key":"recording-a","start":0,"end":10}\n')
            self.assertIsNone(read_stem(path, "recording-a", 0, 5))


if __name__ == "__main__":
    unittest.main()
