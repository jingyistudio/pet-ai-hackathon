#!/usr/bin/env python3
# 给"已带 alpha 的视频"(QTRLE/argb .mov)去边缘灰环/杂边:
#   逐帧 收边(erode) + 颜色去污(把内部颜色往边缘扩散,顶掉灰边) + 轻羽化
# 重新编码成 VP9 alpha .webm(产品用,alpha_mode:1)+ QTRLE .mov(母版)。
#
# 用法: python3 defringe-alpha-video.py 输入.mov 输出前缀 [fps] [erode_px]
#   例: python3 defringe-alpha-video.py 咪咪/素材/masters/mimi-idle-master.mov /tmp/mimi-idle-clean 30 2
import sys, os, glob, tempfile, subprocess
import imageio_ffmpeg
from PIL import Image, ImageFilter
import numpy as np

FF = imageio_ffmpeg.get_ffmpeg_exe()
src = sys.argv[1]
outbase = sys.argv[2]
fps = sys.argv[3] if len(sys.argv) > 3 else "30"
erode_px = int(sys.argv[4]) if len(sys.argv) > 4 else 2
# 清水印角:br=右下(占画面右30%×下15%)。原本在 key-chroma 用 ffmpeg drawbox 做,但 Debian ffmpeg5.1 的
#   drawbox(color@0:t=fill:replace=1)会 SIGSEGV 崩溃(2026-06-26 矩阵诊断坐实),改到这里用 numpy 抹,可靠。
CLEAR_CORNER = sys.argv[5] if len(sys.argv) > 5 else None

def run_ff(args, what):
    # 跑 ffmpeg 并检查返回码;失败时把被 capture 吞掉的 ffmpeg stderr 末尾打出来再非0退出,
    # 让上层 execSync 抛异常、worker 能回传真实报错(不再 exit0 出半成品、推迟到下游莫名 ENOENT 才爆)。
    p = subprocess.run(args, capture_output=True, text=True)
    if p.returncode != 0:
        sys.stderr.write(f"\n===FFMPEG_ERR_TAIL ({what})===\n" + (p.stderr or "")[-1400:] + "\n===END===\n")
        sys.exit(f"{what} 失败 (returncode={p.returncode})")
    return p

tmp = tempfile.mkdtemp(prefix="defr_")
ins, outs = os.path.join(tmp, "in"), os.path.join(tmp, "out")
os.makedirs(ins); os.makedirs(outs)

# 1) 拆帧(保留 alpha)
run_ff([FF, "-y", "-i", src, "-vsync", "0", os.path.join(ins, "f_%04d.png")], "去边·拆帧")
frames = sorted(glob.glob(os.path.join(ins, "f_*.png")))
if not frames:
    sys.exit("去边·拆帧 得到 0 帧(输入视频可能损坏/无 alpha)")
print(f"{len(frames)} 帧, fps={fps}, erode={erode_px}px")

def defringe(im):
    im = im.convert("RGBA")
    arr = np.array(im)
    a = arr[:, :, 3]
    # 收边:连续 MinFilter 腐蚀,削掉最外圈灰环
    ai = Image.fromarray(a)
    for _ in range(erode_px):
        ai = ai.filter(ImageFilter.MinFilter(3))
    a2 = np.array(ai)
    # 颜色去污:内部(alpha 高)颜色往边缘扩散,顶掉残留灰色
    rgb = arr[:, :, :3].astype(np.float32)
    known = a2 > 170
    filled = rgb.copy()
    for _ in range(6):
        for dy, dx in [(-1,0),(1,0),(0,-1),(0,1),(-1,-1),(-1,1),(1,-1),(1,1)]:
            sk = np.roll(np.roll(known, dy, 0), dx, 1)
            sr = np.roll(np.roll(filled, dy, 0), dx, 1)
            take = (~known) & sk
            filled[take] = sr[take]; known = known | take
    # 轻羽化 alpha
    a3 = np.array(Image.fromarray(a2).filter(ImageFilter.GaussianBlur(0.6)))
    # 清水印角(替代会崩的 drawbox):把指定角的 alpha 抹成 0 → 该角透明
    if CLEAR_CORNER == "br":
        H, W = a3.shape
        a3[int(H * 0.85):, int(W * 0.70):] = 0       # 右下 30%×15%
    elif CLEAR_CORNER == "bl":
        H, W = a3.shape
        a3[int(H * 0.85):, :int(W * 0.30)] = 0
    elif CLEAR_CORNER == "tr":
        H, W = a3.shape
        a3[:int(H * 0.15), int(W * 0.70):] = 0
    elif CLEAR_CORNER == "tl":
        H, W = a3.shape
        a3[:int(H * 0.15), :int(W * 0.30)] = 0
    return Image.fromarray(np.dstack([filled.astype("uint8"), a3]), "RGBA")

for i, fp in enumerate(frames):
    defringe(Image.open(fp)).save(os.path.join(outs, f"o_{i:04d}.png"))
print("逐帧去污完成,编码中…")

pat = os.path.join(outs, "o_%04d.png")
# VP9 alpha webm(产品用)
run_ff([FF, "-y", "-framerate", fps, "-i", pat, "-c:v", "libvpx-vp9",
        "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-b:v", "0", "-crf", "30",
        f"{outbase}.webm"], "去边·webm编码")
# QTRLE mov(母版)——qtrle 透明只认 argb(rgba 在旧版 ffmpeg5.1 不自动转→编码失败),显式指定两版都稳
run_ff([FF, "-y", "-framerate", fps, "-i", pat, "-c:v", "qtrle", "-pix_fmt", "argb", f"{outbase}.mov"],
       "去边·mov编码")
assert os.path.exists(f"{outbase}.mov"), f"未产出 {outbase}.mov"
print(f"完成 -> {outbase}.webm / {outbase}.mov")
