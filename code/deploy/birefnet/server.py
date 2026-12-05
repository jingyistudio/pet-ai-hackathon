"""
抠图服务（微信云托管 · China 线 · 境内自托管）。

模型策略（2026-06 改）：默认用 **u2netp（≈4.5MB，已随镜像打包）**。
  - 为何不用 BiRefNet(≈928MB)：那个要把 1GB 模型先传境内对象存储、构建时填 build-arg，
    微信云托管界面对 build-arg 支持差、易卡；而我们的输入是 Seedream 出的【纯白底·单只·干净】
    卡通宠物 —— 抠图里最简单的情形，u2netp 与大模型肉眼几乎无差，却能【一键部署·零外部依赖】。
  - 想升级画质：把 birefnet-general.onnx 放进 models/、设 BIREFNET_MODEL_PATH 指向它、
    并设 MATTE_ARCH=birefnet 即可（见下方 _matte 分支），服务其余不动。

为什么是独立 Python 服务（部署形态评估结论 = Option A，见 （内部文档，未随快照提供）
  - 完美贴合既有接缝：lib/image-rembg.js 的 rembgServiceUrl() 读 IMAGE_REMBG_URL/INTERNAL_URL，
    removeWithRembgUrl() 发 POST {imageBase64} 期望 {pngBase64} —— 本服务实现同一契约，Node 侧零改动。
  - 模型 + onnxruntime/scipy 隔离在自己镜像、独立规格，不拖累 Node API 容器；
    也不像 fal.ai/remove.bg 那样把境内用户宠物照传到海外（合规红线）。

契约（与 api/matte.py 完全一致，故 Node 侧无需改）：
  POST {"imageBase64":"<base64, 容忍 data: 前缀>"}  →  200 {"pngBase64":"<base64>","model":"<arch>"}
  GET   →  200 {"status":"ok","model":"<arch>"}
  OPTIONS → 204 + CORS
  若设了 IMAGE_REMBG_SECRET，POST 需带 X-Matte-Secret 头匹配，否则 401。

抠图管线：
  RGB → resize → /max 归一 → ImageNet mean/std → CHW → 推理 → mask
  → defringe（scipy 最近实心毛色填充，消描边）→ GaussianBlur 轻羽化。
  收边/居中交给 Node 侧 refineAlphaEdges + matteDataUrl 的 tightSquareCharacter，避免双重收边/居中。
  u2netp：输入 320、输出 min-max 归一（与 rembg u2netp 对齐）。
  birefnet：输入 1024、输出 sigmoid（logits）。由 MATTE_ARCH 切换。
"""
from __future__ import annotations

import base64
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageFilter

PORT = int(os.environ.get("PORT", "8080"))
SECRET = (os.environ.get("IMAGE_REMBG_SECRET") or "").strip()
# 架构：u2netp（默认/轻量）或 birefnet（升级版）。决定输入尺寸与输出后处理。
ARCH = (os.environ.get("MATTE_ARCH") or "u2netp").strip().lower()
_DEFAULT_MODEL = "birefnet-general.onnx" if ARCH == "birefnet" else "u2netp.onnx"
MODEL_PATH = (
    os.environ.get("BIREFNET_MODEL_PATH")
    or os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", _DEFAULT_MODEL)
)
INPUT_SIZE = 1024 if ARCH == "birefnet" else 320
FEATHER = float(os.environ.get("BIREFNET_FEATHER", "0.4"))

_MEAN = (0.485, 0.456, 0.406)
_STD = (0.229, 0.224, 0.225)
_ORT_SESSION = None
_INPUT_NAME = None


def _session() -> ort.InferenceSession:
    """持久会话（模块全局）：模型只在进程首个请求加载一次，之后复用。"""
    global _ORT_SESSION, _INPUT_NAME
    if _ORT_SESSION is None:
        if not os.path.isfile(MODEL_PATH):
            raise RuntimeError(
                f"抠图模型缺失：{MODEL_PATH}（arch={ARCH}）。u2netp 应随镜像打包在 models/；"
                f"若用 birefnet 请放入 models/ 并设 BIREFNET_MODEL_PATH。"
            )
        opts = ort.SessionOptions()
        opts.log_severity_level = 3
        _ORT_SESSION = ort.InferenceSession(MODEL_PATH, sess_options=opts, providers=["CPUExecutionProvider"])
        _INPUT_NAME = _ORT_SESSION.get_inputs()[0].name
    return _ORT_SESSION


