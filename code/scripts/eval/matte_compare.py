# 抠图边缘策略对比(不重新生成，只在已有白底原图上试)。输出多版透明件 + 洋红底边缘放大对比。
# 用法: python3 matte_compare.py <raw_white.png> <outdir>
import sys, os
from rembg import remove, new_session
from PIL import Image, ImageFilter

raw, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
session = new_session('isnet-general-use')
src = Image.open(raw).convert('RGBA')

def feather(img, px):
    r, g, b, a = img.split()
    a = a.filter(ImageFilter.GaussianBlur(px))
    out = img.copy(); out.putalpha(a); return out

def erode(img, px):
    r, g, b, a = img.split()
    for _ in range(px):
        a = a.filter(ImageFilter.MinFilter(3))
    out = img.copy(); out.putalpha(a); return out

# 边缘去污：把半透明边缘像素的 RGB 用邻近不透明像素填充(去掉暗/杂色透出)
def defringe(img):
    from PIL import Image as I
    rgb = img.convert('RGB')
    a = img.split()[3]
    # 用 MaxFilter 把内部颜色向外扩，再只在边缘处替换 RGB，alpha 不变
    spread = rgb.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1))
    base = I.composite(rgb, spread, a.point(lambda v: 255 if v > 200 else 0))
    out = base.convert('RGBA'); out.putalpha(a); return out

variants = {
    'A_当前_feather0.8': feather(remove(src, session=session, post_process_mask=True), 0.8),
    'B_收1px_feather0.6': feather(erode(remove(src, session=session, post_process_mask=True), 1), 0.6),
    'C_alphamatting_e0': feather(remove(src, session=session, alpha_matting=True,
        alpha_matting_foreground_threshold=240, alpha_matting_background_threshold=10,
        alpha_matting_erode_size=0), 0.4),
    'D_收1px_去污_feather0.5': feather(defringe(erode(remove(src, session=session, post_process_mask=True), 1)), 0.5),
}

mag = Image.new('RGBA', src.size, (255, 0, 255, 255))
for name, img in variants.items():
    img.save(os.path.join(outdir, f'{name}.png'))
    comp = Image.alpha_composite(mag, img)
    # 底部爪子边缘放大
    W, H = src.size
    crop = comp.crop((int(W*0.30), int(H*0.72), int(W*0.70), int(H*0.99))).resize((640, 432))
    crop.convert('RGB').save(os.path.join(outdir, f'_edge底_{name}.png'))
    print(f'  {name} ✅')
print('对比目录:', outdir)
