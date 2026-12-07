#!/usr/bin/env python3
"""Clean generated cutout edges without regenerating or resampling the product.

Requires PyPNG, NumPy and SciPy. Writes to a separate output directory by default:
  python scripts/clean-artwork-alpha.py INPUT_DIRECTORY OUTPUT_DIRECTORY --report audit.json
Only PNG files are processed. Inspect the outputs before replacing project assets.
"""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import png
from scipy import ndimage as ndi


def read_png(path):
    # Only decode PNG pixels. No general-purpose format or font loaders.
    with path.open("rb") as source:
        reader = png.Reader(file=source)
        reader.preamble()
        if reader.width * reader.height > 16_777_216:
            raise ValueError("Artwork exceeds the 16-megapixel limit")
        width, height, rows, _ = reader.asRGBA8()
        data = np.empty((height, width * 4), dtype=np.uint8)
        count = 0
        for count, row in enumerate(rows, start=1):
            if count > height or len(row) != width * 4:
                raise ValueError("Invalid PNG scanline")
            data[count - 1] = row
        if count != height:
            raise ValueError("Incomplete PNG image")
        return data.reshape(height, width, 4)


def write_png(path, pixels):
    height, width, _ = pixels.shape
    with path.open("wb") as output:
        png.Writer(width, height, greyscale=False, alpha=True, compression=9).write(
            output, pixels.reshape(height, width * 4))


def clean_alpha(rgba):
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3]
    background = alpha <= 8
    original_distance = ndi.distance_transform_edt(~background)
    # Only white connected to existing transparency is background. White product
    # interiors, labels and highlights are not globally color-keyed.
    # Never follow a highlight into the product (e.g. a polished metal band).
    # Only the outermost pixel ring can be classified as white matte.
    white = (rgb.min(axis=2) >= 245) & (original_distance < 1.5)
    exterior = ndi.binary_propagation(background, mask=background | white)
    foreground = ~exterior
    labels, _ = ndi.label(foreground)
    counts = np.bincount(labels.ravel())
    foreground &= counts[labels] >= 12

    distance = ndi.distance_transform_edt(foreground)
    core = foreground & (alpha >= 250) & (distance >= 2)
    if not core.any():
        raise ValueError("No opaque product interior; manual masking is required")
    core_distance, nearest = ndi.distance_transform_edt(~core, return_indices=True)
    nearby_color = rgb[nearest[0], nearest[1]]
    # Decontaminate a narrow bright edge from its own nearby product color.
    # A three-pixel limit preserves isolated narrow wires and separate pieces.
    edge = (foreground & (core_distance <= 3) & (distance < 2)
            & ((rgb.mean(axis=2) - nearby_color.mean(axis=2)) > 8))
    result = rgba.copy()
    result[edge, :3] = nearby_color[edge]
    smooth = np.rint(ndi.gaussian_filter(foreground.astype(float), 0.5) * 255)
    cleaned_alpha = np.minimum(alpha, smooth).astype(np.uint8)
    cleaned_alpha[~foreground] = 0
    cleaned_alpha[cleaned_alpha <= 8] = 0
    result[:, :, 3] = cleaned_alpha
    # Clear hidden matte RGB as well as alpha: no white pixels remain in fully
    # transparent padding for exporters/renderers that sample RGB separately.
    result[cleaned_alpha == 0, :3] = 0

    interior = original_distance >= 4
    if not np.array_equal(result[interior], rgba[interior]):
        raise AssertionError("Product interior changed")
    if np.any(cleaned_alpha > alpha):
        raise AssertionError("Cleanup must never expand the original silhouette")
    area = int(np.count_nonzero(alpha > 8))
    removed = int(np.count_nonzero((alpha > 8) & (cleaned_alpha == 0)))
    if area and removed / area > 0.01:
        raise ValueError(f"Mask would remove {removed / area:.2%} of the product; inspect manually")
    return result, {
        "width": int(rgba.shape[1]), "height": int(rgba.shape[0]),
        "visiblePixelsBefore": area,
        "visiblePixelsRemoved": removed,
        "lowAlphaPixelsCleared": int(np.count_nonzero((alpha > 0) & (alpha <= 8))),
        "edgeColorsCorrected": int(edge.sum()),
        "interiorPixelsVerifiedUnchanged": int(interior.sum()),
        "transparentRgbCleared": int(np.count_nonzero((cleaned_alpha == 0) & np.any(rgb != 0, axis=2))),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if args.source.resolve() == args.destination.resolve():
        parser.error("Use a separate destination and review before replacing originals")
    files = sorted(args.source.rglob("*.png"))
    if not files:
        parser.error("No source PNG files found")
    records = []
    for index, source in enumerate(files):
        relative = source.relative_to(args.source)
        output = args.destination / relative
        original = read_png(source)
        result, stats = clean_alpha(original)
        output.parent.mkdir(parents=True, exist_ok=True)
        write_png(output, result)
        records.append({
            "file": relative.as_posix(),
            "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "resultSha256": hashlib.sha256(output.read_bytes()).hexdigest(),
            **stats,
        })
        if (index + 1) % 20 == 0:
            print(f"Processed {index + 1}/{len(files)}", flush=True)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({"algorithm": "alpha-edge-cleanup-v1", "assets": records}, indent=2) + "\n")
    print(f"Prepared {len(records)} cutouts for visual review.")


if __name__ == "__main__":
    main()
