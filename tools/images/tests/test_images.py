"""Tests for content schema validation and generated image assets."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
CONTENT_PATH = ROOT / "content" / "event.json"
SCHEMA_PATH = ROOT / "content" / "event.schema.json"
OUT_IMG_DIR = ROOT / "web" / "public" / "img"
MANIFEST_PATH = ROOT / "web" / "src" / "generated" / "images.json"


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_event_json_matches_schema() -> None:
    event = _load_json(CONTENT_PATH)
    schema = _load_json(SCHEMA_PATH)
    jsonschema.validate(instance=event, schema=schema)

    # Validate quiz answer indices and score range coverage
    total_q = len(event["quiz"]["questions"])
    for q in event["quiz"]["questions"]:
        assert 0 <= q["answer"] < len(q["options"])
    covered = set()
    for r in event["quiz"]["results"]:
        covered.update(range(r["min"], r["max"] + 1))
    assert set(range(0, total_q + 1)).issubset(covered)


def test_manifest_matches_event_photos_and_variants_exist() -> None:
    event = _load_json(CONTENT_PATH)
    manifest = _load_json(MANIFEST_PATH)

    expected_slugs = {p["slug"] for p in event["photos"]}
    assert set(manifest.keys()) == expected_slugs | {"pose-negro-cutout"}

    for slug in expected_slugs:
        entry = manifest[slug]
        assert entry["widths"], f"{slug} has no widths"
        assert max(entry["widths"]) <= 1920
        assert entry["width"] == max(entry["widths"])
        assert entry["color"].startswith("#") and len(entry["color"]) == 7

        for w in entry["widths"]:
            webp = OUT_IMG_DIR / f"{slug}-{w}.webp"
            jpg = OUT_IMG_DIR / f"{slug}-{w}.jpg"
            assert webp.exists(), f"Missing {webp}"
            assert jpg.exists(), f"Missing {jpg}"
            assert webp.stat().st_size < 450 * 1024, f"{webp} unexpectedly large"
            assert jpg.stat().st_size < 450 * 1024, f"{jpg} unexpectedly large"


def test_no_exif_metadata_in_generated_images() -> None:
    files = list(OUT_IMG_DIR.glob("*.jpg")) + list(OUT_IMG_DIR.glob("*.webp"))
    assert len(files) >= 14

    for path in files:
        with Image.open(path) as img:
            assert img.width <= 1920, f"{path.name} exceeds max width"
            exif = img.getexif()
            assert len(exif) == 0, f"EXIF leaked in {path.name}: {dict(exif)}"


def test_cutout_has_alpha_and_transparency() -> None:
    manifest = _load_json(MANIFEST_PATH)
    entry = manifest["pose-negro-cutout"]
    assert entry["alpha"] is True
    assert entry["fallbackExt"] == "png"

    max_w = max(entry["widths"])
    png_path = OUT_IMG_DIR / f"pose-negro-cutout-{max_w}.png"
    assert png_path.exists()

    for w in entry["widths"]:
        webp_path = OUT_IMG_DIR / f"pose-negro-cutout-{w}.webp"
        assert webp_path.exists()
        with Image.open(webp_path) as img:
            assert "A" in img.getbands(), f"{webp_path.name} missing alpha channel"

    with Image.open(png_path) as img:
        assert img.mode == "RGBA"
        alpha = img.getchannel("A")
        extrema = alpha.getextrema()
        assert extrema[0] == 0, "Cutout has no transparent pixels"
        assert extrema[1] == 255, "Cutout has no opaque pixels"
        # Ensure meaningful transparency (>15% transparent, >15% opaque)
        hist = alpha.histogram()
        total = img.width * img.height
        transparent_ratio = sum(hist[:16]) / total
        opaque_ratio = sum(hist[240:]) / total
        assert transparent_ratio > 0.15, f"Too little transparency: {transparent_ratio:.2f}"
        assert opaque_ratio > 0.15, f"Too little foreground: {opaque_ratio:.2f}"


def test_map_assets_exist_and_have_no_exif() -> None:
    maps_dir = ROOT / "web" / "public" / "maps"
    for name in ("santa-birra-calle", "santa-birra-zona"):
        for ext in ("webp", "jpg"):
            path = maps_dir / f"{name}.{ext}"
            assert path.exists(), f"Missing map asset {path}"
            assert 15 * 1024 < path.stat().st_size < 300 * 1024, f"Unexpected size for {path}"
            with Image.open(path) as img:
                assert img.size == (900, 480)
                assert len(img.getexif()) == 0, f"EXIF leaked in {path.name}"
