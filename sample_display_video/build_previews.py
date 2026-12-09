"""Build color point-cloud previews from the packaged 3D Gaussian PLY files."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from scipy import ndimage


MODULE = Path(__file__).resolve().parent
XYZ = ("x", "y", "z")
COLOR_COEFFICIENTS = ("f_dc_0", "f_dc_1", "f_dc_2")
SH_DC_FACTOR = 0.28209479177387814
COLOR_POINT = np.dtype([("xyz", "<f8", (3,)), ("rgb", "u1", (3,))])
PREVIEW_POINT = np.dtype([("xyz", "<i2", (3,)), ("rgb", "u1", (3,))])
POINT_LIMIT = 16000
MAX_GRID = 192
COLORED_PROPERTIES = [
    b"property double x", b"property double y", b"property double z",
    b"property uchar red", b"property uchar green", b"property uchar blue",
]


def read_gaussian_ply(path):
    with path.open("rb") as file:
        if file.readline().strip() != b"ply" or file.readline().strip() != b"format binary_little_endian 1.0":
            raise ValueError(f"Unsupported PLY format: {path}")

        header = []
        for _ in range(64):
            line = file.readline(256).strip()
            if line == b"end_header":
                break
            if not line.startswith(b"comment "):
                header.append(line)
        else:
            raise ValueError(f"Missing PLY header terminator: {path}")

        if not header or not header[0].startswith(b"element vertex "):
            raise ValueError(f"Missing PLY vertex element: {path}")
        properties = [line.split() for line in header[1:]]
        if any(len(prop) != 3 or prop[:2] != [b"property", b"float"] for prop in properties):
            raise ValueError(f"Unexpected Gaussian PLY vertex properties: {path}")
        names = [prop[2].decode("ascii") for prop in properties]
        if not set(XYZ + COLOR_COEFFICIENTS).issubset(names):
            raise ValueError(f"Gaussian PLY is missing position or color fields: {path}")
        dtype = np.dtype([(name, "<f4") for name in names])
        count = int(header[0].split()[-1])
        offset = file.tell()
        if count <= 0:
            raise ValueError(f"Empty point cloud: {path}")

        if offset + count * dtype.itemsize > path.stat().st_size:
            raise ValueError(f"Truncated vertex data: {path}")
        return np.memmap(file, dtype=dtype, offset=offset, shape=(count,), mode="r")


def exterior_voxels(positions, resolution):
    # Leave an empty border for the flood fill from outside the occupied volume.
    cells = (positions * resolution).astype(np.int32) + 1
    shape = tuple(cells.max(axis=0) + 2)
    voxel_ids = np.ravel_multi_index(cells.T, shape)
    occupied = np.zeros(shape, dtype=bool)
    occupied.ravel()[voxel_ids] = True
    outside = ~ndimage.binary_fill_holes(occupied)
    surface = occupied & ndimage.binary_dilation(outside)
    return cells, voxel_ids, surface.ravel()


def sample_exterior(positions):
    # Isotropic voxels allocate samples by spatial coverage instead of PLY density.
    low, high = positions.min(axis=0), positions.max(axis=0)
    normalized = (positions - low) / (np.max(high - low) or 1)
    target = min(POINT_LIMIT, len(positions))
    lower, upper = 1, MAX_GRID
    while lower < upper:
        resolution = (lower + upper) // 2
        cells, voxel_ids, surface = exterior_voxels(normalized, resolution)
        count = int(surface.sum())
        if target <= count <= target * 1.12:
            break
        if count < target:
            lower = resolution + 1
        else:
            upper = resolution
    else:
        resolution = lower
        cells, voxel_ids, surface = exterior_voxels(normalized, resolution)

    # Keep the true extrema so even small tips remain represented.
    tips = np.unique(np.concatenate((positions.argmin(axis=0), positions.argmax(axis=0))))
    surface[voxel_ids[tips]] = False
    candidates = np.flatnonzero(surface[voxel_ids])
    offsets = normalized[candidates] * resolution - (cells[candidates] - .5)
    order = np.lexsort((np.sum(offsets**2, axis=1), voxel_ids[candidates]))
    ranked = candidates[order]
    if ranked.size:
        ranked = ranked[np.concatenate(([True], np.diff(voxel_ids[ranked]) != 0))]

    room = target - len(tips)
    if len(ranked) > room:
        # Keep an even spread along the spatially ordered exterior elements.
        ranked = ranked[np.linspace(0, len(ranked) - 1, room, dtype=np.intp)]
    return np.concatenate((tips, ranked))


def sample_preview(vertices):
    positions = np.column_stack([vertices[axis] for axis in XYZ]).astype(np.float64)
    valid = np.isfinite(positions).all(axis=1)
    if not valid.any():
        raise ValueError("No usable coordinates")
    if valid.all():
        indices = sample_exterior(positions)
    else:
        indices = np.flatnonzero(valid)[sample_exterior(positions[valid])]

    sampled = np.empty(len(indices), dtype=COLOR_POINT)
    sampled["xyz"] = positions[indices]
    dc = np.column_stack([vertices[field][indices] for field in COLOR_COEFFICIENTS]).astype(np.float64)
    color = np.clip(dc * SH_DC_FACTOR + .5, 0, 1)
    sampled["rgb"] = np.floor(color * 255 + .5).astype(np.uint8)
    return sampled


def preview_bytes(sampled):
    xyz = sampled["xyz"]
    # The preview fits the canvas at any orientation at its default zoom.
    centered = xyz - (xyz.min(axis=0) + xyz.max(axis=0)) / 2
    radius = np.linalg.norm(centered, axis=1).max() or 1
    data = np.empty(len(sampled), dtype=PREVIEW_POINT)
    data["xyz"] = np.rint(centered * (10000 / radius))
    data["rgb"] = sampled["rgb"]
    return data.tobytes()


def preview_ply_bytes(sampled):
    header = b"\n".join([
        b"ply",
        b"format binary_little_endian 1.0",
        f"element vertex {len(sampled)}".encode("ascii"),
        *COLORED_PROPERTIES,
        b"end_header",
        b"",
    ])
    return header + sampled.tobytes()


def main():
    argparse.ArgumentParser(description=__doc__).parse_args()
    assets = json.loads((MODULE / "assets.json").read_text())
    output = (MODULE / "previews").resolve()
    ply_output = (MODULE / "video_and_gsply/gsply").resolve()
    if not output.is_relative_to(MODULE) or not ply_output.is_relative_to(MODULE):
        raise ValueError("Preview folders must be inside sample_display_video")
    output.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=output) as staging:
        staged = Path(staging)
        for scene in assets:
            source = (ply_output / f"{scene}.ply").resolve()
            if not source.is_relative_to(ply_output):
                raise ValueError(f"Gaussian PLY must be inside gsply: {source}")
            sampled = sample_preview(read_gaussian_ply(source))
            (staged / f"{scene}.bin").write_bytes(preview_bytes(sampled))
            (staged / f"{scene}_preview.ply").write_bytes(preview_ply_bytes(sampled))
        for preview in staged.iterdir():
            destination = ply_output if preview.suffix == ".ply" else output
            preview.replace(destination / preview.name)
    print(f"Built {len(assets)} color point-cloud previews")


if __name__ == "__main__":
    main()
