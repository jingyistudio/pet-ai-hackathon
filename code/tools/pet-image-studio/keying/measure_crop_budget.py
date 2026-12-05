# 量「90KB 预算里，有多少花在了宠物身上」——零成本，不调任何 API。
# 复刻生产压缩阶梯 miniprogram/utils/img-upload.js STEPS + MAX_B64，比三种裁法：
#   A 现状   = 整张照片直接压
#   B 裁到宠物 = BiRefNet 定位宠物 bbox + 8% 边距后再压（理想上限：需要能在端上定位宠物）
#   C 居中方裁 = 取最大居中正方形后再压（零依赖，今天就能上）
# 输出关键指标：宠物在【最终发给模型那张图】上有多高（像素）——这才是身份细节能不能活下来的度量。
import sys, os, io, base64, json
import numpy as np
from PIL import Image

STEPS = [(1000, 62), (820, 55), (680, 48), (560, 42), (440, 38), (360, 32)]  # 与 img-upload.js:31-38 一致
MAX_B64 = 90000                                                              # 与 img-upload.js:17 一致
BIREFNET = os.path.expanduser('~/.u2net/birefnet-general.onnx')


def pet_bbox(src):
    """BiRefNet 定位宠物在原图里的 bbox（复刻 rembg_soft.py:14-30 的加载与前处理）。"""
    import onnxruntime as ort
    sess = ort.InferenceSession(BIREFNET, providers=['CPUExecutionProvider'])
    iname = sess.get_inputs()[0].name
    mean, std = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)
    im = src.convert('RGB').resize((1024, 1024), Image.LANCZOS)
    ary = np.array(im).astype(np.float32); ary = ary / max(ary.max(), 1e-6)
    t = np.zeros((1024, 1024, 3), np.float32)
    for c in range(3):
        t[:, :, c] = (ary[:, :, c] - mean[c]) / std[c]
    inp = np.expand_dims(t.transpose(2, 0, 1), 0).astype(np.float32)
    out = sess.run(None, {iname: inp})[0][:, 0, :, :]
    pred = np.squeeze(1.0 / (1.0 + np.exp(-out)))
    mask = Image.fromarray((pred * 255).astype('uint8')).resize(src.size, Image.LANCZOS)
    a = np.array(mask)
    ys, xs = np.where(a > 128)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def ladder(img):
    """复刻 compressForUpload：逐档压 + 真量 base64 长度，达标即停。返回 (档位, b64长度, 出图尺寸)。"""
    best = None
    for (w, q) in STEPS:
        im = img.convert('RGB')
        if im.width > w:                      # compressedWidth 是上限，不放大
            im = im.resize((w, max(1, round(im.height * w / im.width))), Image.LANCZOS)
        buf = io.BytesIO(); im.save(buf, 'JPEG', quality=q)
        b64len = len(base64.b64encode(buf.getvalue()))
        best = {'step': f'{w}px/q{q}', 'b64': b64len, 'size': im.size, 'ok': b64len <= MAX_B64}
        if b64len <= MAX_B64:
            return best
    return best                                # 全档超标：交最小那张（ok=False）


def run(path):
    src = Image.open(path).convert('RGB')
    W, H = src.size
    x0, y0, x1, y1 = pet_bbox(src)
    bw, bh = x1 - x0, y1 - y0
    occupy = (bw * bh) / (W * H)

    arms = {}
    # A 现状：整张压。宠物高度按缩放比例折算。
    a = ladder(src); a['pet_h'] = round(bh * a['size'][1] / H); arms['A 现状(整张压)'] = a

    # B 裁到宠物 + 8% 边距
    m = int(0.08 * max(bw, bh))
    crop = src.crop((max(0, x0 - m), max(0, y0 - m), min(W, x1 + m), min(H, y1 + m)))
    b = ladder(crop); b['pet_h'] = round(bh * b['size'][1] / crop.height); arms['B 裁到宠物(+8%边距)'] = b

    # C 居中最大正方形
    s = min(W, H)
    cx, cy = (W - s) // 2, (H - s) // 2
    csq = src.crop((cx, cy, cx + s, cy + s))
    # 宠物被方裁切掉多少（纵向）
    vis_h = max(0, min(y1, cy + s) - max(y0, cy))
    c = ladder(csq); c['pet_h'] = round(vis_h * c['size'][1] / s)
    c['clip'] = round(100 * (1 - vis_h / bh)) if bh else 0
    arms['C 居中方裁(零依赖)'] = c

    return {'file': os.path.basename(path), 'orig': f'{W}x{H}', 'bbox': f'{bw}x{bh}',
            'occupy': f'{occupy*100:.0f}%', 'arms': arms}


if __name__ == '__main__':
    rows = [run(p) for p in sys.argv[1:]]
    print(json.dumps(rows, ensure_ascii=False, indent=1))
    print('\n================ 宠物在「真正发给模型那张图」上有多高（像素）================')
    hdr = f"{'照片':<12}{'宠物占画面':<12}{'A 现状':<22}{'B 裁到宠物':<22}{'C 居中方裁':<22}"
    print(hdr); print('-' * len(hdr))
    for r in rows:
        a, b, c = (r['arms'][k] for k in ('A 现状(整张压)', 'B 裁到宠物(+8%边距)', 'C 居中方裁(零依赖)'))
        clip = f" 切掉{c['clip']}%" if c.get('clip') else ''
        print(f"{r['file']:<12}{r['occupy']:<12}"
              f"{a['pet_h']}px ({a['step']})   ".ljust(22)
              + f"{b['pet_h']}px ({b['step']}) {b['pet_h']/a['pet_h']:.1f}×  ".ljust(22)
              + f"{c['pet_h']}px ({c['step']}) {c['pet_h']/a['pet_h']:.1f}×{clip}")
