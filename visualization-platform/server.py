import argparse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import signal
from urllib.parse import unquote, urlsplit

from online_generation.jobs import GenerationJobs


ROOT = Path(__file__).resolve().parent
REPORT = "基于2D先验的零样本人物交互生成算法.pdf"
SAMPLE_ASSETS = json.loads((ROOT / "sample_display_video/assets.json").read_text())
SAMPLE_PLY_DIR = ROOT / "sample_display_video/video_and_gsply/gsply"
PUBLIC_MODULES = {
    "shared": {".js", ".css", ".json", ".woff2", ".txt"},
    "sample_display_video": {".js", ".mp4", ".webp", ".bin"},
    "comparative_validation": {".js", ".mp4", ".webp", ".json"},
    "online_generation": {".js", ".json"},
}
BYTE_RANGE = re.compile(r"bytes=(\d*)-(\d*)")


def inside(folder, relative):
    result = (folder / relative).resolve()
    return result if result.is_relative_to(folder.resolve()) else None


def sample_ply(scene, *, preview=False):
    suffix = "_preview.ply" if preview else ".ply"
    return inside(SAMPLE_PLY_DIR, f"{scene}{suffix}") if scene in SAMPLE_ASSETS else None


class PlatformHandler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = unquote(urlsplit(self.path).path).strip("/")
        parts = path.split("/")
        if path == "api/online":
            return self.send_json(self.server.jobs.availability())
        if parts[:2] == ["api", "sample-assets"] and len(parts) == 3:
            scene = parts[2]
            file = sample_ply(scene)
            if file is not None and not file.is_file():
                file = inside(self.server.archive, SAMPLE_ASSETS[scene])
            return self.send_file(file, f"{scene}.ply")
        if len(parts) == 4 and parts[:3] == ["sample_display_video", "video_and_gsply", "gsply"]:
            filename = parts[3]
            if filename.endswith("_preview.ply"):
                return self.send_file(sample_ply(filename.removesuffix("_preview.ply"), preview=True), filename)
            file = sample_ply(filename.removesuffix(".ply")) if filename.endswith(".ply") else None
            return self.send_file(file, filename)
        if parts[:2] == ["api", "jobs"] and len(parts) >= 3:
            job = self.server.jobs.status(parts[2])
            if not job:
                return self.send_json({"error": "任务不存在。"}, HTTPStatus.NOT_FOUND)
            if len(parts) == 3:
                return self.send_json(job)
            if len(parts) == 4 and parts[3] in {"video", "asset"}:
                file = self.server.jobs.file(job, parts[3])
                download = f"{job['scene']}.ply" if parts[3] == "asset" else None
                return self.send_file(file, download)
            if len(parts) == 5 and parts[3] == "preview":
                return self.send_file(self.server.jobs.file(job, "preview", parts[4]))
            return self.send_error(HTTPStatus.NOT_FOUND)
        if path in {"", "index.html", REPORT}:
            return self.send_file(ROOT / (path or "index.html"))
        allowed = PUBLIC_MODULES.get(parts[0], set())
        if len(parts) > 1 and Path(parts[-1]).suffix in allowed and not any(part.startswith(".") for part in parts):
            return self.send_file(inside(ROOT / parts[0], "/".join(parts[1:])))
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self):
        if urlsplit(self.path).path != "/api/jobs":
            return self.send_error(HTTPStatus.NOT_FOUND)
        if self.headers.get_content_type() != "application/json":
            return self.send_json({"error": "请求必须使用 JSON。"}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 1024:
                raise ValueError("无效的生成请求。")
            body = json.loads(self.rfile.read(length))
            scene = body.get("scene") if isinstance(body, dict) else None
            if not isinstance(scene, str):
                raise ValueError("请选择预设文本。")
            job = self.server.jobs.start(scene)
        except (ValueError, UnicodeError) as error:
            return self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except BlockingIOError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.CONFLICT)
        except RuntimeError as error:
            return self.send_json({"error": str(error)}, HTTPStatus.SERVICE_UNAVAILABLE)
        self.send_json(job, HTTPStatus.ACCEPTED)

    def send_json(self, data, status=HTTPStatus.OK):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_file(self, path, download=None):
        if path is None or not path.is_file():
            return self.send_error(HTTPStatus.NOT_FOUND)
        try:
            file = path.open("rb")
        except OSError:
            return self.send_error(HTTPStatus.NOT_FOUND)
        with file:
            size = os.fstat(file.fileno()).st_size
            start, end = 0, size - 1
            range_header = self.headers.get("Range")
            if range_header:
                match = BYTE_RANGE.fullmatch(range_header)
                try:
                    first, last = match.groups() if match else ("", "")
                    if not first and not last:
                        raise ValueError
                    if first:
                        start, end = int(first), min(int(last), end) if last else end
                    else:
                        start = max(0, size - int(last))
                    if start > end:
                        raise ValueError
                except ValueError:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.end_headers()
                    return
            length = end - start + 1
            self.send_response(HTTPStatus.PARTIAL_CONTENT if range_header else HTTPStatus.OK)
            if range_header:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            content_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("X-Content-Type-Options", "nosniff")
            if download:
                self.send_header("Content-Disposition", f'attachment; filename="{download}"')
            self.end_headers()
            if self.command != "HEAD":
                try:
                    if not range_header:
                        shutil.copyfileobj(file, self.wfile, length=1024 * 1024)
                    else:
                        file.seek(start)
                        while length:
                            chunk = file.read(min(length, 1024 * 1024))
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            length -= len(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass


def main():
    parser = argparse.ArgumentParser(description="AssembledHOI 可视化验证平台")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--project", type=Path, default=ROOT.parent / "gaussiandreamer")
    parser.add_argument("--python", type=Path, default=Path("/usr/local/miniconda/envs/gaussiandreamer/bin/python"))
    parser.add_argument("--archive", type=Path, default=ROOT.parent / "gaussiandreamer_sd2_1")
    parser.add_argument("--storage", type=Path, default=ROOT / "online_generation/.runs")
    parser.add_argument("--gpu", type=int, default=0)
    parser.add_argument("--steps", type=int, default=2400)
    parser.add_argument("--resolution", type=int, default=1024)
    parser.add_argument("--views", type=int, default=120)
    args = parser.parse_args()
    if not (1 <= args.steps <= 2400 and 128 <= args.resolution <= 1024 and 1 <= args.views <= 120):
        parser.error("步骤数、分辨率或视角数超出支持范围。")

    def interrupt(_signum, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    with ThreadingHTTPServer((args.host, args.port), PlatformHandler) as server:
        server.archive = args.archive
        server.jobs = GenerationJobs(
            args.project, args.python.resolve(), args.storage, args.gpu,
            args.steps, args.resolution, args.views,
        )
        print(f"AssembledHOI · http://{args.host}:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.jobs.stop()


if __name__ == "__main__":
    main()
