# 标准抠图：BiRefNet(直连 onnxruntime，绕开 rembg/pooch 卡顿) → 边缘去污(defringe) → 轻羽化 → 重新居中。
# BiRefNet 边缘质量远好于 isnet(无锯齿/撕边)；模型缺失时回退 isnet。不收边→不啃尾巴/细节。
# 用法: python3 rembg_soft.py <in.png> <out.png> [feather=0.4] [fill=0.82]
import sys, os
import numpy as np
from PIL import Image, ImageFilter

inp_path, out_path = sys.argv[1], sys.argv[2]
feather = float(sys.argv[3]) if len(sys.argv) > 3 else 0.4
fill = float(sys.argv[4]) if len(sys.argv) > 4 else 0.82
BIREFNET = os.path.expanduser('~/.u2net/birefnet-general.onnx')


def matte_birefnet(src):
    """BiRefNet 直连 onnxruntime：resize1024 → /max → mean/std → 推理 → sigmoid → 原尺寸 alpha。"""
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
    pred = 1.0 / (1.0 + np.exp(-out))           # logits → sigmoid
    pred = np.squeeze(pred)
    mask = Image.fromarray((pred * 255).astype('uint8')).resize(src.size, Image.LANCZOS)
    r = src.copy(); r.putalpha(mask); return r


def matte_isnet(src):
    from rembg import remove, new_session
    s = new_session('isnet-general-use')
    try:
        return remove(src, session=s, alpha_matting=True, alpha_matting_foreground_threshold=240,
                      alpha_matting_background_threshold=10, alpha_matting_erode_size=0)
    except Exception:
        return remove(src, session=s, post_process_mask=True)


def defringe(img, th=200):
    """半透明边缘 RGB 用最近实心毛色填充，消除深灰/杂色描边。"""
    rgb = np.array(img.convert('RGB')); a = np.array(img.split()[3]); op = a > th
    if not op.any():
        return img
    try:
        from scipy.ndimage import distance_transform_edt
        idx = distance_transform_edt(~op, return_distances=False, return_indices=True)
        filled = rgb[tuple(idx)]
    except Exception:
        spread = Image.fromarray(rgb)
        for _ in range(6):
            spread = spread.filter(ImageFilter.MaxFilter(3))
        filled = rgb.copy(); filled[~op] = np.array(spread)[~op]
    return Image.fromarray(np.dstack([filled, a]).astype('uint8'))


src = Image.open(inp_path).convert('RGBA')
if os.path.exists(BIREFNET):
    try:
        out = matte_birefnet(src); engine = 'BiRefNet'
    except Exception as e:
        print(f'   ⚠️ BiRefNet 失败({e})，回退 isnet'); out = matte_isnet(src); engine = 'isnet(回退)'
else:
    out = matte_isnet(src); engine = 'isnet'

out = defringe(out)
r, g, b, a = out.split()
a = a.filter(ImageFilter.GaussianBlur(feather))
out.putalpha(a)

bbox = out.getbbox()
subj = out.crop(bbox)
cw, ch = subj.size
print(f'   引擎 {engine}  主体 bbox {cw}x{ch}  长宽比 {cw/ch:.2f}')

S = 1024
target = int(S * fill)
scale = target / max(cw, ch)
nw, nh = max(1, int(cw * scale)), max(1, int(ch * scale))
subj = subj.resize((nw, nh), Image.LANCZOS)
canvas = Image.new('RGBA', (S, S), (0, 0, 0, 0))
canvas.paste(subj, ((S - nw) // 2, (S - nh) // 2), subj)
canvas.save(out_path)
print(f'✅ {engine} 去污抠图 + 居中 → {out_path}')
