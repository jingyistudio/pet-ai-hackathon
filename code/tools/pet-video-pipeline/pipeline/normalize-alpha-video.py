#!/usr/bin/env python3
# 把"带 alpha 的宠物视频"规格化到统一画布:裁到主体边界 → 缩放到标准方画布,
# 主体占一致比例、水平居中、底部对齐。这样不同宠物在 UI 里大小/位置一致。
#
# 用法: python3 normalize-alpha-video.py 输入.mov 输出前缀 [size] [fill_h] [cap_w] [bottom] [fps]
#   size=画布边长(默认600) fill_h=主体高占比(默认0.76) cap_w=主体宽上限(默认0.90)
#   bottom=底部留白比(默认0.06) fps=输出帧率(默认取源)
import sys, os, glob, tempfile, subprocess
import imageio_ffmpeg
from PIL import Image
import numpy as np

FF = imageio_ffmpeg.get_ffmpeg_exe()
src = sys.argv[1]; outbase = sys.argv[2]
S       = int(sys.argv[3]) if len(sys.argv) > 3 else 600
FILL_H  = float(sys.argv[4]) if len(sys.argv) > 4 else 0.76
CAP_W   = float(sys.argv[5]) if len(sys.argv) > 5 else 0.90
BOTTOM  = float(sys.argv[6]) if len(sys.argv) > 6 else 0.06
fps_arg = sys.argv[7] if len(sys.argv) > 7 else None

def src_fps(p):
    out = subprocess.run([FF, "-i", p], capture_output=True, text=True).stderr
    import re
    m = re.search(r"([0-9.]+) fps", out)
    return m.group(1) if m else "30"
fps = fps_arg or src_fps(src)

def run_ff(args, what):
    # 同 defringe:检查返回码 + 失败打 ffmpeg stderr 末尾,避免 exit0 出半成品、下游才莫名 ENOENT。
    p = subprocess.run(args, capture_output=True, text=True)
    if p.returncode != 0:
        sys.stderr.write(f"\n===FFMPEG_ERR_TAIL ({what})===\n" + (p.stderr or "")[-1400:] + "\n===END===\n")
        sys.exit(f"{what} 失败 (returncode={p.returncode})")
    return p

tmp = tempfile.mkdtemp(prefix="norm_")
ins, outs = os.path.join(tmp, "in"), os.path.join(tmp, "out")
os.makedirs(ins); os.makedirs(outs)
run_ff([FF, "-y", "-i", src, "-vsync", "0", os.path.join(ins, "f_%04d.png")], "规格化·拆帧")
frames = sorted(glob.glob(os.path.join(ins, "f_*.png")))
if not frames:
    sys.exit("规格化·拆帧 得到 0 帧(输入视频可能损坏/无 alpha)")

# 1) 跨帧并集 → 开运算去细线 → 取最大连通块(宠物本体),边界框只圈本体,扔掉竖线/杂点伪影
import scipy.ndimage as ndi
acc = None
for f in frames:
    a = np.array(Image.open(f).convert("RGBA"))[:, :, 3]
    acc = a if acc is None else np.maximum(acc, a)
clean = ndi.binary_opening(acc > 20, iterations=2)   # 抹掉 ≤4px 的细线/细桥
lbl, n = ndi.label(clean)
if n >= 1:
    sizes = ndi.sum(np.ones_like(lbl), lbl, range(1, n + 1))
    big = lbl == (int(np.argmax(sizes)) + 1)
else:
    big = acc > 20
mask = ndi.binary_dilation(big, iterations=4)         # 补回开运算的收缩 + 保留羽化边
maskU8 = (mask * 255).astype("uint8")
ys, xs = np.where(mask)
x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
bw, bh = x1 - x0, y1 - y0
# 2) 统一缩放比:让主体高=FILL_H*S,但宽不超过 CAP_W*S
scale = min(FILL_H * S / bh, CAP_W * S / bw)
nw, nh = int(round(bw * scale)), int(round(bh * scale))
ox = (S - nw) // 2                         # 水平居中
oy = int(round(S * (1 - BOTTOM))) - nh     # 底部对齐
print(f"主体 {bw}x{bh} -> {nw}x{nh}  画布 {S}x{S}  高占比 {nh/S*100:.0f}%  fps={fps}")

for i, f in enumerate(frames):
    arr = np.array(Image.open(f).convert("RGBA"))
    arr[:, :, 3] = np.minimum(arr[:, :, 3], maskU8)   # 抹掉本体以外的伪影(竖线等)
    im = Image.fromarray(arr, "RGBA").crop((x0, y0, x1, y1)).resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    canvas.alpha_composite(im, (ox, oy))
    canvas.save(os.path.join(outs, f"o_{i:04d}.png"))

pat = os.path.join(outs, "o_%04d.png")
run_ff([FF, "-y", "-framerate", fps, "-i", pat, "-c:v", "libvpx-vp9",
        "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-b:v", "0", "-crf", "30",
        f"{outbase}.webm"], "规格化·webm编码")
# qtrle 透明只认 argb(见 defringe 注释:rgba 在 ffmpeg5.1 不自动转→编码失败)
run_ff([FF, "-y", "-framerate", fps, "-i", pat, "-c:v", "qtrle", "-pix_fmt", "argb", f"{outbase}.mov"], "规格化·mov编码")
assert os.path.exists(f"{outbase}.mov"), f"未产出 {outbase}.mov"
# 首帧海报(透明 PNG)——必须取「第 0 帧」o_0000.png:
#   前端策略是「先显示 poster 静态图 → 视频后台加载好后自动起播」。视频从第 0 帧开播,
#   poster 也用第 0 帧,两者是同一画面 → 切换瞬间位置/尺寸/姿态完全对齐,用户无感(无黑边、不跳)。
#   命名用连字符 {outbase}-poster.png,直接对齐前端读取的 assets/{petId}-idle-poster.png。
poster = os.path.join(outs, "o_0000.png")
if os.path.exists(poster):
    Image.open(poster).convert("RGBA").save(f"{outbase}-poster.png")
print(f"完成 -> {outbase}.webm / {outbase}.mov / {outbase}-poster.png")
