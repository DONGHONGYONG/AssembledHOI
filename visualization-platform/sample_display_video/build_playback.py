"""Create smaller versions of the original turntable videos for the gallery."""

import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()

    source = Path(__file__).resolve().parent / "video_and_gsply"
    output = source / "playback"
    output.mkdir(exist_ok=True)
    videos = sorted(source.glob("*.mp4"))
    with TemporaryDirectory(dir=output) as staging:
        staged = Path(staging)
        for video in videos:
            subprocess.run([
                args.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                "-threads", "2", "-i", str(video), "-an",
                "-vf", "scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos",
                "-c:v", "libx264", "-threads", "2", "-preset", "fast", "-crf", "19",
                "-pix_fmt", "yuv420p", "-g", "15", "-sc_threshold", "0",
                "-movflags", "+faststart", str(staged / video.name),
            ], check=True)
        for video in staged.iterdir():
            video.replace(output / video.name)

    print(f"Built {len(videos)} gallery playback videos")


if __name__ == "__main__":
    main()
