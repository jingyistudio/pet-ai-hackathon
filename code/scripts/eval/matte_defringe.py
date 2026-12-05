# 抠图侧优化(不重生成)：边缘去污(消深灰描边) + 轻收边去毛尖锯齿。在自然毛那张上对比。
# 用法: python3 matte_defringe.py <raw_white.png> <outdir>
import sys, os
import numpy as np
from rembg import remove, new_session
from PIL import Image, ImageFilter

raw, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
session = new_session('isnet-general-use')
src = Image.open(raw).convert('RGBA')

base = remove(src, session=session, alpha_matting=True,
              alpha_matting_foreground_threshold=240,
              alpha_matting_background_threshold=10,
              alpha_matting_erode_size=0)
rgb0 = np.array(base.convert('RGB'))
a0 = np.array(base.split()[3])

# 去污：每个非实心像素的 RGB 用“最近的实心毛色”填充 → 半透明边不再透出深灰
def defringe(rgb, a, op_thresh=200):
    op = a > op_thresh
    if op.sum() == 0:
        return rgb
    try:
        from scipy.ndimage import distance_transform_edt
        idx = distance_transform_edt(~op, return_distances=False, return_indices=True)
        return rgb[tuple(idx)]
    except Exception:
        # 回退：多次 MaxFilter 向外扩色
        img = Image.fromarray(rgb)
        for _ in range(6):
            img = img.filter(ImageFilter.MaxFilter(3))
        spread = np.array(img)
        out = rgb.copy(); out[~op] = spread[~op]; return out

def erode(a, px):
    im = Image.fromarray(a)
    for _ in range(px):
        im = im.filter(ImageFilter.MinFilter(3))
    return np.array(im)

def feather(a, px):
    return np.array(Image.fromarray(a).filter(ImageFilter.GaussianBlur(px)))

def median(a, size, t=1):
    im = Image.fromarray(a)
    for _ in range(t):
        im = im.filter(ImageFilter.MedianFilter(size))
    return np.array(im)

def build(rgb, a):
    out = Image.fromarray(np.dstack([rgb, a]).astype('uint8'), 'RGBA')
    return out

rgbF = defringe(rgb0, a0)
variants = {
    'A_当前': build(rgb0, feather(a0, 0.4)),
    'B_去污_羽化0.5': build(rgbF, feather(a0, 0.5)),
    'C_去污_收2_羽化1.0': build(rgbF, feather(erode(a0, 2), 1.0)),
    'D_去污_收2_中值5_羽化1.0': build(rgbF, feather(median(erode(a0, 2), 5), 1.0)),
}

purple = Image.new('RGBA', src.size, (230, 222, 247, 255))
W, H = src.size
for name, img in variants.items():
    img.save(os.path.join(outdir, f'{name}.png'))
    comp = Image.alpha_composite(purple, img)
    comp.convert('RGB').save(os.path.join(outdir, f'_紫底_{name}.png'))
    crop = comp.crop((int(W*0.58), int(H*0.40), int(W*0.99), int(H*0.82))).resize((560, 574))
    crop.convert('RGB').save(os.path.join(outdir, f'_右边_{name}.png'))
    print(f'  {name} ✅')
print('对比目录:', outdir)
