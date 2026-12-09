import json
import os
from contextlib import suppress
from pathlib import Path
import re
import signal
import subprocess
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4


MODULE = Path(__file__).resolve().parent
PRESETS = json.loads((MODULE / "presets.json").read_text())
JOB_ID = re.compile(r"[0-9a-f]{32}")
PREVIEW = re.compile(r"o_it(\d+)-0\.png")


class GenerationJobs:
    def __init__(self, project, python, storage, gpu, steps=2400, resolution=1024, views=120):
        self.project = project.resolve()
        self.python = python
        self.storage = storage.resolve()
        self.gpu = gpu
        self.steps = steps
        self.resolution = resolution
        self.views = views
        self.lock = Lock()
        self.current = None
        self.process = None
        self.thread = None
        self.stopping = False
        self.poses = self.project / "load/action_pose"
        self.env = {
            **os.environ,
            "CUDA_VISIBLE_DEVICES": str(gpu),
            "PYTHONUNBUFFERED": "1",
            "HF_HUB_OFFLINE": "1",
        }

    def availability(self):
        ready = self.python.is_file() and (self.project / "launch.py").is_file()
        return {
            "available": ready,
            "busy": self.current is not None,
            "presets": [scene for scene, config in PRESETS.items() if (self.poses / config["pose"]).is_file()],
            "steps": self.steps,
            "views": self.views,
        }

    def start(self, scene):
        with self.lock:
            available = self.availability()
            if not available["available"] or self.stopping:
                raise RuntimeError("生成环境不可用，请联系平台管理员。")
            if scene not in available["presets"]:
                raise ValueError("该短语缺少所需的人体先验。")
            if self.current:
                raise BlockingIOError("已有生成任务正在运行，请在其完成后重试。")
            job_id = uuid4().hex
            folder = self.storage / job_id
            folder.mkdir(parents=True)
            self.write(folder, {"id": job_id, "scene": scene, "state": "queued", "steps": self.steps})
            self.current = job_id
            self.thread = Thread(target=self.run, args=(folder, scene), daemon=True)
            self.thread.start()
            return self.status(job_id)

    def run(self, folder, scene):
        job = {"id": folder.name, "scene": scene, "state": "running", "steps": self.steps}
        self.write(folder, job)
        start = monotonic()
        try:
            preset = PRESETS[scene]
            inputs = folder / "inputs"
            inputs.mkdir()
            pose = self.poses / preset["pose"]
            (inputs / f"{scene}{pose.suffix}").symlink_to(pose)
            prompt_file = inputs / "prompt.json"
            prompt_file.write_text(json.dumps({scene: preset["conditioning"]}, ensure_ascii=False))
            out = os.path.relpath(folder / "experiment", self.project)
            args = [
                str(MODULE / "launch_hoi.py"),
                "--config", "configs/gaussiandreamer-sd.yaml",
                "--train", "--gpu", str(self.gpu),
                f"exp_root_dir={out}",
                "name=assembledhoi", f"tag={scene}", "use_timestamp=false",
                f"system.prompt_processor.prompt={scene}",
                f"system.prompt_path={prompt_file}", f"system.load_path={inputs}",
                "system.guidance.use_va_tsds=false", "system.guidance.metrics.enable=false",
                f"trainer.max_steps={self.steps}", f"trainer.val_check_interval={min(self.steps, 100)}",
                f"data.height={self.resolution}", f"data.width={self.resolution}",
                f"data.eval_height={self.resolution}", f"data.eval_width={self.resolution}",
                f"data.n_test_views={self.views}",
            ]
            self.command(folder, args)
            result = self.media(folder, scene)
            if not {"video", "asset"} <= result.keys():
                raise RuntimeError("Generation exited without its final MP4 and PLY")
            job.update(state="evaluating", elapsed=round(monotonic() - start, 1))
            self.write(folder, job)
            metrics_path = folder / "metrics.json"
            clip_model = os.getenv(
                "ASSEMBLEDHOI_CLIP_MODEL",
                str(Path.home() / ".cache/huggingface/hub/models--openai--clip-vit-base-patch16"
                    / "snapshots/57c216476eefef5ab752ec549e440a49ae4ae5f3"),
            )
            try:
                self.command(folder, [
                    str(MODULE / "evaluate.py"), clip_model, str(result["video"].with_suffix("")),
                    preset["conditioning"]["i"], str(metrics_path),
                ])
                job["metrics"] = json.loads(metrics_path.read_text())
            except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError):
                job["message"] = "场景已导出，CLIP 评估失败。"
            job["state"] = "complete"
        except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
            with (folder / "worker.log").open("a") as log:
                log.write(f"\n{error}\n")
            job.update(state="failed", message="生成任务未完成，请查阅任务日志后重试。")
        finally:
            try:
                self.write(folder, job)
            finally:
                with self.lock:
                    if self.current == folder.name:
                        self.current = None

    def command(self, folder, args):
        with (folder / "worker.log").open("a") as log:
            with self.lock:
                if self.stopping:
                    raise RuntimeError("The generation server is stopping")
                proc = subprocess.Popen(
                    [str(self.python), *args], cwd=self.project, env=self.env,
                    stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                )
                self.process = proc
            try:
                code = proc.wait()
                if code:
                    raise subprocess.CalledProcessError(code, args[0])
            finally:
                with self.lock:
                    self.process = None

    def stop(self):
        with self.lock:
            self.stopping = True
            if self.process and self.process.poll() is None:
                with suppress(ProcessLookupError):
                    os.killpg(self.process.pid, signal.SIGTERM)
        if self.thread:
            self.thread.join(timeout=5)

    @staticmethod
    def write(folder, job):
        temporary = folder / "job.tmp"
        temporary.write_text(json.dumps(job, ensure_ascii=False))
        temporary.replace(folder / "job.json")

    @staticmethod
    def media(folder, scene):
        assets = {}
        save = folder / "experiment" / "assembledhoi" / scene / "save"
        previews = [(int(match[1]), path) for path in save.glob("o_it*-0.png")
                    if (match := PREVIEW.fullmatch(path.name))]
        if previews:
            assets["latest"] = max(previews)[1]
        videos = sorted(save.glob("o_it*-test.mp4"))
        if videos:
            assets["video"] = videos[-1]
        if (save / "o_last_3dgs.ply").is_file():
            assets["asset"] = save / "o_last_3dgs.ply"
        return assets

    def status(self, job_id):
        if not JOB_ID.fullmatch(job_id):
            return None
        folder = self.storage / job_id
        try:
            job = json.loads((folder / "job.json").read_text())
        except FileNotFoundError:
            return None

        if job["state"] in {"queued", "running", "evaluating"} and self.current != job_id:
            job.update(state="failed", message="生成服务已重启，请重新提交任务。")
        media = self.media(folder, job["scene"])
        latest = media.get("latest")
        preview_step = int(PREVIEW.fullmatch(latest.name)[1]) if latest else 0
        has_prior = PRESETS[job["scene"]]["conditioning"]["use_npy"]
        offset = 1200 if has_prior and job["steps"] <= 1200 else 0
        job["step"] = max(0, min(job["steps"], preview_step - offset))
        urls = f"./api/jobs/{job_id}"
        if latest:
            job["preview"] = f"{urls}/preview/{preview_step}"
        if job["state"] in {"complete", "evaluating"}:
            job["step"] = job["steps"]
            job["video"] = f"{urls}/video"
            job["asset"] = f"{urls}/asset"
        return job

    def file(self, job, name, step=None):
        folder = self.storage / job["id"]
        if name == "preview":
            if step is None or not step.isdecimal() or len(step) > 6:
                return None
            return folder / "experiment" / "assembledhoi" / job["scene"] / "save" / f"o_it{step}-0.png"
        if name in {"asset", "video"} and job["state"] in {"complete", "evaluating"}:
            return self.media(folder, job["scene"]).get(name)
        return None
