# rembg AI 抠形去背景 + 重新居中（解决 Seedream 偏左构图）。用法: python3 rembg_recenter.py <in.png> <out.png>
import sys
from rembg import remove, new_session
from PIL import Image, ImageFilter

inp_path, out_path = sys.argv[1], sys.argv[2]
session = new_session('isnet-general-use')  # 对毛发边缘比 u2net 干净
src = Image.open(inp_path).convert('RGBA')
out = remove(src, session=session, alpha_matting=True,
             alpha_matting_foreground_threshold=245,
             alpha_matting_background_threshold=15,
             alpha_matting_erode_size=4)
# 边缘精修：向内收 1px + 轻羽化
r, g, b, a = out.split()
a = a.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.0))
out.putalpha(a)

# 重新居中：裁到主体 bbox → 等比缩放到画布 ~80% 高 → 居中贴到正方透明画布
bbox = out.getbbox()
subj = out.crop(bbox)
cw, ch = subj.size
S = 1024
target = int(S * 0.80)
scale = target / max(cw, ch) if cw > ch else target / ch
nw, nh = max(1, int(cw * scale)), max(1, int(ch * scale))
subj = subj.resize((nw, nh), Image.LANCZOS)
canvas = Image.new('RGBA', (S, S), (0, 0, 0, 0))
canvas.paste(subj, ((S - nw) // 2, (S - nh) // 2), subj)
canvas.save(out_path)
print(f'✅ rembg 去背景+居中 → {out_path}  主体 {cw}x{ch} → 画布 {S}x{S}')
