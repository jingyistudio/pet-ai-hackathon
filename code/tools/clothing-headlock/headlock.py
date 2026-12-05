"""穿衣服 · 锁头（见同目录 README.md）。

把宠物原形象的头（连眉毛、胡子）按五官位置贴回「穿好衣服」的那张图，边缘羽化。不调任何接口、不花钱，本机几秒。
只做平移 + 等比缩放（不旋转、不拉伸五官）——底图是 v2 口令锁了姿势出的，正面端坐，头不会转。

usage:
  python3 headlock.py --src 原形象.png --target 穿好衣服.jpg --out 成品.jpg [--cut 0.576]

退出码：0＝贴好了；3＝对不上（匹配分 < 0.85，或大小差超过三成）→ 这张当没出好，换下一张候选，别硬贴。

坐标都按原图宽高的比例给（默认值量自豆丁丁那张 590 方图：正面端坐、居中，和我们所有形象同一构图）。
⚠️ 换别的宠物先拿一张核一下 --eyes / --neck / --cut 落在哪；接后台时这几个比例最好换成按五官检测出来的。
"""
import argparse
import sys

import cv2
import numpy as np

MIN_SCORE = 0.85
MAX_SCALE_DEV = 0.30

ap = argparse.ArgumentParser()
ap.add_argument('--src', required=True, help='原形象（白底 / 纯色底，出图时的原图，最好 2048）')
ap.add_argument('--target', required=True, help='穿好衣服的那张')
ap.add_argument('--out', required=True)
ap.add_argument('--eyes', default='0.322,0.254,0.661,0.449', help='原图里「眼睛 + 鼻子」那一块：x0,y0,x1,y1（比例）')
ap.add_argument('--neck', type=float, default=0.475, help='原图里头的下沿（比例）：这条线以上整块都贴')
ap.add_argument('--cut', type=float, default=0.576, help='胡子最低到哪（比例）：neck 到 cut 之间只贴连着嘴下的那片浅色胡子')
ap.add_argument('--beard-x', type=float, default=0.492, help='嘴下中点的横坐标（比例），用来认出哪一片是胡子')
a = ap.parse_args()

src = cv2.imread(a.src)
tgt = cv2.imread(a.target)
if src is None or tgt is None:
    print('READ_FAIL'); sys.exit(2)
H, W = tgt.shape[:2]
src_up = cv2.resize(src, (W, H), interpolation=cv2.INTER_LANCZOS4)

