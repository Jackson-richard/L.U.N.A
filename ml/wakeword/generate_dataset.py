"""
Generate speaker-disjoint, multi-accent training/validation/test audio datasets
for the custom "Hey LUNA" wake-word model (16kHz mono PCM16, 2.0-second windows).
"""

from __future__ import annotations

import asyncio
import io
import json
import math
import random
from pathlib import Path
from typing import Any

import av
import edge_tts
import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, lfilter

SAMPLE_RATE = 16000
CLIP_SECONDS = 2.0
CLIP_SAMPLES = int(SAMPLE_RATE * CLIP_SECONDS)

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"

POSITIVE_PHRASES = [
    "Hey LUNA",
    "Hey, LUNA!",
    "Hey Luna?",
    "Hey, Luna.",
]

HARD_NEGATIVE_PHRASES = [
    "Hey Lunar",
    "Hey Lina",
    "Hey Anna",
    "Hey Lulu",
    "Hey Laura",
    "Hey Mona",
    "Hey Nolan",
    "Luna",
    "Luna tonight",
    "Where is Luna",
    "My friend Luna",
    "Look at the lunar eclipse",
    "Luna module check",
    "Do not call Luna yet",
    "Lunatic fringe",
    "Hey Siri",
    "Hey Google",
    "Okay assistant",
    "Hello Luna",
    "Hey look at that",
    "Hey do that now",
    "Good morning everyone on the news",
    "What is the weather forecast tomorrow",
    "Play acoustic guitar music quietly",
    "Turn off the living room lights",
    "Remind me to finish my assignment",
    "Wait a minute before starting",
    "Television commentary continues tonight",
]

SPEED_PITCH_PRESETS = [
    ("+0%", "+0Hz"),
    ("-15%", "+0Hz"),
    ("+15%", "+0Hz"),
    ("+0%", "-10Hz"),
    ("+0%", "+10Hz"),
    ("+10%", "+6Hz"),
    ("-10%", "-6Hz"),
]


def decode_mp3_to_mono16k(mp3_bytes: bytes) -> np.ndarray:
    resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
    chunks: list[np.ndarray] = []
    with av.open(io.BytesIO(mp3_bytes), format="mp3") as container:
        stream = container.streams.audio[0]
        for frame in container.decode(stream):
            for resampled in resampler.resample(frame):
                arr = resampled.to_ndarray().reshape(-1).astype(np.float32) / 32768.0
                chunks.append(arr)
    for resampled in resampler.resample(None):
        arr = resampled.to_ndarray().reshape(-1).astype(np.float32) / 32768.0
        chunks.append(arr)
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    audio = np.concatenate(chunks)
    # Trim leading/trailing near-silence
    mask = np.abs(audio) > 0.008
    if np.any(mask):
        idx = np.where(mask)[0]
        start = max(0, int(idx[0]) - int(0.04 * SAMPLE_RATE))
        end = min(len(audio), int(idx[-1]) + int(0.06 * SAMPLE_RATE))
        audio = audio[start:end]
    return audio


async def synth_phrase(
    sem: asyncio.Semaphore,
    text: str,
    voice: str,
    rate: str,
    pitch: str,
    out_path: Path,
) -> bool:
    if out_path.exists():
        return True
    out_path.parent.mkdir(parents=True, exist_ok=True)
    async with sem:
        for attempt in range(3):
            try:
                comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
                buf = bytearray()
                async for chunk in comm.stream():
                    if chunk["type"] == "audio":
                        buf.extend(chunk["data"])
                if len(buf) < 256:
                    continue
                samples = decode_mp3_to_mono16k(bytes(buf))
                if len(samples) < int(0.2 * SAMPLE_RATE):
                    continue
                sf.write(out_path, np.clip(samples, -1.0, 1.0), SAMPLE_RATE, subtype="PCM_16")
                return True
            except Exception:
                await asyncio.sleep(0.5 * (attempt + 1))
    return False


def pink_noise(rng: np.random.Generator, n: int) -> np.ndarray:
    white = rng.standard_normal(n).astype(np.float32)
    b, a = butter(1, 0.08, btype="low")
    colored = lfilter(b, a, white).astype(np.float32)
    colored = colored * 0.7 + white * 0.3
    peak = np.max(np.abs(colored)) + 1e-6
    return colored / peak


def tv_music_bed(rng: np.random.Generator, n: int) -> np.ndarray:
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    f1 = rng.uniform(140, 420)
    f2 = rng.uniform(500, 1800)
    tones = (
        0.35 * np.sin(2 * math.pi * f1 * t)
        + 0.25 * np.sin(2 * math.pi * f2 * t)
        + 0.40 * pink_noise(rng, n)
    ).astype(np.float32)
    peak = np.max(np.abs(tones)) + 1e-6
    return tones / peak