def _matte(src: Image.Image) -> Image.Image:
    sess = _session()
    im = src.convert("RGB").resize((INPUT_SIZE, INPUT_SIZE), Image.LANCZOS)
    ary = np.array(im).astype(np.float32)
    ary = ary / max(float(ary.max()), 1e-6)  # /max 归一（与 rembg/birefnet 既有实现一致）
    t = np.zeros((INPUT_SIZE, INPUT_SIZE, 3), np.float32)
    for c in range(3):
        t[:, :, c] = (ary[:, :, c] - _MEAN[c]) / _STD[c]
    inp = np.expand_dims(t.transpose(2, 0, 1), 0).astype(np.float32)
    out = sess.run(None, {_INPUT_NAME: inp})[0][:, 0, :, :]
    pred = np.squeeze(out)
    if ARCH == "birefnet":
        pred = 1.0 / (1.0 + np.exp(-pred))  # BiRefNet 输出 logits → sigmoid
    else:
        mi, ma = float(pred.min()), float(pred.max())  # u2netp → min-max 归一
        pred = (pred - mi) / max(ma - mi, 1e-6)
    mask = Image.fromarray((pred * 255).astype("uint8")).resize(src.size, Image.LANCZOS)
    r = src.copy()
    r.putalpha(mask)
    return r


def _defringe(img: Image.Image, th: int = 200) -> Image.Image:
    """半透明边缘 RGB 用最近实心毛色填充，消除深灰/杂色描边。"""
    rgb = np.array(img.convert("RGB"))
    a = np.array(img.split()[3])
    op = a > th
    if not op.any():
        return img
    try:
        from scipy.ndimage import distance_transform_edt

        idx = distance_transform_edt(~op, return_distances=False, return_indices=True)
        filled = rgb[tuple(idx)]
    except Exception:
        # 无 scipy 时退化为 6 次 MaxFilter 膨胀（画质略降，故 requirements 务必装 scipy）。
        spread = Image.fromarray(rgb)
        for _ in range(6):
            spread = spread.filter(ImageFilter.MaxFilter(3))
        filled = rgb.copy()
        filled[~op] = np.array(spread)[~op]
    return Image.fromarray(np.dstack([filled, a]).astype("uint8"))


def matte_bytes(raw: bytes) -> bytes:
    src = Image.open(BytesIO(raw)).convert("RGBA")
    out = _matte(src)
    out = _defringe(out)
    r, g, b, a = out.split()
    # 仅 GaussianBlur 轻羽化。MinFilter 收边交给 Node 侧 refineAlphaEdges（lib/image-rembg.js），
    # 此处不做以免双重收边。
    a = a.filter(ImageFilter.GaussianBlur(FEATHER))
    out.putalpha(a)
    buf = BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


def _cors(h: BaseHTTPRequestHandler) -> None:
    h.send_header("Access-Control-Allow-Origin", "*")
    h.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    h.send_header("Access-Control-Allow-Headers", "Content-Type, X-Matte-Secret")


class handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # 静音默认 stderr 访问日志
        pass

    def _send(self, code: int, payload: bytes, ctype: str = "application/json") -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        _cors(self)
        self.end_headers()
        if payload:
            self.wfile.write(payload)

    def do_OPTIONS(self):
        self.send_response(204)
        _cors(self)
        self.end_headers()

    def do_GET(self):
        # 健康检查：不预加载模型，云托管探活恒通过。
        self._send(200, json.dumps({"status": "ok", "model": ARCH}).encode())

    def do_POST(self):
        if SECRET and self.headers.get("X-Matte-Secret") != SECRET:
            self._send(401, b'{"error":"unauthorized"}')
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads((self.rfile.read(n) if n else b"{}").decode() or "{}")
            b64 = body.get("imageBase64", "")
            if b64.startswith("data:"):
                b64 = b64.split(",", 1)[1]
            png = matte_bytes(base64.b64decode(b64))
            self._send(200, json.dumps({"pngBase64": base64.b64encode(png).decode(), "model": ARCH}).encode())
        except Exception as e:  # noqa: BLE001
            self._send(500, json.dumps({"error": str(e)}).encode())


if __name__ == "__main__":
    # 启动即预热会话（首请求前把模型载入），让冷启动只发生一次。
    try:
        _session()
        print(f"[matte] model loaded: {MODEL_PATH} (arch={ARCH})", flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"[matte] WARN 模型预热失败（首请求会重试或报错）：{e}", flush=True)
    print(f"[matte] listening on 0.0.0.0:{PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), handler).serve_forever()
