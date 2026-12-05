# 轮廓平滑对比(抠图侧,不重生成)：去污 + alpha 轮廓平滑(模糊→重定边→轻羽化)去锯齿/撕边。
# 用法: python3 smooth_alpha.py <raw_white.png> <outdir>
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

def defringe(rgb, a, t=200):
    op = a > t
    if not op.any(): return rgb
    from scipy.ndimage import distance_transform_edt
    idx = distance_transform_edt(~op, return_distances=False, return_indices=True)
    return rgb[tuple(idx)]

rgbF = defringe(rgb0, a0)

# 轮廓平滑：高斯模糊把锯齿“抹匀”，再用陡峭斜坡在 0.5 处重定边(去锯齿但保留 ~softw 的柔边)
def smooth(a, blur, softw=20):
    b = np.array(Image.fromarray(a).filter(ImageFilter.GaussianBlur(blur))).astype(float)
    out = np.clip((b - (128 - softw / 2)) / softw * 255, 0, 255)
    return out.astype('uint8')

def feather(a, px):
    return np.array(Image.fromarray(a).filter(ImageFilter.GaussianBlur(px)))

def build(rgb, a):
    return Image.fromarray(np.dstack([rgb, a]).astype('uint8'))

variants = {
    'A_当前去污': build(rgbF, feather(a0, 0.4)),
    'B_平滑b2': build(rgbF, feather(smooth(a0, 2.0), 0.4)),
    'C_平滑b3': build(rgbF, feather(smooth(a0, 3.0), 0.5)),
    'D_平滑b4': build(rgbF, feather(smooth(a0, 4.0), 0.6)),
}

purple = Image.new('RGBA', src.size, (230, 222, 247, 255))
W, H = src.size
for name, img in variants.items():
    img.save(os.path.join(outdir, f'{name}.png'))
    comp = Image.alpha_composite(purple, img)
    comp.convert('RGB').save(os.path.join(outdir, f'_紫底_{name}.png'))
    # 脸颊圈选区(右脸下颌) + 耳尖各放大一块
    comp.crop((int(W*0.45), int(H*0.30), int(W*0.78), int(H*0.66))).resize((520, 566)).convert('RGB').save(os.path.join(outdir, f'_脸颊_{name}.png'))
    comp.crop((int(W*0.55), int(H*0.02), int(W*0.92), int(H*0.30))).resize((560, 424)).convert('RGB').save(os.path.join(outdir, f'_耳尖_{name}.png'))
    print(f'  {name} ✅')
print('对比目录:', outdir)