def apply_simple_reverb(rng: np.random.Generator, audio: np.ndarray) -> np.ndarray:
    rir_len = int(SAMPLE_RATE * rng.uniform(0.06, 0.16))
    t = np.linspace(0.0, 1.0, rir_len, dtype=np.float32)
    decay = np.exp(-t * rng.uniform(4.0, 9.0))
    rir = rng.standard_normal(rir_len).astype(np.float32) * decay * 0.18
    rir[0] = 1.0
    wet = fftconvolve(audio, rir, mode="full")[: len(audio)].astype(np.float32)
    peak = max(1.0, float(np.max(np.abs(wet))))
    return (wet / peak).astype(np.float32)


def place_in_2s_window(
    rng: np.random.Generator,
    utterance: np.ndarray,
    add_noise: bool,
    snr_db: float,
    distance_gain: float,
    with_reverb: bool,
) -> np.ndarray:
    clip = np.zeros(CLIP_SAMPLES, dtype=np.float32)
    if len(utterance) >= CLIP_SAMPLES - int(0.15 * SAMPLE_RATE):
        utterance = utterance[: CLIP_SAMPLES - int(0.15 * SAMPLE_RATE)]

    # End phrase near 1.15s..1.85s inside the 2.0s window so streaming window triggers reliably
    max_start = max(int(0.08 * SAMPLE_RATE), CLIP_SAMPLES - len(utterance) - int(0.12 * SAMPLE_RATE))
    min_start = max(int(0.05 * SAMPLE_RATE), int(0.35 * SAMPLE_RATE))
    if min_start >= max_start:
        start = max(0, max_start)
    else:
        start = int(rng.integers(min_start, max_start + 1))

    proc = utterance.copy()
    if with_reverb:
        proc = apply_simple_reverb(rng, proc)
    # Normalize speech segment cleanly before applying mic distance gain
    speech_rms = float(np.sqrt(np.mean(proc**2))) + 1e-6
    proc = np.clip(proc * (0.14 / speech_rms) * distance_gain, -0.95, 0.95)
    clip[start : start + len(proc)] = proc

    if add_noise:
        bed = (
            tv_music_bed(rng, CLIP_SAMPLES)
            if rng.random() < 0.45
            else pink_noise(rng, CLIP_SAMPLES)
        )
        sig_rms = float(np.sqrt(np.mean(proc**2))) + 1e-6
        noise_rms = float(np.sqrt(np.mean(bed**2))) + 1e-6
        target_noise_rms = sig_rms / (10 ** (snr_db / 20.0))
        clip = clip + bed * (target_noise_rms / noise_rms)

    return np.clip(clip, -0.98, 0.98).astype(np.float32)


async def build_voice_splits() -> dict[str, list[dict[str, str]]]:
    all_voices = await edge_tts.list_voices()
    en_voices = [
        v
        for v in all_voices
        if v["Locale"].startswith("en-")
        and any(tag in v["Locale"] for tag in ("en-IN", "en-US", "en-GB", "en-AU", "en-CA", "en-SG", "en-IE", "en-ZA", "en-NZ"))
    ]
    in_voices = [v for v in en_voices if v["Locale"] == "en-IN"]
    other_voices = [v for v in en_voices if v["Locale"] != "en-IN"]

    # Guarantee Indian English & mixed male/female accents across train/val/test without speaker overlap
    train: list[dict[str, str]] = []
    val: list[dict[str, str]] = []
    test: list[dict[str, str]] = []

    for i, v in enumerate(in_voices):
        if i % 2 == 0:
            train.append(v)
        else:
            test.append(v)
    if not val and len(train) > 1:
        val.append(train.pop())

    rng = random.Random(42)
    other_sorted = sorted(other_voices, key=lambda item: item["ShortName"])
    rng.shuffle(other_sorted)
    train.extend(other_sorted[:14])
    val.extend(other_sorted[14:20])
    test.extend(other_sorted[20:26])

    return {"train": train, "val": val, "test": test}


