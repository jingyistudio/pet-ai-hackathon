# 量「换层会不会跳 / 哪张更清楚」（2026-10-14 · 首页宠物先静后动闪跳那次留下的量法）
#
# 用法：python3 tools/pet-video-pipeline/measure-frame.py 名字=图片路径 [名字=路径 ...]
#   图片可以是 png / webp / gif，动图只量第 0 帧。
#
# 每张输出：画布尺寸、宠物占画布多高、头顶 / 脚底 / 中心在哪（画布百分比）、
#   放进 iPhone 8 首页那个框（225.7pt 见方，.hc-pet：92% 宽 × 47% 的 72vh 舞台，aspectFit）后头顶 / 脚底差几 pt、
#   主体锐度（主体裁出来缩到同一高度、白底、拉普拉斯方差；数越大越清楚，只能同一只宠物之间比）、
#   以及在三种手机上会被放大几倍（>1 = 放大 = 发糊）。
#
# 判据：底层静态图和会动图第 0 帧「头顶 / 脚底 / 高占」差 ≤ 0.5% 才算不跳（225.7pt 框里约 1pt）。
#   出片流水线规格：600×600、身高 84%（宽封顶 90%）、脚底离底 6%（normalize-alpha-video.py 600 0.84 0.90 0.06），
#   poster＝规格化后的第 0 帧，和会动图像素级重合；形象图 avatar 是生成时的原构图，每只不同，不能拿来垫底。
import sys
from PIL import Image, ImageFilter, ImageStat

BOX_PT = min(0.92 * 375, 0.47 * 0.72 * 667)  # iPhone 8 首页框边长（pt）
PHONES = [('iPhone 8', 375, 667, 2), ('iPhone 14', 390, 844, 3), ('Pro Max', 430, 932, 3)]


def load(p):
    im = Image.open(p)
    try:
        im.seek(0)
    except Exception:
        pass
    return im.convert('RGBA')


def sharp(im, bb, target_h=450):
    crop = im.crop(bb)
    s = target_h / crop.size[1]
    crop = crop.resize((max(1, round(crop.size[0] * s)), target_h), Image.LANCZOS)
    bg = Image.new('RGBA', crop.size, (255, 255, 255, 255))
    bg.alpha_composite(crop)
    g = bg.convert('L').filter(ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], 1, 128))
    return ImageStat.Stat(g).var[0]


for label, p in [a.split('=', 1) for a in sys.argv[1:]]:
    im = load(p)
    W, H = im.size
    bb = im.split()[3].point(lambda v: 255 if v > 40 else 0).getbbox()
    if not bb:
        print(f'{label}: {W}x{H} 没有透明通道 / 全透明，量不了')
        continue
    x0, y0, x1, y1 = bb
    side = max(W, H)
    ups = '  '.join(f'{n} ×{min(0.92 * w, 0.47 * 0.72 * h) * d / side:.2f}' for n, w, h, d in PHONES)
    print(f'{label:16s} {W}x{H}  高占 {(y1 - y0) / H * 100:5.1f}%  头顶 {y0 / H * 100:5.1f}%  脚底 {y1 / H * 100:5.1f}%  中心x {(x0 + x1) / 2 / W * 100:5.1f}%'
          f'  | 框里头顶 {y0 / H * BOX_PT:5.1f}pt 脚底 {y1 / H * BOX_PT:5.1f}pt  | 锐度 {sharp(im, bb):6.1f}  | 放大 {ups}')
