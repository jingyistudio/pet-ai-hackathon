# 抠图模型对比：isnet(当前) vs BiRefNet(更强边缘)。都做去污+轻羽化。裁右脸/耳边缘看锯齿。
# 用法: python3 birefnet_compare.py <raw_white.png> <outdir>
import sys, os
import numpy as np
from rembg import remove, new_session
from PIL import Image, ImageFilter

raw, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
src = Image.open(raw).convert('RGBA')

def defringe(img, t=200):
    rgb = np.array(img.convert('RGB')); a = np.array(img.split()[3])
    op = a > t
    if not op.any(): return img
    from scipy.ndimage import distance_transform_edt
    idx = distance_transform_edt(~op, return_distances=False, return_indices=True)
    out = Image.fromarray(np.dstack([rgb[tuple(idx)], a]).astype('uint8')); return out

def finish(img, feather=0.4):
    img = defringe(img)
    r, g, b, a = img.split()
    a = a.filter(ImageFilter.GaussianBlur(feather)); img.putalpha(a); return img

models = {
    'isnet': dict(session='isnet-general-use', am=True),
    'birefnet': dict(session='birefnet-general', am=False),
}
purple = Image.new('RGBA', src.size, (230, 222, 247, 255))
W, H = src.size
for name, cfg in models.items():
    s = new_session(cfg['session'])
    if cfg['am']:
        out = remove(src, session=s, alpha_matting=True, alpha_matting_foreground_threshold=240,
                     alpha_matting_background_threshold=10, alpha_matting_erode_size=0)
    else:
        out = remove(src, session=s)
    out = finish(out)
    out.save(os.path.join(outdir, f'{name}.png'))
    comp = Image.alpha_composite(purple, out)
    comp.convert('RGB').save(os.path.join(outdir, f'_紫底_{name}.png'))
    comp.crop((int(W*0.52), int(H*0.06), int(W*0.86), int(H*0.66))).resize((480, 848)).convert('RGB').save(os.path.join(outdir, f'_右边缘_{name}.png'))
    print(f'  {name} ✅')
print('对比目录:', outdir)