async def main() -> None:
    splits = await build_voice_splits()
    sem = asyncio.Semaphore(6)

    raw_dir = DATA_DIR / "raw"
    clips_dir = DATA_DIR / "clips"
    rng = np.random.default_rng(20261206)

    manifest: dict[str, Any] = {
        "sample_rate": SAMPLE_RATE,
        "clip_seconds": CLIP_SECONDS,
        "splits": {},
    }

    for split_name, voices in splits.items():
        manifest["splits"][split_name] = {
            "voices": [
                {"name": v["ShortName"], "locale": v["Locale"], "gender": v["Gender"]}
                for v in voices
            ],
            "pos_clips": 0,
            "neg_clips": 0,
        }

        tasks = []
        raw_files: list[tuple[str, Path]] = []

        # Positive utterances: synthesize across rate & pitch combos for all split voices
        for v in voices:
            for p_idx, phrase in enumerate(POSITIVE_PHRASES):
                for s_idx, (rate, pitch) in enumerate(SPEED_PITCH_PRESETS):
                    if split_name != "train" and s_idx >= 4:
                        continue
                    out = raw_dir / split_name / "pos" / f"{v['ShortName']}_p{p_idx}_s{s_idx}.wav"
                    raw_files.append(("pos", out))
                    tasks.append(synth_phrase(sem, phrase, v["ShortName"], rate, pitch, out))

        # Hard negative utterances across voices
        for v_idx, v in enumerate(voices):
            for n_idx, phrase in enumerate(HARD_NEGATIVE_PHRASES):
                if split_name == "train" and (v_idx + n_idx) % 2 == 1:
                    continue
                if split_name != "train" and (v_idx + n_idx) % 3 != 0:
                    continue
                rate, pitch = SPEED_PITCH_PRESETS[(v_idx + n_idx) % 3]
                out = raw_dir / split_name / "neg" / f"{v['ShortName']}_n{n_idx}.wav"
                raw_files.append(("neg", out))
                tasks.append(synth_phrase(sem, phrase, v["ShortName"], rate, pitch, out))

        print(f"[{split_name}] Synthesizing up to {len(tasks)} TTS utterances via {len(voices)} voices...")
        await asyncio.gather(*tasks)

        # Build augmented 2.0s clips into clips_dir/<split>/{pos,neg}
        pos_out_dir = clips_dir / split_name / "pos"
        neg_out_dir = clips_dir / split_name / "neg"
        pos_out_dir.mkdir(parents=True, exist_ok=True)
        neg_out_dir.mkdir(parents=True, exist_ok=True)

        pos_count = 0
        neg_count = 0
        augs_per_pos = 4 if split_name == "train" else 2
        augs_per_neg = 2 if split_name == "train" else 1

        for label, wav_path in raw_files:
            if not wav_path.exists():
                continue
            samples, sr = sf.read(wav_path, dtype="float32")
            if sr != SAMPLE_RATE or len(samples) < int(0.2 * SAMPLE_RATE):
                continue

            n_augs = augs_per_pos if label == "pos" else augs_per_neg
            for a_idx in range(n_augs):
                is_clean = a_idx == 0
                snr = float(rng.uniform(8.0, 24.0))
                dist_gain = 1.0 if is_clean else float(rng.uniform(0.32, 1.05))
                reverb = (not is_clean) and (rng.random() < 0.5)
                clip = place_in_2s_window(
                    rng=rng,
                    utterance=samples,
                    add_noise=not is_clean,
                    snr_db=snr,
                    distance_gain=dist_gain,
                    with_reverb=reverb,
                )
                target_dir = pos_out_dir if label == "pos" else neg_out_dir
                clip_path = target_dir / f"{wav_path.stem}_a{a_idx}.wav"
                sf.write(clip_path, clip, SAMPLE_RATE, subtype="PCM_16")
                if label == "pos":
                    pos_count += 1
                else:
                    neg_count += 1

        # Add pure environmental / silence / TV music negatives
        env_neg_count = 200 if split_name == "train" else 75
        for e_idx in range(env_neg_count):
            mode = e_idx % 4
            if mode == 0:
                clip = np.zeros(CLIP_SAMPLES, dtype=np.float32)  # pure silence
            elif mode == 1:
                clip = pink_noise(rng, CLIP_SAMPLES) * float(rng.uniform(0.01, 0.25))
            elif mode == 2:
                clip = tv_music_bed(rng, CLIP_SAMPLES) * float(rng.uniform(0.05, 0.35))
            else:
                clip = rng.standard_normal(CLIP_SAMPLES).astype(np.float32) * float(rng.uniform(0.002, 0.08))
            sf.write(neg_out_dir / f"env_neg_{e_idx}.wav", np.clip(clip, -0.98, 0.98), SAMPLE_RATE, subtype="PCM_16")
            neg_count += 1

        manifest["splits"][split_name]["pos_clips"] = pos_count
        manifest["splits"][split_name]["neg_clips"] = neg_count
        print(f"[{split_name}] Ready: pos_clips={pos_count}, neg_clips={neg_count}")

    with open(DATA_DIR / "dataset_manifest.json", "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"Saved dataset manifest to {DATA_DIR / 'dataset_manifest.json'}")


if __name__ == "__main__":
    asyncio.run(main())
