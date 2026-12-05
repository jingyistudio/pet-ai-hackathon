# 首页高清版 · 输入图：透明形象图 → 3:4 竖幅蓝幕（宠物占 86% 高、水平居中、底部留 5%）→ 768×1024 jpg
#   竖幅 + 占满高度＝出片里宠物的像素最多（同样 720p，方图里宠物只占七成高）。
import sys
import numpy as np
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGBA')
a = np.array(im.getchannel('A'))
ys, xs = np.where(a > 24)
x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
ph = y1 - y0
H = int(round(ph / 0.86)); W = int(round(H * 3 / 4))
cx = (x0 + x1) / 2
top = int(round(y1 + 0.05 * H - H)); left = int(round(cx - W / 2))
crop = im.crop((left, top, left + W, top + H))  # 越界部分 PIL 补全透明
canvas = Image.new('RGBA', (W, H), (0, 71, 187, 255)); canvas.alpha_composite(crop)  # 蓝幕 #0047BB（咪咪绿眼，不能用绿幕）
canvas.convert('RGB').resize((768, 1024), Image.LANCZOS).save(dst, quality=95)
print('prep', src.split('/')[-1], 'pet', (int(x1 - x0), int(ph)), 'crop', (W, H), '->', dst)
