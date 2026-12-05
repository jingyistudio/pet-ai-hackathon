#!/usr/bin/env python3
# 首页高清版 · 第二步：去边后的透明片 → 首页用的 pet-X-hd.webp + 无损首帧（封面母版，给 cover.cjs 压）
#
# 版面规矩：首页每只宠物在屏幕上的【大小和脚的位置】和旧的 pet-X.webp（v14）一模一样，不动布局只变清楚。
#   旧的：600 方图放进 440 CSS 像素的方框。新的：只留「窗口」WIN 那一块（旧方框里 左100 上70 右340 下434，CSS 像素），
#   每 CSS 像素 D 个图像像素（D=3 → 720×1092）。前端 home.wxss 按同一个窗口摆，宠物就和以前重合。
#   ⚠️ 对齐的基准是【旧 media/pet-X.webp 第一帧】——那份文件别删别换（试玩房和社交页还在用它）。
#
# 用法：python3 post.py <pet-cat|pet-pom|pet-yorkie> <gen.mjs 的输出目录> <成品目录> --seg 68:105 [--from-end] [--D 3] [--fps 12] [--q 70]
#   --seg a:b    取原片（24fps）第 a~b 帧做循环：一头闭眼、一头睁眼、中间没有大动作（耳朵摊开之类）。
#                正放 + 倒放（首尾同一帧 → 无缝），所以一圈只眨一次眼。2026-10-11：咪咪 68:105 / 布丁 20:61 / 奶糖 18:59。
#   --from-end   从睁眼那头开始放。🔴 第一帧＝封面＝安卓上看到的那一张（安卓微信里动图 webp 不动，只显示第一帧），必须睁眼。
#   体积几乎只看帧数（q70→q60 只省 8%）：3 倍清楚度下每帧约 35KB，一圈 36~40 帧 ≈ 1.1~1.5MB。
import sys, os, subprocess, json, glob, shutil
import numpy as np
import scipy.ndimage as ndi
from PIL import Image
import imageio_ffmpeg

def arg(n, d):
    return sys.argv[sys.argv.index(n) + 1] if n in sys.argv else d

base, src, out = sys.argv[1], sys.argv[2], sys.argv[3]
D = float(arg('--D', '3')); FPS = int(arg('--fps', '12')); Q = int(arg('--q', '70')); SEG = arg('--seg', '0:121')
FF = imageio_ffmpeg.get_ffmpeg_exe()
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
WIN = (100.0, 70.0, 340.0, 434.0)
OLD_K = 440.0 / 600.0
os.makedirs(out, exist_ok=True)

def alpha_bbox(im, thr=24):
    a = np.array(im.getchannel('A')); ys, xs = np.where(a > thr)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1

# ① 旧首帧的宠物范围（CSS 像素）
old = Image.open(f'{REPO}/media/{base}.webp'); old.seek(0)
ox0, oy0, ox1, oy1 = alpha_bbox(old.convert('RGBA'))
o_cx, o_bot, o_h = (ox0 + ox1) / 2 * OLD_K, oy1 * OLD_K, (oy1 - oy0) * OLD_K

# ② 拆帧、取段、抽帧
tmp = os.path.join(out, f'_src_{base}')
if not os.path.isdir(tmp) or not os.listdir(tmp):
    os.makedirs(tmp, exist_ok=True)
    subprocess.run([FF, '-v', 'error', '-y', '-i', os.path.join(src, '_defr.mov'), os.path.join(tmp, 'f_%04d.png')], check=True)
frames = sorted(glob.glob(tmp + '/f_*.png'))
a, b = [int(x) for x in SEG.split(':')]; b = min(b, len(frames)); step = 24 / FPS
pick = []; i = 0
while a + i * step <= b - 1 + 1e-6:
    pick.append(frames[int(round(a + i * step))]); i += 1

