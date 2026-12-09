"""Extract one instrument from a stereo mix using the selected model output head."""
import gc
import inspect
import json
from pathlib import Path

import numpy as np
import torch


RATE = 44_100
CONFIG = json.loads(Path(__file__).with_name("model_config.json").read_text())
for settings in CONFIG.values():
    # JSON stores the model's typed tuple parameters as arrays.
    settings["model"] = {k: tuple(v) if isinstance(v, list) else v
                         for k, v in settings["model"].items()}
HEAD = {"electric": "electric-guitar", "lead": "electric-guitar", "rhythm": "electric-guitar",
        "drums": "drums", "bass": "bass", "vocals": "vocal"}


def load_mega(path, target, device):
    from bs_roformer import BSRoformer

    args = dict(CONFIG["mega"]["model"], num_stems=1)
    parameters = inspect.signature(BSRoformer.__init__).parameters
    model = BSRoformer(**{key: value for key, value in args.items() if key in parameters})
    # The packaged MaskEstimator accepts the checkpoint's non-default width separately.
    if "mlp_expansion_factor" not in parameters:
        head = model.mask_estimators[0]
        model.mask_estimators[0] = type(head)(
            dim=args["dim"], dim_inputs=head.dim_inputs, depth=args["mask_estimator_depth"],
            mlp_expansion_factor=args["mlp_expansion_factor"],
        )
    index = CONFIG["mega"]["instruments"].index(HEAD[target])
    prefix = f"mask_estimators.{index}."
    checkpoint = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    weights = {}
    for key, value in checkpoint.get("state_dict", checkpoint).items():
        key = key.removeprefix("module.")
        if key.startswith(prefix):
            weights["mask_estimators.0." + key[len(prefix):]] = value
        elif not key.startswith("mask_estimators.") and torch.is_tensor(value):
            weights[key] = value
    model.load_state_dict(weights, strict=True)
    return model.eval().to(device)


def load_lead(path, device):
    from vendor.bs_roformer.mel_band_roformer import MelBandRoformer

    args = CONFIG["lead"]["model"]
    model = MelBandRoformer(**args, match_input_audio_length=True)
    checkpoint = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    weights = {key.removeprefix("module."): val for key, val in checkpoint.get("state_dict", checkpoint).items()}
    model.load_state_dict(weights, strict=True)
    return model.eval().to(device)


@torch.inference_mode()
def predict(model, source, start, end, chunk, hop, device, update):
    """Blend overlapping predictions on a fixed timeline, retaining only [start, end)."""
    fade = min(chunk // 10, chunk - hop)
    window = np.ones(chunk, dtype=np.float32)
    window[:fade] = np.linspace(0, 1, fade)
    window[-fade:] = window[:fade][::-1]
    result = np.zeros((end - start, 2), dtype=np.float32)
    norm = np.zeros(end - start, dtype=np.float32)
    offsets = range((start // hop) * hop - (chunk - hop), end, hop)
    for i, offset in enumerate(offsets):
        read_start, read_end = max(0, offset), min(len(source), offset + chunk)
        block = source[read_start:read_end]
        if offset < 0 or offset + chunk > len(source):
            block = np.pad(block, ((read_start - offset, offset + chunk - read_end), (0, 0)),
                           mode="reflect" if len(block) > 1 else "edge")
        x = torch.from_numpy(block.T.copy()).unsqueeze(0).to(device)
        prediction = model(x)[0].float().cpu().numpy().T
        if prediction.shape != (chunk, 2) or not np.isfinite(prediction).all():
            raise ValueError("모델에서 유효한 스테레오 오디오를 얻지 못했어요.")
        first, last = max(start, offset), min(end, offset + chunk)
        src = slice(first - offset, last - offset)
        dest = slice(first - start, last - start)
        result[dest] += prediction[src] * window[src, None]
        norm[dest] += window[src]
        update((i + 1) / len(offsets))
    if np.any(norm <= 0):
        raise RuntimeError("선택한 구간의 일부를 분리하지 못했어요.")
    result /= norm[:, None]
    return result


def estimate(source, start, end, target, assets, device, progress):
    split_guitar = target in {"lead", "rhythm"}
    lead_chunk = CONFIG["lead"]["chunk_size"]
    lead_hop = lead_chunk // CONFIG["lead"]["num_overlap"]
    left, right = start, end
    if split_guitar:
        # Keep enough electric guitar on either side for every lead-model window.
        left = max(0, (start // lead_hop) * lead_hop - lead_chunk)
        right = min(len(source), end + lead_chunk)
    progress(0.0, "악기 분리 모델을 불러오는 중")
    model = load_mega(assets / "mega.ckpt", target, device)
    # The Mega model uses a 512-sample STFT hop. Use eight-second aligned windows.
    chunk = round(8 * RATE / 512) * 512
    hop = round(chunk / (2 * 512)) * 512
    share = 0.62 if split_guitar else 1.0
    instrument = predict(model, source, left, right, chunk, hop, device,
                         lambda n: progress(n * share, "선택한 악기를 분리하는 중"))
    if not split_guitar:
        return instrument
    del model
    gc.collect()
    if device.type == "mps":
        torch.mps.empty_cache()
    progress(share, "리드 기타 모델을 불러오는 중")
    lead = predict(load_lead(assets / "lead.ckpt", device), instrument, start - left, end - left,
                   lead_chunk, lead_hop, device,
                   lambda n: progress(share + n * (1 - share), "리드와 리듬 기타를 분리하는 중"))
    if target == "rhythm":
        return instrument[start - left:end - left] - lead
    return lead
