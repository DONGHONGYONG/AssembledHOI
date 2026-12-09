"""Launch the research code with the combined human/object priors used by the presets."""

import os
from pathlib import Path
import runpy
import sys

import numpy as np
import torch

# The caller runs this process in the research checkout.
sys.path.insert(0, os.getcwd())
from threestudio.systems import GaussianDreamer as research

original_merge = research.GaussianDreamer.merge_point_clouds


def merge_prior(system, *args, **kwargs):
    if not system.use_npy:
        return original_merge(system, *args, **kwargs)

    with np.load(system.npy_filepath) as prior:
        positions = prior["points"][:, [2, 0, 1]] * system.npy_scale
        human_count = int(prior["smpl_num"])
        colors = prior["colors"] if "colors" in prior.files else research.SH2RGB(
            np.random.random(positions.shape) / 255.0
        )
    if not 0 < human_count <= len(positions):
        raise ValueError("Invalid human point count in the preset prior")

    system.use_mask = True
    system.smpl_point_num = human_count
    system.shape_point_num = len(positions) - human_count
    system.ancestor_map = list(range(len(positions)))
    system.people_mask = torch.arange(len(positions), device="cuda") < human_count
    system.object_mask = ~system.people_mask
    system.ori_merge_points = positions
    system.ori_merge_colors = colors
    return research.BasicPointCloud(points=positions, colors=colors, normals=np.zeros_like(positions))


if __name__ == "__main__":
    # The current NPZ branch is configured for single-object experiments.
    # Restore the historical HOI initializer only in this worker process.
    research.GaussianDreamer.merge_point_clouds = merge_prior
    runpy.run_path(str(Path.cwd() / "launch.py"), run_name="__main__")
