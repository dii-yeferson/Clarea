"""Preprocesamiento de captura alineado con las celdas auditadas 03–13."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps
from scipy.integrate import trapezoid
from scipy.signal import detrend, welch

from .errors import InputQualityError

cv2.setNumThreads(1)

NAIL_FEATURE_PREFIX = "dedo_"
PALM_FEATURE_PREFIX = "palma_central_"
YEMA_FEATURE_NAMES = (
    "yema_r_dc",
    "yema_r_ac_std",
    "yema_r_ac_dc",
    "yema_r_potencia_07_3",
    "yema_r_fraccion_potencia_07_3",
)
MAX_IMAGE_SIDE = 512
CNN_SIZE = 224
CNN_CROP_SIZE = 200
PALM_FRAME_FRACTIONS = (0.5, 0.7, 0.9)
YEMA_WINDOW_SECONDS = 8.0
YEMA_RED_FLOOR = 5.0 / 255.0


def _features_region(rgb: np.ndarray, prefix: str) -> dict[str, float]:
    """Replica la extracción de 53 características usada en las regiones RGB."""
    a = rgb.astype(np.float32) / 255.0
    h, w = a.shape[:2]
    interior = a[
        int(0.10 * h) : max(int(0.10 * h) + 2, int(0.72 * h)),
        int(0.30 * w) : max(int(0.30 * w) + 2, int(0.70 * w)),
    ]
    pix = interior.reshape(-1, 3)
    if len(pix) < 40:
        raise InputQualityError("La región útil de la captura es insuficiente.")

    lab = cv2.cvtColor(pix[:, None, :], cv2.COLOR_RGB2LAB)[:, 0, :]
    hsv = cv2.cvtColor(pix[:, None, :], cv2.COLOR_RGB2HSV)[:, 0, :]
    chroma = pix / (pix.sum(axis=1, keepdims=True) + 1e-6)
    channels = {
        "rgb_r": pix[:, 0],
        "rgb_g": pix[:, 1],
        "rgb_b": pix[:, 2],
        "lab_l": lab[:, 0],
        "lab_a": lab[:, 1],
        "lab_b": lab[:, 2],
        "hsv_s": hsv[:, 1],
        "hsv_v": hsv[:, 2],
        "croma_r": chroma[:, 0],
        "croma_g": chroma[:, 1],
        "croma_b": chroma[:, 2],
        "ratio_rg": pix[:, 0] / (pix[:, 1] + 1e-3),
        "ratio_bg": pix[:, 2] / (pix[:, 1] + 1e-3),
    }
    features: dict[str, float] = {}
    for name, values in channels.items():
        for suffix, value in zip(("q10", "mediana", "q90"), np.quantile(values, [0.1, 0.5, 0.9])):
            features[f"{prefix}{name}_{suffix}"] = float(value)
    features[f"{prefix}hue_seno_media"] = float(np.sin(np.deg2rad(hsv[:, 0])).mean())
    features[f"{prefix}hue_coseno_media"] = float(np.cos(np.deg2rad(hsv[:, 0])).mean())

    gray = cv2.cvtColor((interior * 255).astype("uint8"), cv2.COLOR_RGB2GRAY).astype(float) / 255.0
    gx = cv2.Sobel(gray, cv2.CV_64F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_64F, 0, 1, ksize=3)
    magnitude = np.hypot(gx, gy)
    features[f"{prefix}gradiente_mediana"] = float(np.median(magnitude))
    features[f"{prefix}gradiente_q90"] = float(np.quantile(magnitude, 0.9))

    center = gray[1:-1, 1:-1]
    neighbors = [
        gray[:-2, :-2],
        gray[:-2, 1:-1],
        gray[:-2, 2:],
        gray[1:-1, 2:],
        gray[2:, 2:],
        gray[2:, 1:-1],
        gray[2:, :-2],
        gray[1:-1, :-2],
    ]
    bits = np.stack([neighbor >= center for neighbor in neighbors], axis=0)
    changes = np.sum(bits != np.roll(bits, 1, axis=0), axis=0)
    uniform = np.where(changes <= 2, bits.sum(axis=0), 9)
    hist = np.bincount(uniform.ravel(), minlength=10) / uniform.size
    features.update({f"{prefix}lbp_uniforme_{i}": float(value) for i, value in enumerate(hist)})
    if len(features) != 53:
        raise RuntimeError("El extractor de región no generó las 53 características esperadas.")
    if not np.isfinite(np.asarray(list(features.values()), dtype=np.float64)).all():
        raise InputQualityError("La región generó medidas no válidas.")
    return features


def _read_model_rgb(path: Path, max_side: int = MAX_IMAGE_SIDE) -> tuple[Image.Image, np.ndarray]:
    try:
        with Image.open(path) as source:
            if source.width*source.height>16_000_000:
                raise InputQualityError('Usa una fotografía de hasta 16 megapíxeles.')
            image = ImageOps.exif_transpose(source).convert("RGB")
    except Exception as exc:
        raise InputQualityError("No se pudo leer la fotografía.") from exc
    original = image.size
    if min(original) < 16:
        raise InputQualityError("La resolución de la fotografía es insuficiente.")
    image.thumbnail((max_side, max_side), Image.Resampling.BILINEAR)
    return image, np.asarray(image)


def propose_nail_region(rgb: np.ndarray) -> dict[str, Any]:
    """Copia literalmente los límites conservadores de la propuesta de dedo de la celda 03."""
    h, w = rgb.shape[:2]
    channels = rgb.astype(np.float32)
    r, g, b = channels[..., 0], channels[..., 1], channels[..., 2]
    mask = ((r > 1.03 * g) & (r > 1.08 * b) & (r > 35) & (g > 20)).astype("uint8")
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    if count < 2:
        return {"status": "abstain", "reason": "sin región central plausible", "bbox": None}
    component = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    mask = (labels == component).astype("uint8")
    center = mask[:, int(0.35 * w) : int(0.65 * w)]
    rows = np.flatnonzero(center.sum(axis=1) >= max(3, int(0.015 * w)))
    rows = rows[(rows > 0.20 * h) & (rows < 0.80 * h)]
    if not len(rows):
        return {"status": "abstain", "reason": "sin región central plausible", "bbox": None}
    tip = int(rows[0])
    ys, xs = np.where(mask[tip : min(h, tip + int(0.055 * h)), int(0.35 * w) : int(0.65 * w)])
    cx = int(np.median(xs) + 0.35 * w)
    x0, x1 = max(0, cx - int(0.085 * w)), min(w, cx + int(0.085 * w))
    y0, y1 = max(0, tip - int(0.025 * h)), min(h, tip + int(0.31 * h))
    coverage = float(mask[y0:y1, x0:x1].mean())
    if coverage < 0.18:
        return {"status": "abstain", "reason": "sin región central plausible", "bbox": None}
    return {
        "status": "proposed",
        "reason": "región de dedo propuesta",
        "bbox": (x0, y0, x1, y1),
        "normalized_bbox": (x0 / w, y0 / h, x1 / w, y1 / h),
        "reference_size": (w, h),
        "image_fraction": float((x1 - x0) * (y1 - y0) / (h * w)),
        "foreground_coverage": coverage,
    }


def _original_crop_for_features(image_path: Path, normalized_bbox: tuple[float, ...], width: int = 128) -> np.ndarray:
    try:
        with Image.open(image_path) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
    except Exception as exc:
        raise InputQualityError("No se pudo leer la fotografía.") from exc
    x0, y0, x1, y1 = normalized_bbox
    coords = (
        round(x0 * image.width),
        round(y0 * image.height),
        round(x1 * image.width),
        round(y1 * image.height),
    )
    crop = image.crop(coords)
    if crop.width < 2 or crop.height < 2:
        raise InputQualityError("No se pudo formar una región suficiente.")
    resized_height = max(8, round(crop.height * width / crop.width))
    crop = crop.resize((width, resized_height), Image.Resampling.LANCZOS)
    return np.asarray(crop)


def _letterbox_nail(image_path: Path, normalized_bbox: tuple[float, ...]) -> np.ndarray:
    """Mismo crop de la preparación PNG: EXIF, contain 200×200 y canvas negro 224×224."""
    try:
        with Image.open(image_path) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
    except Exception as exc:
        raise InputQualityError("No se pudo leer la fotografía.") from exc
    x0, y0, x1, y1 = normalized_bbox
    crop = image.crop(
        (
            round(x0 * image.width),
            round(y0 * image.height),
            round(x1 * image.width),
            round(y1 * image.height),
        )
    )
    if crop.width < 2 or crop.height < 2:
        raise InputQualityError("No se pudo formar una región suficiente.")
    contained = ImageOps.contain(crop, (CNN_CROP_SIZE, CNN_CROP_SIZE), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (CNN_SIZE, CNN_SIZE), (0, 0, 0))
    canvas.paste(contained, ((CNN_SIZE - contained.width) // 2, (CNN_SIZE - contained.height) // 2))
    return np.asarray(canvas, dtype=np.uint8)


def extract_nail(path: Path) -> tuple[dict[str, float], np.ndarray, dict[str, Any]]:
    image, rgb = _read_model_rgb(path)
    proposal = propose_nail_region(rgb)
    if proposal["status"] != "proposed":
        raise InputQualityError("No se pudo localizar una región central suficiente en la fotografía.")
    normalized_bbox = proposal["normalized_bbox"]
    feature_crop = _original_crop_for_features(path, normalized_bbox, width=128)
    features = _features_region(feature_crop, NAIL_FEATURE_PREFIX)
    cnn_image = _letterbox_nail(path, normalized_bbox)
    return features, cnn_image, {"status": "accepted", "region_fraction": proposal["image_fraction"]}


def _features_palms(rgb_roi: np.ndarray) -> dict[str, float]:
    return _features_region(rgb_roi, PALM_FEATURE_PREFIX)


def _check_video_resources(capture):
    fps=float(capture.get(cv2.CAP_PROP_FPS))
    count=float(capture.get(cv2.CAP_PROP_FRAME_COUNT))
    width=float(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
    height=float(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    if not all(math.isfinite(v) and v>0 for v in (fps,count,width,height)):
        raise InputQualityError('No se pudo leer la estructura del video.')
    if fps>120 or count/fps>60 or width*height>8_300_000:
        raise InputQualityError('Usa un video de hasta 60 segundos, 120 fps y resolución 4K.')


def extract_palm(path: Path, *, return_frames=False):
    capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
    frame_total = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
    frame_features: list[dict[str, float]] = []
    prepared_frames = []
    try:
        _check_video_resources(capture)
        if not capture.isOpened() or frame_total < 2:
            raise InputQualityError("No se pudieron leer los frames de la palma.")
        for fraction in PALM_FRAME_FRACTIONS:
            capture.set(cv2.CAP_PROP_POS_FRAMES, round(fraction * (frame_total - 1)))
            ok, frame = capture.read()
            if not ok or frame is None:
                continue
            rgb_native = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            native_h, native_w = rgb_native.shape[:2]
            native_roi = rgb_native[
                int(0.35 * native_h) : int(0.85 * native_h),
                int(0.18 * native_w) : int(0.72 * native_w),
            ]
            if native_roi.size == 0:
                continue
            scale = min(1.0, 512 / max(native_h, native_w))
            if scale < 1:
                small = cv2.resize(
                    rgb_native,
                    (round(native_w * scale), round(native_h * scale)),
                    interpolation=cv2.INTER_AREA,
                )
            else:
                small = rgb_native
            h, w = small.shape[:2]
            roi = small[int(0.35 * h) : int(0.85 * h), int(0.18 * w) : int(0.72 * w)]
            if roi.size == 0:
                continue
            frame_features.append(_features_palms(roi))
            rh,rw=roi.shape[:2]
            prepared_frames.append(cv2.resize(roi,(256,max(1,round(rh*256/rw))),interpolation=cv2.INTER_AREA))
    finally:
        capture.release()
    if len(frame_features) != 3:
        raise InputQualityError("El video de palma no permitió revisar los tres momentos requeridos.")
    names = tuple(frame_features[0])
    if any(tuple(features) != names for features in frame_features[1:]):
        raise RuntimeError("Las características de los frames de palma no coinciden.")
    matrix = np.asarray([[features[name] for name in names] for features in frame_features], dtype=np.float64)
    median = np.median(matrix, axis=0)
    result = {name: float(value) for name, value in zip(names, median)}
    if not np.isfinite(np.asarray(list(result.values()), dtype=np.float64)).all():
        raise InputQualityError("El video de palma generó medidas no válidas.")
    quality = {"status": "accepted", "frames_reviewed": len(frame_features)}
    return (result, quality, prepared_frames) if return_frames else (result, quality)


def extract_yema(path: Path) -> tuple[dict[str, float], dict[str, Any]]:
    """Replica la señal R y los cinco descriptores de 13_extraccion_yemas."""
    capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
    fps = float(capture.get(cv2.CAP_PROP_FPS))
    total = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
    times: list[float] = []
    reds: list[float] = []
    try:
        _check_video_resources(capture)
        if not capture.isOpened() or fps <= 0 or total <= 0:
            raise InputQualityError("No se pudo leer el video de yema.")
        duration = total / fps
        start_seconds = max(0.0, (duration - YEMA_WINDOW_SECONDS) / 2)
        start_frame = min(total - 1, max(0, round(start_seconds * fps)))
        capture.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
        limit = min(round(YEMA_WINDOW_SECONDS * fps), total - start_frame)
        for _ in range(max(1, limit)):
            ok, frame = capture.read()
            if not ok or frame is None:
                break
            timestamp = float(capture.get(cv2.CAP_PROP_POS_MSEC) / 1000)
            height, width = frame.shape[:2]
            roi = frame[int(0.30 * height) : int(0.70 * height), int(0.30 * width) : int(0.70 * width)]
            if roi.size == 0:
                continue
            roi32 = cv2.resize(roi, (32, 32), interpolation=cv2.INTER_AREA)
            rgb = cv2.cvtColor(roi32, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
            times.append(timestamp)
            # Preserve the original float32 reduction order of the three-channel trace.
            reds.append(float(rgb.mean(axis=(0, 1))[0]))
    finally:
        capture.release()

    if len(times) < 24:
        raise InputQualityError("El video de yema no contiene suficientes muestras en la ventana central.")
    t = np.asarray(times, dtype=np.float64)
    red = np.asarray(reds, dtype=np.float64)
    dt = np.diff(t)
    if not np.all(dt > 0):
        raise InputQualityError("La continuidad temporal del video de yema no es suficiente.")
    median_dt = float(np.median(dt))
    cv_intervals = float(np.std(dt) / np.mean(dt)) if np.mean(dt) > 0 else math.inf
    max_gap_ratio = float(np.max(dt) / median_dt) if median_dt > 0 else math.inf
    sample_rate = 1.0 / median_dt if median_dt > 0 else 0.0
    if sample_rate <= 6:
        raise InputQualityError("La frecuencia de muestreo del video de yema es insuficiente.")
    if max_gap_ratio > 3.0 + 1e-6 or cv_intervals > 0.20:
        raise InputQualityError("La continuidad temporal del video de yema no es suficiente.")
    if float(np.median(red)) < YEMA_RED_FLOOR:
        raise InputQualityError("La señal roja del video de yema está por debajo del piso requerido.")

    grid = np.arange(t[0], t[-1], 1.0 / sample_rate)
    red_uniform = np.interp(grid, t, red)
    dc = float(np.mean(red_uniform))
    ac = detrend(red_uniform)
    frequencies, power = welch(ac, fs=sample_rate, nperseg=min(len(ac), max(16, round(4 * sample_rate))))
    band = (frequencies >= 0.7) & (frequencies <= 3.0)
    total_band = (frequencies >= 0.1) & (frequencies <= sample_rate / 2)
    band_power = float(trapezoid(power[band], frequencies[band])) if band.sum() > 1 else 0.0
    total_power = float(trapezoid(power[total_band], frequencies[total_band])) if total_band.sum() > 1 else 0.0
    features = {
        "yema_r_dc": dc,
        "yema_r_ac_std": float(np.std(ac)),
        "yema_r_ac_dc": float(np.std(ac) / (dc + 1e-6)),
        "yema_r_potencia_07_3": band_power,
        "yema_r_fraccion_potencia_07_3": float(band_power / (total_power + 1e-12)),
    }
    if not np.isfinite(np.asarray(list(features.values()), dtype=np.float64)).all():
        raise InputQualityError("El video de yema generó medidas no válidas.")
    return features, {"status": "accepted", "samples_reviewed": len(t)}


def feature_count(dataset: str) -> int:
    key = dataset.upper()
    if key in {"UNAS", "NAILS", "DEDO", "UÑAS"}:
        return 53
    if key in {"PALMAS", "PALM", "PALMA"}:
        return 53
    if key in {"YEMAS", "FINGERTIP", "YEMA"}:
        return 5
    raise ValueError(f"Modalidad de características no reconocida: {dataset}")
