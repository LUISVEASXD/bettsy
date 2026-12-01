"""Generate transparent foreground cutout of pose-negro for V2 hero."""

from __future__ import annotations

import argparse
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps
from rembg import new_session, remove
from scipy.ndimage import label

from optimize import (
    IMG_SRC_DIR,
    OUT_IMG_DIR,
    WEBP_QUALITY,
    load_manifest,
    save_manifest,
)

CUTOUT_SOURCE = "quitar_fondo.jpeg"
CUTOUT_SLUG = "pose-negro-cutout"
CUTOUT_WIDTHS = (640, 1280)


def keep_largest_component(rgba: Image.Image, threshold: int = 32) -> Image.Image:
    """Keep only the primary foreground connected component in the alpha channel."""
    arr = np.array(rgba)
    mask = arr[:, :, 3] > threshold
    labeled, num_features = label(mask)
    if num_features <= 1:
        return rgba

    counts = np.bincount(labeled.ravel())
    counts[0] = 0  # background label
    largest_label = int(counts.argmax())
    keep = labeled == largest_label
    arr[:, :, 3] = np.where(keep, arr[:, :, 3], 0)
    return Image.fromarray(arr, mode="RGBA")


def generate_cutout(
    model_name: str = "birefnet-portrait",
    preview_path: Path | None = None,
) -> dict:
    src_path = IMG_SRC_DIR / CUTOUT_SOURCE
    if not src_path.exists():
        raise FileNotFoundError(f"Missing cutout source: {src_path}")

    OUT_IMG_DIR.mkdir(parents=True, exist_ok=True)

    with Image.open(src_path) as raw:
        transposed = ImageOps.exif_transpose(raw).convert("RGB")
        buf = BytesIO()
        transposed.save(buf, format="PNG")
        src_bytes = buf.getvalue()

    session = new_session(model_name)
    out_bytes = remove(
        src_bytes,
        session=session,
        alpha_matting=True,
        alpha_matting_foreground_threshold=240,
        alpha_matting_background_threshold=15,
        alpha_matting_erode_size=6,
    )

    cutout = Image.open(BytesIO(out_bytes)).convert("RGBA")
    cutout = keep_largest_component(cutout)

    # Crop to non-transparent bounding box with small breathing margin
    alpha = cutout.getchannel("A")
    bbox = alpha.getbbox()
    if bbox is None:
        raise RuntimeError("Cutout produced a completely transparent image.")

    left, top, right, bottom = bbox
    pad_x = 12
    pad_top = 12
    cropped = cutout.crop(
        (
            max(0, left - pad_x),
            max(0, top - pad_top),
            min(cutout.width, right + pad_x),
            min(cutout.height, bottom),
        )
    )

    # Strip any metadata by copying into a clean RGBA canvas
    clean = Image.new("RGBA", cropped.size, (0, 0, 0, 0))
    clean.paste(cropped)

    orig_w, orig_h = clean.size
    widths = [w for w in CUTOUT_WIDTHS if w <= orig_w]
    if not widths:
        widths = [orig_w]
    elif orig_w < CUTOUT_WIDTHS[-1] and (orig_w - widths[-1]) > 64:
        widths.append(orig_w)

    for stale in OUT_IMG_DIR.glob(f"{CUTOUT_SLUG}-*.*"):
        stale.unlink()

    max_w = widths[-1]
    max_h = round(orig_h * (max_w / orig_w))

    for w in widths:
        h = round(orig_h * (w / orig_w))
        resized = clean if w == orig_w else clean.resize((w, h), Image.Resampling.LANCZOS)
        resized.save(
            OUT_IMG_DIR / f"{CUTOUT_SLUG}-{w}.webp",
            format="WEBP",
            quality=WEBP_QUALITY + 6,
            method=6,
        )

    # Save PNG fallback at the largest generated width (<= 1280)
    png_img = clean if max_w == orig_w else clean.resize((max_w, max_h), Image.Resampling.LANCZOS)
    png_img.save(OUT_IMG_DIR / f"{CUTOUT_SLUG}-{max_w}.png", format="PNG", optimize=True)

    if preview_path is not None:
        preview_path.parent.mkdir(parents=True, exist_ok=True)
        bg = Image.new("RGBA", (max_w + 80, max_h + 80), (58, 15, 23, 255))
        bg.alpha_composite(png_img, (40, 40))
        bg.convert("RGB").save(preview_path, format="JPEG", quality=90)

    entry = {
        "width": max_w,
        "height": max_h,
        "color": "transparent",
        "widths": widths,
        "fallbackExt": "png",
        "alpha": True,
    }

    manifest = load_manifest()
    manifest[CUTOUT_SLUG] = entry
    save_manifest(manifest)
    print(f"Generated cutout ({model_name}): {orig_w}x{orig_h} -> widths={widths}")
    return entry


def main() -> None:
    parser = argparse.ArgumentParser(description="Create transparent cutout for V2 hero.")
    parser.add_argument(
        "--model",
        default="birefnet-portrait",
        help="rembg model name (e.g. birefnet-portrait, isnet-general-use, u2net_human_seg)",
    )
    parser.add_argument(
        "--preview",
        type=Path,
        default=None,
        help="Optional path to save a composite preview on bordeaux background",
    )
    args = parser.parse_args()
    generate_cutout(model_name=args.model, preview_path=args.preview)


if __name__ == "__main__":
    main()
