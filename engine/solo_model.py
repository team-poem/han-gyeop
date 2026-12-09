"""Offline inference for LongshenOu/guitar-solo-segment-cls-mjn.

The published MertSoloDetectorFromMixSegment uses the default, post-norm
MERT-v1-95M encoder with no CQT or DeepNorm, then mean-pools the last layer.
This module loads only the fine-tuned weights, without the training framework.
"""
from collections import OrderedDict
from pathlib import Path

import torch
import torch.nn.functional as F
from torch import nn

SAMPLE_RATE = 24_000
WINDOW_SAMPLES = 5 * SAMPLE_RATE
PADDING_SAMPLES = 320
# Lightning's training-only mlconfig metadata can be read as an inert mapping.
_CheckpointConfig = OrderedDict


class FeatureConv(nn.Module):
    def __init__(self, inputs, kernel, stride, first):
        super().__init__()
        self.conv = nn.Conv1d(inputs, 512, kernel, stride, bias=False)
        self.layer_norm = nn.GroupNorm(512, 512) if first else nn.Identity()

    def forward(self, x):
        return F.gelu(self.layer_norm(self.conv(x)))


class FeatureExtractor(nn.Module):
    def __init__(self):
        super().__init__()
        kernels = (10, 3, 3, 3, 3, 2, 2)
        strides = (5, 2, 2, 2, 2, 2, 2)
        self.conv_layers = nn.ModuleList(
            FeatureConv(1 if i == 0 else 512, k, s, i == 0)
            for i, (k, s) in enumerate(zip(kernels, strides))
        )

    def forward(self, signal):
        x = signal.unsqueeze(1)
        for layer in self.conv_layers:
            x = layer(x)
        return x.transpose(1, 2)


class FeatureProjection(nn.Module):
    def __init__(self):
        super().__init__()
        self.layer_norm = nn.LayerNorm(512)
        self.projection = nn.Linear(512, 768)

    def forward(self, x):
        return self.projection(self.layer_norm(x))


class PositionalConv(nn.Module):
    def __init__(self):
        super().__init__()
        self.conv = nn.Conv1d(768, 768, 128, padding=64, groups=16)

    def forward(self, x):
        # The even kernel produces one final padded position.
        return F.gelu(self.conv(x.transpose(1, 2))[:, :, :-1]).transpose(1, 2)


class SelfAttention(nn.Module):
    def __init__(self):
        super().__init__()
        self.q_proj = nn.Linear(768, 768)
        self.k_proj = nn.Linear(768, 768)
        self.v_proj = nn.Linear(768, 768)
        self.out_proj = nn.Linear(768, 768)

    def forward(self, x):
        batch, steps, _ = x.shape
        q, k, v = (
            projection(x).reshape(batch, steps, 12, 64).transpose(1, 2)
            for projection in (self.q_proj, self.k_proj, self.v_proj)
        )
        y = F.scaled_dot_product_attention(q, k, v)
        return self.out_proj(y.transpose(1, 2).reshape(batch, steps, 768))


class FeedForward(nn.Module):
    def __init__(self):
        super().__init__()
        self.intermediate_dense = nn.Linear(768, 3072)
        self.output_dense = nn.Linear(3072, 768)

    def forward(self, x):
        return self.output_dense(F.gelu(self.intermediate_dense(x)))


class EncoderLayer(nn.Module):
    def __init__(self):
        super().__init__()
        self.attention = SelfAttention()
        self.layer_norm = nn.LayerNorm(768)
        self.feed_forward = FeedForward()
        self.final_layer_norm = nn.LayerNorm(768)

    def forward(self, x):
        x = self.layer_norm(x + self.attention(x))
        return self.final_layer_norm(x + self.feed_forward(x))


class Encoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.pos_conv_embed = PositionalConv()
        self.layer_norm = nn.LayerNorm(768)
        self.layers = nn.ModuleList(EncoderLayer() for _ in range(12))

    def forward(self, x):
        x = self.layer_norm(x + self.pos_conv_embed(x))
        for layer in self.layers:
            x = layer(x)
        return x


class MertEncoder(nn.Module):
    def __init__(self):
        super().__init__()
        # Stored by the checkpoint for training-time masking, disabled at inference.
        self.masked_spec_embed = nn.Parameter(torch.empty(768))
        self.feature_extractor = FeatureExtractor()
        self.feature_projection = FeatureProjection()
        self.encoder = Encoder()

    def forward(self, x):
        return self.encoder(self.feature_projection(self.feature_extractor(x)))


class GuitarSoloClassifier(nn.Module):
    def __init__(self):
        super().__init__()
        self.mert = MertEncoder()
        self.inst_cls_head = nn.Linear(768, 2)

    def forward(self, waveforms):
        """Return logits [non-guitar, guitar-solo] for [batch, 24 kHz mono samples]."""
        if waveforms.ndim == 3 and waveforms.shape[1] == 1:
            waveforms = waveforms.squeeze(1)
        if waveforms.ndim != 2 or waveforms.shape[1] == 0:
            raise ValueError("Expected one or more mono, non-empty audio windows.")
        width = waveforms.shape[1]
        if width <= WINDOW_SAMPLES:
            waveforms = F.pad(waveforms, (0, WINDOW_SAMPLES + PADDING_SAMPLES - width))
        elif width != WINDOW_SAMPLES + PADDING_SAMPLES:
            raise ValueError("Pass up to five seconds or a pre-padded 120320-sample window.")
        return self.inst_cls_head(self.mert(waveforms).mean(dim=1))

    @torch.inference_mode()
    def probabilities(self, waveforms):
        return self(waveforms).softmax(dim=-1)[:, 1]


def load_model(checkpoint_path: Path, device="cpu"):
    """Load the original Lightning archive or a locally extracted model state."""
    # Training metadata uses mlconfig's dict with a separate __immutable__ attribute.
    # OrderedDict supports both operations in the restricted weights-only unpickler.
    inert_global = (_CheckpointConfig, "mlconfig.config.Config")
    with torch.serialization.safe_globals([inert_global]):
        checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True, mmap=True)
    state = checkpoint.get("state_dict", checkpoint)
    weights = {k.removeprefix("model."): v for k, v in state.items()}
    positional = "mert.encoder.pos_conv_embed.conv."
    # HuBERT weights are normalized per kernel tap (weight_norm dimension 2).
    if positional + "weight_v" in weights:
        v = weights.pop(positional + "weight_v")
        g = weights.pop(positional + "weight_g")
        weights[positional + "weight"] = torch._weight_norm(v, g, 2)
    with torch.device("meta"):
        model = GuitarSoloClassifier()
    model.load_state_dict(weights, strict=True, assign=True)
    return model.eval().to(device=device, dtype=torch.float32)
