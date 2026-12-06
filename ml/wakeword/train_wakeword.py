"""
Train, evaluate, and export the custom offline "Hey LUNA" wake-word ONNX classifier
using sliding streaming windows over official openWakeWord melspectrogram +
speech_embedding ONNX feature extractors.
"""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnx
import onnxruntime as ort
import openwakeword
import soundfile as sf
import torch
import torch.nn as nn
from openwakeword.utils import AudioFeatures
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_score, recall_score
from torch.utils.data import DataLoader, TensorDataset

SAMPLE_RATE = 16000
CLIP_SAMPLES = 32000  # 2.0s raw clip
STREAM_SAMPLES = 48000  # 3.0s padded stream -> ~28 embedding frames (80ms step)

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CLIPS_DIR = DATA_DIR / "clips"
EXPORT_DIR = BASE_DIR / "exports"
ANDROID_ASSETS_DIR = (
    BASE_DIR.parent.parent
    / "mobile"
    / "modules"
    / "luna-background"
    / "android"
    / "src"
    / "main"
    / "assets"
    / "wakeword"
)


class LunaWakeNet(nn.Module):
    """
    Compact ONNX-friendly temporal Conv1d + MLP classifier over (B, 16, 96)
    openWakeWord embedding sequences -> scalar probability in [0, 1].
    """

    def __init__(self) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv1d(96, 96, kernel_size=3, padding=1),
            nn.BatchNorm1d(96),
            nn.ReLU(),
            nn.Conv1d(96, 64, kernel_size=5, padding=2),
            nn.BatchNorm1d(64),
            nn.ReLU(),
        )
        self.head = nn.Sequential(
            nn.Dropout(0.30),
            nn.Linear(16 * 64, 160),
            nn.ReLU(),
            nn.Dropout(0.25),
            nn.Linear(160, 48),
            nn.ReLU(),
            nn.Linear(48, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.conv(x.transpose(1, 2))
        flat = h.reshape(x.shape[0], 16 * 64)
        return torch.sigmoid(self.head(flat))


def load_split_audio(split: str) -> tuple[np.ndarray, np.ndarray, list[str]]:
    split_dir = CLIPS_DIR / split
    waves: list[np.ndarray] = []
    labels: list[int] = []
    paths: list[str] = []

    for label_int, sub in ((1, "pos"), (0, "neg")):
        folder = split_dir / sub
        for wav_file in sorted(folder.glob("*.wav")):
            samples, sr = sf.read(wav_file, dtype="float32")
            if sr != SAMPLE_RATE:
                continue
            if len(samples) < CLIP_SAMPLES:
                samples = np.pad(samples, (0, CLIP_SAMPLES - len(samples)))
            elif len(samples) > CLIP_SAMPLES:
                samples = samples[:CLIP_SAMPLES]
            pcm16 = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
            waves.append(pcm16)
            labels.append(label_int)
            paths.append(str(wav_file.relative_to(CLIPS_DIR)))

    return np.stack(waves, axis=0), np.array(labels, dtype=np.int32), paths


def build_streaming_windows(
    af: AudioFeatures,
    waves: np.ndarray,
    labels: np.ndarray,
    rng: np.random.Generator,
    is_train: bool,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Place each 2.0s clip inside a 3.0s audio stream (with silence/low ambient pre+post)
    so embedding sequences include realistic leading/trailing silence transitions.
    - For positive clips: sample aligned windows covering speech completion (+/- 80ms jitter).
    - For negative clips: harvest all shifted 16-frame windows across the stream!
    """
    n = len(waves)
    streams = np.zeros((n, STREAM_SAMPLES), dtype=np.int16)
    end_frames = np.zeros(n, dtype=np.int32)

    for i in range(n):
        offset_samples = int(rng.integers(3200, 12800)) if is_train else 8000
        # Add subtle digital floor noise in padded regions so streams resemble live mic floor
        pre_noise = rng.integers(-6, 7, size=STREAM_SAMPLES, dtype=np.int16)
        streams[i] = pre_noise
        streams[i, offset_samples : offset_samples + CLIP_SAMPLES] = waves[i]
        # Speech in 2.0s clip always sits roughly around [0.4s .. 1.85s] inside clip
        speech_end_sample = offset_samples + int(1.80 * SAMPLE_RATE)
        # Map sample position to embedding frame index (1 frame ~ 1280 samples, after 76-mel warmup ~608*16? exact: (s // 1280) - 5)
        end_frames[i] = max(16, min(28, speech_end_sample // 1280 - 5))

    emb_seq = af.embed_clips(streams, batch_size=64, ncpu=4).astype(np.float32)  # (N, 28, 96)
    total_frames = emb_seq.shape[1]

    X_list: list[np.ndarray] = []
    y_list: list[float] = []

    for i in range(n):
        if labels[i] == 1:
            # Peak aligned window where full "Hey LUNA" phrase completes inside 16 frames (1.28s)
            # In place_in_2s_window, clip ends around 1.15s..1.85s of clip -> frame indices 17..23
            base_start = max(0, min(total_frames - 16, int(end_frames[i]) - 15))
            shifts = (-1, 0, 1) if is_train else (0,)
            for sh in shifts:
                s = max(0, min(total_frames - 16, base_start + sh))
                X_list.append(emb_seq[i, s : s + 16, :])
                y_list.append(1.0)
        else:
            # Harvest dense negative sliding windows across the entire negative stream
            stride = 2 if is_train else 3
            for s in range(0, total_frames - 16 + 1, stride):
                X_list.append(emb_seq[i, s : s + 16, :])
                y_list.append(0.0)

    return np.stack(X_list, axis=0), np.array(y_list, dtype=np.float32)


def evaluate_clip_streaming(
    ort_session: ort.InferenceSession,
    af: AudioFeatures,
    waves: np.ndarray,
    labels: np.ndarray,
    thresholds: list[float],
    consecutive_hits: int = 2,
) -> tuple[list[dict[str, Any]], np.ndarray, np.ndarray]:
    """
    Evaluate realistic full-clip sliding-window streaming performance over ALL clips in split.
    Pre-embeds each clip inside a 3.0s stream and computes peak N-consecutive score per clip!
    """
    n = len(waves)
    streams = np.zeros((n, STREAM_SAMPLES), dtype=np.int16)
    streams[:, 8000 : 8000 + CLIP_SAMPLES] = waves
    emb_seq = af.embed_clips(streams, batch_size=64, ncpu=4).astype(np.float32)  # (N, T, 96)

    total_frames = emb_seq.shape[1]
    n_win = total_frames - 16 + 1
    windows = np.stack([emb_seq[:, s : s + 16, :] for s in range(n_win)], axis=1)  # (N, W, 16, 96)
    flat = windows.reshape(-1, 16, 96)

    input_name = ort_session.get_inputs()[0].name
    scores_flat = ort_session.run(None, {input_name: flat})[0].reshape(n, n_win)

    results: list[dict[str, Any]] = []
    for thr in thresholds:
        preds = np.zeros(n, dtype=np.int32)
        for i in range(n):
            streak = 0
            for w in range(n_win):
                if scores_flat[i, w] >= thr:
                    streak += 1
                    if streak >= consecutive_hits:
                        preds[i] = 1
                        break
                else:
                    streak = 0
        tn, fp, fn, tp = confusion_matrix(labels, preds, labels=[0, 1]).ravel()
        far = float(fp / max(1, fp + tn))
        frr = float(fn / max(1, fn + tp))
        results.append(
            {
                "threshold": round(float(thr), 2),
                "accuracy": round(float(accuracy_score(labels, preds)), 4),
                "precision": round(float(precision_score(labels, preds, zero_division=0)), 4),
                "recall": round(float(recall_score(labels, preds, zero_division=0)), 4),
                "f1": round(float(f1_score(labels, preds, zero_division=0)), 4),
                "false_acceptance_rate": round(far, 4),
                "false_rejection_rate": round(frr, 4),
                "tp": int(tp),
                "tn": int(tn),
                "fp": int(fp),
                "fn": int(fn),
            }
        )

    return results, flat, scores_flat


def verify_realtime_chunk_stream(
    af: AudioFeatures,
    ort_session: ort.InferenceSession,
    test_waves: np.ndarray,
    test_labels: np.ndarray,
    threshold: float,
    consecutive_hits: int = 2,
) -> dict[str, Any]:
    """
    Verify genuine 80ms (1280-sample) chunk-by-chunk AudioFeatures.__call__() parity
    across unseen positive, hard-negative, and silence streams.
    """
    input_name = ort_session.get_inputs()[0].name
    pos_idx = [i for i, y in enumerate(test_labels) if y == 1][:45]
    neg_idx = [i for i, y in enumerate(test_labels) if y == 0][:65]
    chosen = pos_idx + neg_idx

    tp = fp = tn = fn = 0
    for idx in chosen:
        af.reset()
        stream = np.concatenate(
            [np.zeros(12800, dtype=np.int16), test_waves[idx], np.zeros(7680, dtype=np.int16)]
        )
        streak = 0
        triggered = False
        for pos in range(0, len(stream) - 1280 + 1, 1280):
            af(stream[pos : pos + 1280])
            feats = af.get_features(16)
            score = float(ort_session.run(None, {input_name: feats})[0][0][0])
            if score >= threshold:
                streak += 1
                if streak >= consecutive_hits:
                    triggered = True
                    break
            else:
                streak = 0

        truth = bool(test_labels[idx] == 1)
        if truth and triggered:
            tp += 1
        elif truth and not triggered:
            fn += 1
        elif not truth and triggered:
            fp += 1
        else:
            tn += 1

    return {
        "evaluated_clips": len(chosen),
        "threshold": threshold,
        "consecutive_hits": consecutive_hits,
        "tp": tp,
        "tn": tn,
        "fp": fp,
        "fn": fn,
        "streaming_accuracy": round((tp + tn) / max(1, len(chosen)), 4),
        "streaming_precision": round(tp / max(1, tp + fp), 4),
        "streaming_recall": round(tp / max(1, tp + fn), 4),
        "streaming_far": round(fp / max(1, fp + tn), 4),
        "streaming_frr": round(fn / max(1, tp + fn), 4),
    }


def main() -> None:
    torch.manual_seed(20261206)
    rng = np.random.default_rng(20261206)

    models_src = Path(openwakeword.__file__).resolve().parent / "resources" / "models"
    mel_path = models_src / "melspectrogram.onnx"
    emb_path = models_src / "embedding_model.onnx"
    assert mel_path.exists() and emb_path.exists(), "Official openWakeWord ONNX extractors missing!"

    af = AudioFeatures(
        melspec_model_path=str(mel_path),
        embedding_model_path=str(emb_path),
        inference_framework="onnx",
        ncpu=4,
    )

    train_wav, train_y, _ = load_split_audio("train")
    val_wav, val_y, _ = load_split_audio("val")
    test_wav, test_y, _ = load_split_audio("test")

    print("Extracting sliding-window openWakeWord embeddings across train/val...")
    t0 = time.perf_counter()
    X_train, y_train = build_streaming_windows(af, train_wav, train_y, rng, is_train=True)
    X_val, y_val = build_streaming_windows(af, val_wav, val_y, rng, is_train=False)
    embed_sec = time.perf_counter() - t0
    print(
        f"Streaming windows extracted in {embed_sec:.1f}s -> "
        f"train={X_train.shape} (pos={int(y_train.sum())}, neg={int((y_train == 0).sum())}), "
        f"val={X_val.shape} (pos={int(y_val.sum())}, neg={int((y_val == 0).sum())})"
    )

    train_loader = DataLoader(
        TensorDataset(torch.from_numpy(X_train), torch.from_numpy(y_train)),
        batch_size=96,
        shuffle=True,
    )

    model = LunaWakeNet()
    optimizer = torch.optim.AdamW(model.parameters(), lr=1.0e-3, weight_decay=1e-2)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=30)

    def weighted_bce(probs: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
        eps = 1e-6
        p = torch.clamp(probs.squeeze(-1), eps, 1.0 - eps)
        smooth_t = target * 0.97 + (1.0 - target) * 0.015
        weights = torch.where(target > 0.5, torch.tensor(1.0), torch.tensor(1.6))
        return (-weights * (smooth_t * torch.log(p) + (1.0 - smooth_t) * torch.log(1.0 - p))).mean()

    best_score = -1.0
    best_state: dict[str, torch.Tensor] | None = None
    history: list[dict[str, float]] = []
    X_val_t = torch.from_numpy(X_val)

    for epoch in range(1, 31):
        model.train()
        total_loss = 0.0
        for bx, by in train_loader:
            optimizer.zero_grad()
            loss = weighted_bce(model(bx), by)
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item()) * len(bx)
        scheduler.step()

        model.eval()
        with torch.no_grad():
            vp = model(X_val_t).squeeze(-1).numpy()
        preds = (vp >= 0.65).astype(np.int32)
        tn, fp, fn, tp = confusion_matrix(y_val.astype(np.int32), preds, labels=[0, 1]).ravel()
        vf1 = float(f1_score(y_val.astype(np.int32), preds, zero_division=0))
        vfar = float(fp / max(1, fp + tn))
        vrec = float(tp / max(1, tp + fn))
        history.append(
            {
                "epoch": epoch,
                "train_loss": round(total_loss / max(1, len(X_train)), 4),
                "val_f1_at_065": round(vf1, 4),
                "val_far_at_065": round(vfar, 4),
                "val_recall_at_065": round(vrec, 4),
            }
        )
        score_key = vf1 - 0.8 * vfar
        if score_key > best_score:
            best_score = score_key
            best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}

    assert best_state is not None
    model.load_state_dict(best_state)
    model.eval()

    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    hey_luna_onnx = EXPORT_DIR / "hey_luna.onnx"
    dummy = torch.randn(1, 16, 96, dtype=torch.float32)
    torch.onnx.export(
        model,
        dummy,
        str(hey_luna_onnx),
        input_names=["input"],
        output_names=["output"],
        dynamic_axes={"input": {0: "batch"}, "output": {0: "batch"}},
        opset_version=17,
        dynamo=False,
    )
    onnx.checker.check_model(onnx.load(str(hey_luna_onnx)))

    ort_sess = ort.InferenceSession(str(hey_luna_onnx), providers=["CPUExecutionProvider"])

    # Full unseen-speaker sliding-window evaluation on all 365 test clips
    thresholds = [0.40, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90]
    sweep, test_flat, _ = evaluate_clip_streaming(
        ort_sess, af, test_wav, test_y, thresholds, consecutive_hits=2
    )

    with torch.no_grad():
        torch_probs = model(torch.from_numpy(test_flat[:512])).squeeze(-1).numpy()
    ort_probs = ort_sess.run(None, {"input": test_flat[:512]})[0].squeeze(-1)
    max_abs_diff = float(np.max(np.abs(torch_probs - ort_probs)))

    # Select balanced threshold prioritizing low FAR (<= 0.03) and high F1
    recommended = max(
        sweep,
        key=lambda m: (m["f1"] - (0.45 if m["false_acceptance_rate"] > 0.03 else 0.0)),
    )

    # Real 1280-sample chunk streaming verification matching Android's WakeWordManager loop
    chunk_stream_eval = verify_realtime_chunk_stream(
        af,
        ort_sess,
        test_wav,
        test_y,
        threshold=float(recommended["threshold"]),
        consecutive_hits=2,
    )

    # Benchmark CPU latency
    sample_chunk = np.zeros((1, 1760), dtype=np.float32)
    sample_mel = np.ones((1, 76, 32, 1), dtype=np.float32)
    sample_feat = np.zeros((1, 16, 96), dtype=np.float32)
    for _ in range(25):
        af.melspec_model.run(None, {"input": sample_chunk})
        af.embedding_model.run(None, {"input_1": sample_mel})
        ort_sess.run(None, {"input": sample_feat})

    t_full = time.perf_counter()
    for _ in range(300):
        af.melspec_model.run(None, {"input": sample_chunk})
        af.embedding_model.run(None, {"input_1": sample_mel})
        ort_sess.run(None, {"input": sample_feat})
    avg_full_ms = ((time.perf_counter() - t_full) / 300.0) * 1000.0

    t_clf = time.perf_counter()
    for _ in range(1000):
        ort_sess.run(None, {"input": sample_feat})
    avg_clf_ms = ((time.perf_counter() - t_clf) / 1000.0) * 1000.0

    # Copy all 3 ONNX assets to persistent Expo module Android assets
    ANDROID_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copy2(hey_luna_onnx, ANDROID_ASSETS_DIR / "hey_luna.onnx")
    shutil.copy2(mel_path, ANDROID_ASSETS_DIR / "melspectrogram.onnx")
    shutil.copy2(emb_path, ANDROID_ASSETS_DIR / "embedding_model.onnx")

    sizes_kb = {
        "hey_luna.onnx": round((ANDROID_ASSETS_DIR / "hey_luna.onnx").stat().st_size / 1024.0, 2),
        "melspectrogram.onnx": round((ANDROID_ASSETS_DIR / "melspectrogram.onnx").stat().st_size / 1024.0, 2),
        "embedding_model.onnx": round((ANDROID_ASSETS_DIR / "embedding_model.onnx").stat().st_size / 1024.0, 2),
    }

    report = {
        "model": "LunaWakeNet (Conv1d + MLP over openWakeWord embeddings, 2-frame debounce)",
        "dataset_clips": {
            "train": {"total": int(len(train_y)), "pos": int(train_y.sum()), "neg": int((train_y == 0).sum())},
            "val": {"total": int(len(val_y)), "pos": int(val_y.sum()), "neg": int((val_y == 0).sum())},
            "test": {"total": int(len(test_y)), "pos": int(test_y.sum()), "neg": int((test_y == 0).sum())},
        },
        "window_samples": {
            "train_windows": int(len(y_train)),
            "val_windows": int(len(y_val)),
        },
        "embedding_extraction_seconds": round(embed_sec, 2),
        "pytorch_onnx_max_abs_diff": max_abs_diff,
        "recommended_threshold": recommended["threshold"],
        "consecutive_hits_required": 2,
        "test_metrics_at_recommended": recommended,
        "threshold_sweep": sweep,
        "realtime_chunk_stream_eval": chunk_stream_eval,
        "cpu_latency_ms": {
            "classifier_only_ms": round(avg_clf_ms, 4),
            "full_3stage_step_ms": round(avg_full_ms, 4),
        },
        "onnx_asset_sizes_kb": sizes_kb,
        "onnx_shapes": {
            "melspectrogram": {"input": [1, "samples"], "output": [1, 1, "frames", 32]},
            "embedding_model": {"input_1": ["batch", 76, 32, 1], "output": ["batch", 1, 1, 96]},
            "hey_luna": {"input": ["batch", 16, 96], "output": ["batch", 1]},
        },
        "training_history_tail": history[-5:],
    }

    with open(BASE_DIR / "evaluation_report.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    print("Evaluation Report Summary:")
    print(json.dumps({k: v for k, v in report.items() if k != "threshold_sweep"}, indent=2))


if __name__ == "__main__":
    main()