# ③ 缩放 + 摆位：高 = 旧高 × D；脚的中心、脚底和旧的重合。
#    基准帧＝整段原片里高度取中位数的那一帧（睁眼端坐）。别拿循环第一帧：咪咪那段从闭眼开始，
#    闭眼时头是低着的，拿它当基准会把整只放大、脸往下沉（2026-10-11 踩到）。
hs = sorted((alpha_bbox(Image.open(p).convert('RGBA'))[3] - alpha_bbox(Image.open(p).convert('RGBA'))[1], p) for p in frames[::3])
n0 = Image.open(hs[len(hs) // 2][1]).convert('RGBA'); nx0, ny0, nx1, ny1 = alpha_bbox(n0)
s = (o_h * D) / (ny1 - ny0)
CW, CH = int(round((WIN[2] - WIN[0]) * D)), int(round((WIN[3] - WIN[1]) * D))
tx = (o_cx - WIN[0]) * D - (nx0 + nx1) / 2 * s
ty = (o_bot - WIN[1]) * D - ny1 * s

# ④ 清边：蓝幕抠完毛尖上会剩深紫/发蓝的小点（600 版糊着看不出，高清版一眼就看见）。
#    只在离透明处 14px 以内的边缘带里找「发蓝（蓝比红绿都高）或发紫灰（蓝明显高过绿、又不比红低多少，如 97,74,103）」的点，
#    连同所有半透明像素，颜色换成最近的干净毛色；透明度不动 → 轮廓不变。三只的真毛色里都没有这种色。
def clean_edge(im):
    x = np.asarray(im).copy()
    rgb = x[..., :3].astype(np.int16); al = x[..., 3]
    R_, G_, B_ = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    band = ndi.distance_transform_edt(al > 8) <= 14
    spill = ((B_ > np.maximum(R_, G_) + 6) | ((B_ >= G_ + 12) & (B_ >= R_ - 12))) & band & (al > 0)
    bad = spill | ((al > 0) & (al < 250))
    good = (al >= 250) & ~spill
    _, (iy, ix) = ndi.distance_transform_edt(~good, return_indices=True)
    x[..., :3][bad] = x[..., :3][iy[bad], ix[bad]]
    return Image.fromarray(x)

def place(p):
    im = Image.open(p).convert('RGBA')
    im = im.resize((int(round(im.width * s)), int(round(im.height * s))), Image.LANCZOS)
    c = Image.new('RGBA', (CW, CH), (0, 0, 0, 0)); c.alpha_composite(im, (int(round(tx)), int(round(ty))))
    return clean_edge(c)
seq = [place(p) for p in pick]
U = np.zeros((CH, CW), bool)
for im in seq: U |= np.array(im.getchannel('A')) > 8
ys, xs = np.where(U)
margin = {'left': int(xs.min()), 'top': int(ys.min()), 'right': CW - int(xs.max()) - 1, 'bottom': CH - int(ys.max()) - 1}

# ⑤ 正放 + 倒放
if '--from-end' in sys.argv: seq = seq[::-1]
loop = seq + seq[-2:0:-1]
fdir = os.path.join(out, f'_loop_{base}'); shutil.rmtree(fdir, ignore_errors=True); os.makedirs(fdir)
for k, im in enumerate(loop): im.save(os.path.join(fdir, f'{k:04d}.png'), compress_level=1)
webp = os.path.join(out, f'{base}-hd.webp')
subprocess.run([FF, '-v', 'error', '-y', '-framerate', str(FPS), '-i', os.path.join(fdir, '%04d.png'),
                '-c:v', 'libwebp_anim', '-loop', '0', '-lossless', '0', '-q:v', str(Q), '-compression_level', '6', '-an', webp], check=True)
seq[0].save(os.path.join(out, f'{base}-hd-first.png'))   # 无损首帧 → cover.cjs 压成封面
shutil.rmtree(fdir, ignore_errors=True)
info = {'base': base, 'seg': SEG, 'canvas': [CW, CH], 'D': D, 'frames': len(loop), 'fps': FPS, 'loop_s': round(len(loop) / FPS, 2),
        'pet_px': [round((nx1 - nx0) * s), round((ny1 - ny0) * s)], 'old_pet_px': [int(ox1 - ox0), int(oy1 - oy0)],
        'margin_px': margin, 'webp_kb': round(os.path.getsize(webp) / 1024)}
print(json.dumps(info, ensure_ascii=False))
