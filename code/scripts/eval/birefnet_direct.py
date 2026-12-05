# 直接用 onnxruntime 跑 BiRefNet(绕开 rembg/pooch 卡顿)。输出透明件 + 去污 + 贴紫底 + 右脸/耳边缘裁切。
# 用法: python3 birefnet_direct.py <raw_white.png> <outdir>
import sys, os, time
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageFilter

raw, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
MODEL = os.path.expanduser('~/.u2net/birefnet-general.onnx')

t0 = time.time()
sess = ort.InferenceSession(MODEL, providers=['CPUExecutionProvider'])
iname = sess.get_inputs()[0].name
print(f'模型加载 {time.time()-t0:.1f}s')

src = Image.open(raw).convert('RGBA')
rgb = src.convert('RGB')

# 预处理(同 rembg BiRefNet: resize1024 → /max → mean/std 归一 → CHW)
mean = (0.485, 0.456, 0.406); std = (0.229, 0.224, 0.225)
im = rgb.resize((1024, 1024), Image.LANCZOS)
ary = np.array(im).astype(np.float32)
ary = ary / max(ary.max(), 1e-6)
t = np.zeros((1024, 1024, 3), np.float32)
for c in range(3):
    t[:, :, c] = (ary[:, :, c] - mean[c]) / std[c]
inp = np.expand_dims(t.transpose(2, 0, 1), 0).astype(np.float32)

t1 = time.time()
out = sess.run(None, {iname: inp})[0]
print(f'推理 {time.time()-t1:.1f}s')

pred = out[:, 0, :, :]
pred = 1.0 / (1.0 + np.exp(-pred))  # BiRefNet 输出是 logits，需先 sigmoid 再当概率
pred = np.squeeze(pred)
print(f'sigmoid 后 alpha 范围 [{pred.min():.2f},{pred.max():.2f}] 均值 {pred.mean():.2f}')
mask = Image.fromarray((pred * 255).astype('uint8'), 'L').resize(src.size, Image.LANCZOS)

res = src.copy(); res.putalpha(mask)

# 去污 + 轻羽化(与标准抠图一致)
def defringe(img, th=200):
    r = np.array(img.convert('RGB')); a = np.array(img.split()[3]); op = a > th
    if not op.any(): return img
    from scipy.ndimage import distance_transform_edt
    idx = distance_transform_edt(~op, return_distances=False, return_indices=True)
    return Image.fromarray(np.dstack([r[tuple(idx)], a]).astype('uint8'))

res = defringe(res)
r, g, b, a = res.split()
a = a.filter(ImageFilter.GaussianBlur(0.4)); res.putalpha(a)
res.save(os.path.join(outdir, 'birefnet.png'))

purple = Image.new('RGBA', src.size, (230, 222, 247, 255))
comp = Image.alpha_composite(purple, res)
comp.convert('RGB').save(os.path.join(outdir, '_紫底_birefnet.png'))
W, H = src.size
comp.crop((int(W*0.52), int(H*0.06), int(W*0.86), int(H*0.66))).resize((480, 848)).convert('RGB').save(os.path.join(outdir, '_右边缘_birefnet.png'))
print('✅ BiRefNet 直跑完成 →', outdir)
