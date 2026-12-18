"""Generate a static GLB locally through the same Wring dispatcher used by the Agent.

No server or network downloads. Run in a checkout with Wring and its pinned
weights. The offline preview embeds only the generated mesh, never the photo.
"""
from __future__ import annotations

import argparse
from base64 import b64encode
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import webbrowser

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]


def preview(blob, media=(), *, original=None):
    template = (HERE / "preview.template.html").read_text(encoding="utf-8")
    viewer = (HERE / "viewer.js").read_text(encoding="utf-8").replace("export function", "function")
    samples = [{"id": "mesh", "title": "三维模型", "data": b64encode(blob).decode("ascii"), "media": media}]
    if original is not None:
        samples[0].update(id="mesh-lite", title="轻量模型", label="轻量版")
        samples.append({"id": "mesh", "title": "原始模型", "label": "原版",
                        "data": b64encode(original).decode("ascii")})
    encoded = json.dumps(samples).replace("<", "\\u003c")
    return template.replace("/*LIB*/", viewer).replace("/*SAMPLES*/", encoded)


def main():
    parser = argparse.ArgumentParser(description="Wring · 用本机 GPU 从单张图片生成 GLB")
    parser.add_argument("image", type=Path, help="单张 PNG、JPEG 或 WebP，建议透明或纯色背景")
    parser.add_argument("--weights-root", type=Path, default=Path(os.environ.get(
        "WRING_WEIGHTS_ROOT", Path.home() / ".cache/wring/huggingface")))
    parser.add_argument("--device", default="auto", choices=["auto", "mps", "cuda"])
    parser.add_argument("--output", type=Path, help="新建目录，默认在图片旁创建")
    parser.add_argument("--open", action="store_true", help="完成后打开本地预览")
    args = parser.parse_args()
    image = args.image.expanduser().resolve()
    if not image.is_file() or not 0 < image.stat().st_size <= 20 << 20:
        parser.error("请选择不超过 20 MiB 的图片。")
    output = (args.output or image.with_name(
        image.stem + "-3d-" + datetime.now().strftime("%Y%m%d-%H%M%S"))).expanduser().resolve()
    if output.exists():
        parser.error("输出目录已存在。请指定新的目录。")
    sys.path.insert(0, str(ROOT))
    from wring.models.triposr.contract import GRID, IMPLEMENTATION, MODEL, TASK, SHA256
    from wring.models.triposr.mesh import evidence
    payload = {"task": TASK, "grid_resolution": GRID, "images": [str(image)]}
    request = {"schema": "wring.model-request.v1", "model": MODEL, "payload": payload}
    print("正在用本机 GPU 重建形状，首次加载需要校验权重。", flush=True)
    with tempfile.TemporaryDirectory(prefix="wring-mesh-") as tmp:
        job = Path(tmp) / "request.json"
        job.write_text(json.dumps(request), encoding="utf-8")
        env = dict(os.environ, HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", PYTORCH_ENABLE_MPS_FALLBACK="0")
        result = subprocess.run([
            sys.executable, "-B", "-m", "wring.runner", "--dispatcher", "--implementation", IMPLEMENTATION,
            "--weights-root", str(args.weights_root.expanduser().resolve()), "--device", args.device,
            "--execute-request", str(job), "--output-dir", tmp,
        ], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)
        if result.returncode:
            print(result.stdout[-1200:], file=sys.stderr)
            parser.error("生成失败。请检查图片、GPU、依赖与权重。未使用外部模型服务。")
        answer = json.loads(result.stdout)
        metrics = answer["extra_metrics"]
        if (answer["artifact_path"] != "mesh.glb" or not metrics.get("network_isolated")
                or metrics.get("inference_device", "").split(":")[0] not in {"mps", "cuda"}):
            parser.error("未收到隔离 GPU 的有效结果。")
        mesh = Path(tmp) / "mesh.glb"
        proof = evidence(mesh, payload)
        blob = mesh.read_bytes()
        html = preview(blob)
    output.mkdir(parents=True, mode=0o700)
    report = dict(proof, **{k: v for k, v in metrics.items() if k not in proof},
                  sha256=hashlib.sha256(blob).hexdigest(), checkpoint_sha256=SHA256,
                  implementation=IMPLEMENTATION, size_bytes=len(blob))
    (output / "mesh.glb").write_bytes(blob)
    (output / "result.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    page = output / "preview.html"
    page.write_text(html, encoding="utf-8")
    print(f"已生成 {metrics['triangles']:,} 个三角面。\n{output / 'mesh.glb'}\n{page}")
    if args.open:
        webbrowser.open(page.as_uri())


if __name__ == "__main__":
    main()
