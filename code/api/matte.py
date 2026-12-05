"""
Vercel Python — u2netp background removal (slim onnxruntime, no rembg package).

POST /api/matte  {"imageBase64":"..."} → {"pngBase64":"...","model":"u2netp"}
"""
from __future__ import annotations

import base64
import json
import os
import urllib.request
from http.server import BaseHTTPRequestHandler
from io import BytesIO

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageFilter

_MODEL_URL = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx"
# Lambda filesystem is read-only except /tmp — cache the onnx model there.
_U2NET_HOME = os.environ.get("U2NET_HOME") or os.path.join(
    os.environ.get("TMPDIR", "/tmp"), "moodmold-u2net"
)
_ORT_SESSION = None


def _model_path() -> str:
    os.makedirs(_U2NET_HOME, exist_ok=True)
    path = os.path.join(_U2NET_HOME, "u2netp.onnx")
    if not os.path.isfile(path):
        urllib.request.urlretrieve(_MODEL_URL, path)
    return path


def _session() -> ort.InferenceSession:
    global _ORT_SESSION
    if _ORT_SESSION is None:
        opts = ort.SessionOptions()
        opts.log_severity_level = 3
        _ORT_SESSION = ort.InferenceSession(
            _model_path(), sess_options=opts, providers=["CPUExecutionProvider"],
        )
    return _ORT_SESSION


def _mask(img: Image.Image) -> Image.Image:
    im = img.convert("RGB").resize((320, 320), Image.Resampling.LANCZOS)
    ary = np.array(im, dtype=np.float32)
    ary /= max(float(np.max(ary)), 1e-6)
    mean = (0.485, 0.456, 0.406)
    std = (0.229, 0.224, 0.225)
    tmp = np.zeros((320, 320, 3), dtype=np.float32)
    for c in range(3):
        tmp[:, :, c] = (ary[:, :, c] - mean[c]) / std[c]
    inp = tmp.transpose((2, 0, 1))
    sess = _session()
    name = sess.get_inputs()[0].name
    out = sess.run(None, {name: np.expand_dims(inp, 0).astype(np.float32)})[0][:, 0, :, :]
    pred = (out - np.min(out)) / max(float(np.max(out) - np.min(out)), 1e-6)
    mask = Image.fromarray((np.squeeze(pred) * 255).astype("uint8"), mode="L")
    return mask.resize(img.size, Image.Resampling.LANCZOS)


def matte_bytes(raw: bytes) -> bytes:
    im = Image.open(BytesIO(raw)).convert("RGBA")
    im.putalpha(_mask(im))
    r, g, b, a = im.split()
    a = a.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.2))
    im.putalpha(a)
    buf = BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _cors(h: BaseHTTPRequestHandler) -> None:
    h.send_header("Access-Control-Allow-Origin", "*")
    h.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    h.send_header("Access-Control-Allow-Headers", "Content-Type, X-Matte-Secret")


class handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self):
        self.send_response(204)
        _cors(self)
        self.end_headers()

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        _cors(self)
        self.end_headers()
        self.wfile.write(json.dumps({"status": "ok", "model": "u2netp"}).encode())

    def do_POST(self):
        secret = (os.environ.get("IMAGE_REMBG_SECRET") or "").strip()
        if secret and self.headers.get("X-Matte-Secret") != secret:
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            _cors(self)
            self.end_headers()
            self.wfile.write(b'{"error":"unauthorized"}')
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads((self.rfile.read(n) if n else b"{}").decode() or "{}")
            b64 = body.get("imageBase64", "")
            if b64.startswith("data:"):
                b64 = b64.split(",", 1)[1]
            png = matte_bytes(base64.b64decode(b64))
            payload = json.dumps({"pngBase64": base64.b64encode(png).decode(), "model": "u2netp"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            _cors(self)
            self.end_headers()
            self.wfile.write(payload)
        except Exception as e:
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            _cors(self)
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode())
