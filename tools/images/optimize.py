"""Optimize curated photos in img/imgUSAR into responsive WebP/JPEG variants without EXIF."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
CONTENT_PATH = ROOT / "content" / "event.json"
IMG_SRC_DIR = ROOT / "img" / "imgUSAR"
OUT_IMG_DIR = ROOT / "web" / "public" / "img"
MANIFEST_PATH = ROOT / "web" / "src" / "generated" / "images.json"

TARGET_WIDTHS = (640, 1280, 1920)
WEBP_QUALITY = 78
JPEG_QUALITY = 80
MAX_WIDTH = 1920
MAX_HEIGHT = 2048
MAX_FILE_BYTES = 395 * 1024


def compute_widths(orig_w: int, orig_h: int) -> list[int]:
    """Return non-upscaled widths capped by MAX_WIDTH and MAX_HEIGHT."""
    max_w_by_height = round(MAX_HEIGHT * (orig_w / orig_h)) if orig_h > MAX_HEIGHT else orig_w
    effective_max = min(orig_w, MAX_WIDTH, max_w_by_height)
    widths = [w for w in TARGET_WIDTHS if w <= effective_max]
    if not widths:
        return [effective_max]
    largest = widths[-1]
    if effective_max > largest and (effective_max - largest) > 64:
        widths.append(effective_max)
    return widths


def dominant_hex(img: Image.Image) -> str:
    """Compute a dominant placeholder hex color by downsampling to 1x1."""
    pixel = img.resize((1, 1), Image.Resampling.LANCZOS).getpixel((0, 0))
    if isinstance(pixel, int):
        r = g = b = pixel
    else:
        r, g, b = pixel[0], pixel[1], pixel[2]
    return f"#{r:02x}{g:02x}{b:02x}"


def strip_and_convert_rgb(img: Image.Image, crop_bottom: int = 0) -> Image.Image:
    """Apply EXIF orientation, optional bottom crop, and strip all metadata."""
    transposed = ImageOps.exif_transpose(img)
    rgb = transposed.convert("RGB")
    if crop_bottom > 0 and crop_bottom < rgb.height:
        rgb = rgb.crop((0, 0, rgb.width, rgb.height - crop_bottom))
    clean = Image.new("RGB", rgb.size)
    clean.paste(rgb)
    return clean


def save_with_budget(
    img: Image.Image,
    out_path: Path,
    fmt: str,
    start_quality: int,
    max_bytes: int = MAX_FILE_BYTES,
) -> int:
    """Save image stepping quality down only when needed to stay under max_bytes."""
    quality = start_quality
    while True:
        if fmt == "WEBP":
            img.save(out_path, format="WEBP", quality=quality, method=6)
        else:
            img.save(
                out_path,
                format="JPEG",
                quality=quality,
                optimize=True,
                progressive=True,
                subsampling="4:2:0",
            )
        size = out_path.stat().st_size
        if size <= max_bytes or quality <= 36:
            return size
        quality = max(36, quality - 6)


def load_manifest() -> dict[str, Any]:
    if MANIFEST_PATH.exists():
        return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    return {}


def save_manifest(manifest: dict[str, Any]) -> None:
    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    ordered = {k: manifest[k] for k in sorted(manifest.keys())}
    MANIFEST_PATH.write_text(
        json.dumps(ordered, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def process_all() -> dict[str, Any]:
    event_data = json.loads(CONTENT_PATH.read_text(encoding="utf-8"))
    OUT_IMG_DIR.mkdir(parents=True, exist_ok=True)

    existing = load_manifest()
    manifest: dict[str, Any] = {}
    if "pose-negro-cutout" in existing:
        manifest["pose-negro-cutout"] = existing["pose-negro-cutout"]

    # Remove all non-cutout generated files first so discarded photos are completely purged
    for old_file in OUT_IMG_DIR.iterdir():
        if old_file.is_file() and "-cutout-" not in old_file.name:
            old_file.unlink()

    for photo in event_data["photos"]:
        slug: str = photo["slug"]
        src_path = IMG_SRC_DIR / photo["source"]
        if not src_path.exists():
            raise FileNotFoundError(f"Missing source photo in imgUSAR: {src_path}")

        crop_bottom = int(photo.get("cropBottom", 0))
        with Image.open(src_path) as raw:
            clean = strip_and_convert_rgb(raw, crop_bottom=crop_bottom)

        orig_w, orig_h = clean.size
        widths = compute_widths(orig_w, orig_h)
        color = dominant_hex(clean)

        max_w = widths[-1]
        max_h = round(orig_h * (max_w / orig_w))

        for w in widths:
            h = round(orig_h * (w / orig_w))
            resized = clean if w == orig_w else clean.resize((w, h), Image.Resampling.LANCZOS)

            webp_path = OUT_IMG_DIR / f"{slug}-{w}.webp"
            jpg_path = OUT_IMG_DIR / f"{slug}-{w}.jpg"

            save_with_budget(resized, webp_path, "WEBP", WEBP_QUALITY)
            save_with_budget(resized, jpg_path, "JPEG", JPEG_QUALITY)

        manifest[slug] = {
            "width": max_w,
            "height": max_h,
            "color": color,
            "widths": widths,
            "fallbackExt": "jpg",
            "alpha": False,
        }
        print(f"Optimized {slug}: {orig_w}x{orig_h} -> widths={widths} color={color}")

    save_manifest(manifest)
    return manifest


if __name__ == "__main__":
    process_all()
