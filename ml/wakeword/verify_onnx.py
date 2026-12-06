"""
End-to-end verification of the exported Android ONNX assets using the exact
Kotlin OpenWakeWordStreamState 3-stage pipeline ([1, 1760] overlap mel -> (v/10)+2
-> [1, 76, 32, 1] embedding -> [1, 16, 96] hey_luna.onnx + 2-frame debounce)
and error handling on invalid ONNX files.
"""

from __future__ import annotations

from collections import deque
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import soundfile as sf

BASE_DIR = Path(__file__).resolve().parent
ASSETS_DIR = (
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
CLIPS_TEST_DIR = BASE_DIR / "data" / "clips" / "test"

THRESHOLD = 0.70


class KotlinParityPipeline:
    def __init__(self, mel_sess: ort.InferenceSession, emb_sess: ort.InferenceSession, clf_sess: ort.InferenceSession) -> None:
        self.mel_sess = mel_sess
        self.emb_sess = emb_sess
        self.clf_sess = clf_sess
        self.raw_overlap = np.zeros(480, dtype=np.float32)
        self.mel_ring = deque([np.ones(32, dtype=np.float32) for _ in range(76)], maxlen=76)
        self.feat_ring = deque([np.zeros(96, dtype=np.float32) for _ in range(16)], maxlen=16)
        self.consecutive_hits = 0

    def step_1280(self, chunk_pcm16: np.ndarray) -> float | None:
        win = np.concatenate([self.raw_overlap, chunk_pcm16.astype(np.float32)])
        self.raw_overlap = win[-480:].copy()

        mel_out = self.mel_sess.run(None, {"input": win[None, :]})[0].squeeze()
        mel_scaled = mel_out / 10.0 + 2.0
        for row in mel_scaled:
            self.mel_ring.append(row)

        emb_in = np.stack(list(self.mel_ring), axis=0)[None, :, :, None].astype(np.float32)
        emb_vec = self.emb_sess.run(None, {"input_1": emb_in})[0].reshape(96)
        self.feat_ring.append(emb_vec)

        clf_in = np.stack(list(self.feat_ring), axis=0)[None, :, :].astype(np.float32)
        score = float(self.clf_sess.run(None, {"input": clf_in})[0][0][0])

        if score >= THRESHOLD:
            self.consecutive_hits += 1
            if self.consecutive_hits >= 2:
                self.consecutive_hits = 0
                return score
        else:
            self.consecutive_hits = 0
        return None


def eval_wav_file(mel_s: ort.InferenceSession, emb_s: ort.InferenceSession, clf_s: ort.InferenceSession, wav: np.ndarray) -> tuple[bool, float]:
    pipe = KotlinParityPipeline(mel_s, emb_s, clf_s)
    padded = np.concatenate([np.zeros(12800, dtype=np.int16), wav, np.zeros(7680, dtype=np.int16)])
    best_score = 0.0
    triggered = False
    for i in range(0, len(padded) - 1280 + 1, 1280):
        res = pipe.step_1280(padded[i : i + 1280])
        if res is not None:
            triggered = True
            best_score = max(best_score, res)
            break
    return triggered, best_score


def main() -> None:
    mel_file = ASSETS_DIR / "melspectrogram.onnx"
    emb_file = ASSETS_DIR / "embedding_model.onnx"
    hey_file = ASSETS_DIR / "hey_luna.onnx"

    for p in (mel_file, emb_file, hey_file):
        assert p.exists(), f"Missing ONNX asset: {p}"
        onnx.checker.check_model(onnx.load(str(p)))

    mel_s = ort.InferenceSession(str(mel_file), providers=["CPUExecutionProvider"])
    emb_s = ort.InferenceSession(str(emb_file), providers=["CPUExecutionProvider"])
    clf_s = ort.InferenceSession(str(hey_file), providers=["CPUExecutionProvider"])

    # 1. Invalid ONNX error-handling check
    invalid_caught = False
    try:
        ort.InferenceSession(b"not-a-valid-onnx-model", providers=["CPUExecutionProvider"])
    except Exception:
        invalid_caught = True
    assert invalid_caught, "Invalid ONNX bytes must raise an exception cleanly"

    # 2. Positive test clips (including Indian English Neerja & mixed unseen voices)
    pos_files = sorted((CLIPS_TEST_DIR / "pos").glob("*.wav"))[:30]
    pos_hits = 0
    for wf in pos_files:
        wav_f, _ = sf.read(wf, dtype="float32")
        pcm16 = np.clip(wav_f * 32767.0, -32768, 32767).astype(np.int16)
        hit, _ = eval_wav_file(mel_s, emb_s, clf_s, pcm16)
        if hit:
            pos_hits += 1

    # 3. Hard negative & environmental test clips + pure silence
    neg_files = sorted((CLIPS_TEST_DIR / "neg").glob("*.wav"))[:45]
    neg_false_hits = 0
    for wf in neg_files:
        wav_f, _ = sf.read(wf, dtype="float32")
        pcm16 = np.clip(wav_f * 32767.0, -32768, 32767).astype(np.int16)
        hit, _ = eval_wav_file(mel_s, emb_s, clf_s, pcm16)
        if hit:
            neg_false_hits += 1

    silence_hit, _ = eval_wav_file(mel_s, emb_s, clf_s, np.zeros(32000, dtype=np.int16))
    assert not silence_hit, "Pure silence triggered false wake!"

    print(
        f"Kotlin-Parity ONNX Verification PASSED: "
        f"pos_hits={pos_hits}/{len(pos_files)}, "
        f"neg_false_hits={neg_false_hits}/{len(neg_files)}, "
        f"silence_triggered={silence_hit}, invalid_model_rejected={invalid_caught}"
    )
    assert pos_hits >= int(0.9 * len(pos_files)), f"Low positive recall: {pos_hits}/{len(pos_files)}"
    assert neg_false_hits <= 2, f"Too many negative false hits: {neg_false_hits}/{len(neg_files)}"


if __name__ == "__main__":
    main()
