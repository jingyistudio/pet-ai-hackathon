# 抠图轮廓"去毛刺/平滑"对比(不重新生成)。在 alpha matting 结果上试不同平滑度。
# 用法: python3 smooth_compare.py <raw_white.png> <outdir>
import sys, os
from rembg import remove, new_session
from PIL import Image, ImageFilter

raw, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
session = new_session('isnet-general-use')
src = Image.open(raw).convert('RGBA')

# 一次 alpha matting 去污抠图，后面只改 alpha 的平滑处理
base = remove(src, session=session, alpha_matting=True,
              alpha_matting_foreground_threshold=240,
              alpha_matting_background_threshold=10,
              alpha_matting_erode_size=0)
br, bg, bb, ba = base.split()

def assemble(a):
    out = base.copy(); out.putalpha(a); return out

def median(a, size, times=1):
    for _ in range(times):
        a = a.filter(ImageFilter.MedianFilter(size))
    return a

def erode(a, px):
    for _ in range(px):
        a = a.filter(ImageFilter.MinFilter(3))
    return a

def feather(a, px):
    return a.filter(ImageFilter.GaussianBlur(px))

variants = {
    'A_当前_无平滑': assemble(feather(ba, 0.4)),
    'B_中值3_羽化0.5': assemble(feather(median(ba, 3), 0.5)),
    'C_中值5_羽化0.6': assemble(feather(median(ba, 5), 0.6)),
    'D_收1_中值5_羽化0.8': assemble(feather(median(erode(ba, 1), 5), 0.8)),
}

purple = Image.new('RGBA', src.size, (230, 222, 247, 255))
W, H = src.size
for name, img in variants.items():
    img.save(os.path.join(outdir, f'{name}.png'))
    comp = Image.alpha_composite(purple, img)
    # 右侧边缘(用户圈的区域)放大
    crop = comp.crop((int(W*0.60), int(H*0.42), int(W*0.98), int(H*0.80))).resize((570, 570))
    crop.convert('RGB').save(os.path.join(outdir, f'_右边_{name}.png'))
    print(f'  {name} ✅')
print('对比目录:', outdir)
