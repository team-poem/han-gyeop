"""Detect contiguous guitar-solo passages in the mix; use the strongest passage."""
from math import gcd

import numpy as np
import torch
from scipy.signal import resample_poly

from solo_model import SAMPLE_RATE, WINDOW_SAMPLES, load_model


def detect(source, rate, checkpoint, progress):
    peak = float(np.max(np.abs(source)))
    if peak < 1e-7:
        raise ValueError("기타 솔로를 찾지 못했어요. 파형에서 구간을 직접 선택해 주세요.")
    # Match the classifier's peak-normalized mono, 24 kHz training input.
    factor = gcd(rate, SAMPLE_RATE)
    mono = resample_poly(source.mean(axis=1), SAMPLE_RATE // factor, rate // factor)
    mono *= np.float32(10 ** (-0.1 / 20) / peak)
    final = max(0, len(mono) - WINDOW_SAMPLES)
    starts = list(range(0, final + 1, WINDOW_SAMPLES // 2))
    if starts[-1] < final:
        starts.append(final)
    progress(0.0, "기타 솔로 감지 모델을 불러오는 중")
    model = load_model(checkpoint)
    scores = []
    for i in range(0, len(starts), 2):
        blocks = [mono[j:j + WINDOW_SAMPLES] for j in starts[i:i + 2]]
        batch = torch.from_numpy(np.stack(blocks))
        scores.extend(model.probabilities(batch).tolist())
        progress(len(scores) / len(starts), "곡 전체에서 기타 솔로를 찾는 중")
    # Centers are at most a half window apart. Boundaries bisect positive/negative centers.
    centers = [(j + min(WINDOW_SAMPLES, len(mono)) / 2) / SAMPLE_RATE for j in starts]
    duration = len(source) / rate
    runs = []
    i = 0
    while i < len(scores):
        if scores[i] < 0.5:
            i += 1
            continue
        first = i
        while i < len(scores) and scores[i] >= 0.5:
            i += 1
        left = (centers[first - 1] + centers[first]) / 2 if first else 0.0
        right = (centers[i - 1] + centers[i]) / 2 if i < len(scores) else duration
        # A sustained confident solo takes priority over isolated positive windows.
        strength = (right - left) * float(np.mean(scores[first:i]))
        runs.append((strength, left, right))
    if not runs:
        raise ValueError("기타 솔로를 찾지 못했어요. 파형에서 구간을 직접 선택해 주세요.")
    _, left, right = max(runs, key=lambda run: run[0])
    return left, right
