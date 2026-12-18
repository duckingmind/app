"""Local Wring studio. Reconstruct and render on separate offline GPU workers."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from datetime import datetime
from pathlib import Path
import subprocess
import sys
import tempfile
import webbrowser

from generate import ROOT, preview

sys.path.insert(0, str(ROOT))
from wring.models.triposr.studio.asset import MATERIALS, MAX_BYTES, load
from wring.models.triposr.studio.atlas import TEXTURE_SIZES
from wring.models.triposr.studio.finish import FINISHES
from wring.models.triposr.studio.render import BACKENDS, Settings, VIEWS, add_options


def worker_env():
    return dict(os.environ, HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                PYTORCH_ENABLE_MPS_FALLBACK="0", PYTHONDONTWRITEBYTECODE="1")


def worker(module, *args):
    # Finish one isolated GPU process before starting the next.
    subprocess.run([sys.executable, "-B", "-u", "-m", "wring.models.triposr.studio." + module,
                    *map(str, args)], cwd=ROOT, env=worker_env(), check=True)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def check_model(folder):
    data = json.loads((folder / "result.json").read_text())
    if (data.get("schema") != "wring.studio-texture.v1" or data.get("network_isolated") is not True
            or data.get("inference_device", "").split(":")[0] not in ("cuda", "mps")
            or any(data.get(key) != digest(folder / name) for key, name in
                   (("sha256", "mesh.glb"), ("geometry_sha256", "geometry.glb"), ("texture_sha256", "base-color.png")))):
        raise ValueError("没有收到完整的离线 GPU 重建结果。")
    if load(folder / "mesh.glb").png != (folder / "base-color.png").read_bytes():
        raise ValueError("内嵌贴图与输出文件不一致。")
    if data.get("finish_fallback"):
        print("平滑可能改变轮廓或拓扑，已自动保留原始表面。", flush=True)


def optimize(source, folder, reduction, device):
    """Only publish a reduced mesh bound to this input and its original texture."""
    subprocess.run([sys.executable, "-B", "-m", "wring.cli", "model3d", "optimize", str(source),
                    "--output", str(folder), "--device", device, "--reduce", str(reduction)],
                   cwd=ROOT, env=worker_env(), stdout=subprocess.DEVNULL, check=True)
    report, result = folder / "result.json", folder / "mesh.glb"
    if (folder.is_symlink() or set(folder.iterdir()) != {report, result}
            or any(p.is_symlink() or not p.is_file() for p in (report, result))
            or not 0 < report.stat().st_size <= 65536):
        raise ValueError("轻量版模型或运行记录不完整。")
    data = json.loads(report.read_bytes())
    steps = data.get("stages") if isinstance(data, dict) else None
    if (not isinstance(steps, list) or len(steps) != 1 or not isinstance(steps[0], dict)
            or data.get("schema") != "wring.model3d-run.v1" or data.get("status") != "succeeded"
            or data.get("runtime_driver") != "native_plugin"):
        raise ValueError("未收到有效的 Wring 减面记录。")
    step = steps[0]
    metrics, plan = step.get("metrics"), step.get("workload")
    source_hash = digest(source)
    devices = {"auto": ("mps", "cuda", "cuda:0"), "cuda": ("cuda", "cuda:0")}.get(device, (device,))
    if (step.get("implementation") != "mesh-optimize-v1" or step.get("artifact") != result.name
            or not isinstance(plan, dict) or plan.get("task") != "mesh-optimize"
            or plan.get("mode") != "simplify" or plan.get("reduction_percent") != reduction
            or not isinstance(metrics, dict) or metrics.get("network_isolated") is not True
            or metrics.get("inference_device") not in devices
            or any(record.get(key) != source_hash for record, key in
                   ((data, "source_sha256"), (step, "input_sha256"), (metrics, "input_sha256")))
            or not 0 < result.stat().st_size <= MAX_BYTES or step.get("sha256") != digest(result)):
        raise ValueError("减面使用的设备、输入或输出与记录不一致。")
    before, after = load(source), load(result)
    if (len(after.faces) >= len(before.faces) or metrics.get("triangles") != len(after.faces)
            or metrics.get("triangles_before") != len(before.faces) or before.png != after.png
            or (before.roughness, before.metallic) != (after.roughness, after.metallic)):
        raise ValueError("未能在保留贴图和材质的同时减少面数。")
    return len(before.faces), len(after.faces)


def check_render(folder, mesh, options):
    data = json.loads((folder / "render.json").read_text())
    names = {v + ".png" for v in VIEWS} if options.view == "all" else {options.view + ".png"}
    if options.seconds:
        names.add("turntable.mp4")
    if (data.get("schema") != "wring.studio-render.v1" or data.get("network_isolated") is not True
            or data.get("backend") not in BACKENDS or data.get("source_sha256") != digest(mesh)
            or data.get("settings") != vars(options) or set(data.get("files", {})) != names
            or any(data["files"][name] != digest(folder / name) for name in names)):
        raise ValueError("渲染产物或校验记录不完整。")


def gallery(options):
    labels = {"hero": "主视角", "front": "正面", "back": "背面", "left": "左侧", "right": "右侧"}
    views = VIEWS if options.view == "all" else (options.view,)
    stills = [{"label": labels[v], "file": f"renders/{v}.png",
               "transparent": options.background == "transparent"} for v in views]
    if options.seconds:
        stills.append({"label": "转台视频", "file": "renders/turntable.mp4"})
    return stills


def run(args, options):
    source, output = args.source, args.output
    reuse = source.suffix.lower() == ".glb"
    if not source.is_file() or not 0 < source.stat().st_size <= (MAX_BYTES if reuse else 20 << 20):
        raise ValueError("请选择本地图片（最大 20 MiB）或 Wring GLB（最大 64 MiB）。")
    if not reuse and source.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp"):
        raise ValueError("仅支持 PNG、JPEG、WebP 或 Wring GLB。")
    if args.reduce and not 5 <= args.reduce <= 60:
        raise ValueError("减面目标应为 5 到 60 之间的整数百分比，0 表示关闭。")
    if not reuse or args.reduce:
        if args.device == "mps" and options.gpu != 0:
            raise ValueError("MPS 只支持 GPU 0。")
        if not args.mesh_only and ((args.device == "cuda" and options.backend not in ("AUTO", "CUDA", "OPTIX"))
                                   or (args.device == "mps" and options.backend not in ("AUTO", "METAL"))):
            raise ValueError("推理与渲染请选用同一 GPU，或将 --backend 设为 AUTO。")
    if not args.mesh_only:
        options.validate()
    if args.mesh_only and options.seconds:
        raise ValueError("仅生成模型时不能同时请求视频。")
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    mesh = output / "mesh.glb"
    page = output / "preview.html"
    try:
        with tempfile.TemporaryDirectory(prefix=".work-", dir=output) as path:
            temp = Path(path)
            built = temp / "model"
            if reuse:
                asset = load(source)
                built.mkdir()
                (built / "mesh.glb").write_bytes(asset.encode())
                if asset.png:
                    (built / "base-color.png").write_bytes(asset.png)
            else:
                print("正在用本机 GPU 从参考图重建网格与贴图。", flush=True)
                worker("reconstruct", source, built, args.weights_root.expanduser().resolve(), args.device,
                       args.texture_size, args.material, "--finish", args.finish, "--gpu", options.gpu)
                check_model(built)
            (built / "preview.html").write_text(preview((built / "mesh.glb").read_bytes()), encoding="utf-8")
            for name in ("mesh.glb", "geometry.glb", "base-color.png", "result.json", "preview.html"):
                if (built / name).is_file():
                    (built / name).rename(output / name)
            print(f"模型与预览已保存\n{mesh}\n{page}", flush=True)
            original = None
            if args.reduce:
                from wring.models.triposr.studio.reconstruct import inference_device

                print(f"正在生成轻量版，目标减少 {args.reduce}% 的三角面。", flush=True)
                reduced = temp / "optimized"
                old, new = optimize(mesh, reduced, args.reduce, inference_device(args.device, options.gpu))
                original = mesh.read_bytes()
                updated = temp / "preview.html"
                updated.write_text(preview((reduced / "mesh.glb").read_bytes(), original=original), encoding="utf-8")
                reduced.rename(output / "optimized")
                mesh = output / "optimized" / "mesh.glb"
                updated.replace(page)
                print(f"已保留原版。轻量版从 {old:,} 面降至 {new:,} 面，实际减少 {1 - new/old:.1%}。\n{mesh}", flush=True)
            if not args.mesh_only:
                renders = temp / "renders"
                flags = []
                for name, value in vars(options).items():
                    flags.extend(["--" + name.replace("_", "-"), str(value)])
                worker("render", mesh, renders, *flags)
                check_render(renders, mesh, options)
                renders.rename(output / "renders")
                updated = temp / "preview.html"
                updated.write_text(preview(mesh.read_bytes(), gallery(options), original=original), encoding="utf-8")
                updated.replace(page)
                print(f"渲染已完成\n{output / 'renders'}", flush=True)
    except BaseException:
        if mesh.exists():
            print(f"已保留模型。可选择此 GLB 重新渲染，无需再次推理。\n{mesh}", file=sys.stderr)
        else:
            # Remove only our own empty directory, never existing user files.
            try:
                output.rmdir()
            except OSError:
                pass
        raise
    if args.open:
        webbrowser.open(page.as_uri())


def main(argv=None):
    parser = argparse.ArgumentParser(description="Wring 三维工作室 · 图片生成彩色 GLB，或直接渲染已有 Wring GLB")
    parser.add_argument("source", type=Path, help="PNG、JPEG、WebP 或 Wring GLB")
    parser.add_argument("--output", type=Path, help="新建目录，默认在输入文件旁创建")
    parser.add_argument("--weights-root", type=Path, default=Path(os.environ.get(
        "WRING_WEIGHTS_ROOT", Path.home() / ".cache/wring/huggingface")))
    parser.add_argument("--device", choices=("auto", "cuda", "mps"), default="auto")
    parser.add_argument("--texture-size", type=int, default=2048, choices=TEXTURE_SIZES)
    parser.add_argument("--material", choices=MATERIALS, default="satin")
    parser.add_argument("--finish", choices=FINISHES, default="original", help="仅适用于图片输入，光滑物体可选 smooth")
    parser.add_argument("--reduce", type=int, default=0, metavar="PERCENT",
                        help="保留原版并生成轻量版，目标减少 5–60%% 的三角面。默认关闭")
    parser.add_argument("--mesh-only", action="store_true", help="仅输出模型与离线预览，跳过 Blender")
    parser.add_argument("--open", action="store_true", help="完成后打开预览")
    add_options(parser)
    args = parser.parse_args(argv)
    args.source = args.source.expanduser().resolve()
    args.output = (args.output or args.source.with_name(
        args.source.stem + "-studio-" + datetime.now().strftime("%Y%m%d-%H%M%S"))).expanduser().absolute()
    options = Settings(**{k: getattr(args, k) for k in vars(Settings())})
    try:
        run(args, options)
    except FileExistsError:
        parser.error("输出目录已存在，请选择新的目录。")
    except subprocess.CalledProcessError:
        parser.error("离线 GPU 工作进程失败，请检查上面的提示、设备、依赖和本地权重。")
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    except KeyboardInterrupt:
        parser.exit(130, "已停止。\n")


if __name__ == "__main__":
    main()