# 原图轮廓（浅色底）：最暗通道 < 236 视为宠物；闭运算补洞、只留最大一块并填满
g = src_up.min(axis=2)
sil = (g < 236).astype(np.uint8) * 255
sil = cv2.morphologyEx(sil, cv2.MORPH_CLOSE, np.ones((25, 25), np.uint8))
cnts, _ = cv2.findContours(sil, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
if not cnts:
    print('NO_PET'); sys.exit(2)
big = max(cnts, key=cv2.contourArea)
sil = np.zeros_like(sil)
cv2.drawContours(sil, [big], -1, 255, -1)

yy = np.arange(H, dtype=np.float32)[:, None] * np.ones((1, W), np.float32)
neck, cut = a.neck * H, a.cut * H
# 头＝轮廓里 neck 以上整块（耳朵、脑袋、脸）＋ 往下顺着胡子的形状延（胡子常是标志，不能横着一刀切）。
#   胡子＝neck..cut 之间偏浅的那一片里、连着嘴下中点的那一块；深色的脖子两侧不贴，免得盖住衣领。
light = (src_up.min(axis=2) > 140).astype(np.uint8)
band = ((yy >= neck) & (yy < cut)).astype(np.uint8)
cand = light & band & (sil > 0)
_, lab = cv2.connectedComponents(cand)
seed = lab[min(H - 1, int(neck + 0.02 * H)), int(a.beard_x * W)]
beard = (lab == seed) if seed else np.zeros_like(cand, bool)
headm = ((sil > 0) & (yy < neck)) | beard
k9 = max(3, int(0.015 * W))
headm = cv2.morphologyEx(headm.astype(np.uint8) * 255, cv2.MORPH_CLOSE, np.ones((k9, k9), np.uint8))
s0 = W / 590.0  # 羽化宽度按 590 那张调的，等比放大
head = cv2.GaussianBlur(headm.astype(np.float32) / 255, (0, 0), 4.0 * s0)
head = np.minimum(head, (sil > 0).astype(np.float32))  # 不超出原轮廓
head = cv2.GaussianBlur(head, (0, 0), 1.2 * s0)

# 对齐：「眼睛 + 鼻子」那一块当模板，在成品上多尺度找（姿势已锁，不找旋转）。
#   SIFT 试过：毛的质感两边差太多，59 个匹配只有 11 个对得上，不可用。
gs = cv2.GaussianBlur(cv2.cvtColor(src_up, cv2.COLOR_BGR2GRAY), (0, 0), 3)
gt = cv2.GaussianBlur(cv2.cvtColor(tgt, cv2.COLOR_BGR2GRAY), (0, 0), 3)
ex = [float(v) for v in a.eyes.split(',')]
X0, Y0, X1, Y1 = int(ex[0] * W), int(ex[1] * H), int(ex[2] * W), int(ex[3] * H)
tpl0 = gs[Y0:Y1, X0:X1]
k = 0.25  # 在 1/4 分辨率上搜，快
gts = cv2.resize(gt, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
best = (-2, 1, 0, 0)
for s in np.arange(1 - MAX_SCALE_DEV - 0.05, 1 + MAX_SCALE_DEV + 0.06, 0.01):
    t = cv2.resize(tpl0, None, fx=s * k, fy=s * k, interpolation=cv2.INTER_AREA)
    if t.shape[0] >= gts.shape[0] or t.shape[1] >= gts.shape[1]:
        continue
    r = cv2.matchTemplate(gts[: int(gts.shape[0] * 0.7)], t, cv2.TM_CCOEFF_NORMED)
    _, mx, _, loc = cv2.minMaxLoc(r)
    if mx > best[0]:
        best = (mx, s, loc[0] / k, loc[1] / k)
score, scale, lx, ly = best
M = np.float32([[scale, 0, lx - scale * X0], [0, scale, ly - scale * Y0]])
print('match %.3f scale %.2f shift %.0f,%.0f' % (score, scale, M[0, 2], M[1, 2]))
if score < MIN_SCORE or abs(scale - 1) > MAX_SCALE_DEV:
    print('ALIGN_FAIL'); sys.exit(3)

warp = cv2.warpAffine(src_up, M, (W, H), flags=cv2.INTER_LANCZOS4, borderValue=(255, 255, 255))
alpha = cv2.warpAffine(head, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=0)[..., None]
wsil = cv2.warpAffine(sil, M, (W, H), flags=cv2.INTER_NEAREST, borderValue=0)

# 头顶那一圈：成品在原轮廓外多长出来的毛（鬃毛、更大的头）刷回背景色
bg = np.median(np.concatenate([tgt[:40, :40].reshape(-1, 3), tgt[:40, -40:].reshape(-1, 3)]), axis=0)
ywarp = cv2.warpAffine(yy, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=1e9)  # 每个成品像素对应的原图 y（近似）
outside = (cv2.dilate(wsil, np.ones((5, 5), np.uint8)) == 0) & (ywarp < neck)
fur = tgt.min(axis=2) < 248
clean = cv2.dilate((outside & fur).astype(np.uint8), np.ones((7, 7), np.uint8)).astype(np.float32)
clean = clean * (cv2.dilate(wsil, np.ones((5, 5), np.uint8)) == 0)
clean = cv2.GaussianBlur(clean, (0, 0), 2.5)[..., None]
base = tgt.astype(np.float32) * (1 - clean) + bg[None, None, :] * clean

out = base * (1 - alpha) + warp.astype(np.float32) * alpha
cv2.imwrite(a.out, np.clip(out, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 92])
print('ok', a.out)
