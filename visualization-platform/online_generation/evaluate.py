"""Compute mean per-view CLIP score for the completed generation task."""

import json
from pathlib import Path
import sys

from PIL import Image
import torch
from torch.nn.functional import normalize
from transformers import CLIPModel, CLIPProcessor


def evaluate(model_path, frames, prompt):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = CLIPModel.from_pretrained(model_path, local_files_only=True).to(device).eval()
    processor = CLIPProcessor.from_pretrained(model_path, local_files_only=True)
    return evaluate_views(model, processor, device, frames, prompt)


def evaluate_views(model, processor, device, frames, prompt):
    images = sorted(frames.glob("*.png"), key=lambda file: int(file.stem))
    if not images:
        raise ValueError("No rendered views are available for evaluation")
    with torch.inference_mode():
        text = processor(text=[prompt], return_tensors="pt", truncation=True).to(device)
        text_features = normalize(model.get_text_features(**text))
        scores = []
        for start in range(0, len(images), 12):
            batch = []
            for path in images[start:start + 12]:
                with Image.open(path) as image:
                    batch.append(image.convert("RGB"))
            pixels = processor(images=batch, return_tensors="pt").to(device)
            image_features = normalize(model.get_image_features(**pixels))
            scores.extend((image_features @ text_features.T).clamp(0, 1).flatten().tolist())
    return {"clip_score": round(sum(scores) / len(scores), 4), "views": len(scores)}


if __name__ == "__main__":
    model_path, frames, prompt, result = sys.argv[1:]
    Path(result).write_text(json.dumps(evaluate(model_path, Path(frames), prompt)))
