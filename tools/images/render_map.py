"""Render self-hosted OpenStreetMap street & zone views for Santa Birra."""

from __future__ import annotations

import io
import math
import time
import urllib.request
from pathlib import Path

from PIL import Image, ImageEnhance

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "web" / "public" / "maps"

LAT = -2.1717412
LNG = -79.9068944

OUT_W = 900
OUT_H = 480
TILE_PX = 256

VIEWS = [
    ("santa-birra-calle", 17),
    ("santa-birra-zona", 15),
]


def latlng_to_world_px(lat: float, lng: float, zoom: int) -> tuple[float, float]:
    n = 2.0**zoom
    x = (lng + 180.0) / 360.0 * n * TILE_PX
    lat_rad = math.radians(lat)
    y = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n * TILE_PX
    return x, y


def fetch_tile(zoom: int, tx: int, ty: int) -> Image.Image:
    url = f"https://tile.openstreetmap.org/{zoom}/{tx}/{ty}.png"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "BettsyBirthdayStaticMapBuilder/1.0 (+https://openstreetmap.org/copyright)"
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = resp.read()
    time.sleep(0.08)
    return Image.open(io.BytesIO(data)).convert("RGB")


def render_view(name: str, zoom: int) -> None:
    cx, cy = latlng_to_world_px(LAT, LNG, zoom)
    left_px = cx - OUT_W / 2
    top_px = cy - OUT_H / 2
    right_px = cx + OUT_W / 2
    bottom_px = cy + OUT_H / 2

    min_tx = int(math.floor(left_px / TILE_PX))
    max_tx = int(math.floor(right_px / TILE_PX))
    min_ty = int(math.floor(top_px / TILE_PX))
    max_ty = int(math.floor(bottom_px / TILE_PX))

    canvas_w = (max_tx - min_tx + 1) * TILE_PX
    canvas_h = (max_ty - min_ty + 1) * TILE_PX
    mosaic = Image.new("RGB", (canvas_w, canvas_h), (242, 239, 233))

    for tx in range(min_tx, max_tx + 1):
        for ty in range(min_ty, max_ty + 1):
            tile = fetch_tile(zoom, tx, ty)
            mosaic.paste(tile, ((tx - min_tx) * TILE_PX, (ty - min_ty) * TILE_PX))

    crop_x = int(round(left_px - min_tx * TILE_PX))
    crop_y = int(round(top_px - min_ty * TILE_PX))
    cropped = mosaic.crop((crop_x, crop_y, crop_x + OUT_W, crop_y + OUT_H))
    cropped = ImageEnhance.Contrast(cropped).enhance(1.04)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    webp_path = OUT_DIR / f"{name}.webp"
    jpg_path = OUT_DIR / f"{name}.jpg"

    cropped.save(webp_path, format="WEBP", quality=86, method=6)
    cropped.save(jpg_path, format="JPEG", quality=86, optimize=True, progressive=True)
    print(
        f"Saved {webp_path.name} ({webp_path.stat().st_size // 1024} KB) "
        f"& {jpg_path.name} ({jpg_path.stat().st_size // 1024} KB)"
    )


def main() -> None:
    for name, zoom in VIEWS:
        render_view(name, zoom)


if __name__ == "__main__":
    main()
