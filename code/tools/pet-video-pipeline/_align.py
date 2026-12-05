#!/usr/bin/env python3
# 把【一组】动作切片统一尺寸 + 统一位置，不改内容、不引入黑边。
#
#   `normalize-alpha-video.py` 是**按每段自己的动作范围**缩放的——转圈那段狗站起来了，
#   于是它被缩得和坐着的那几段不一样大。三段单看都没毛病，接起来播就是「忽大忽小、位置横向跳」。
#   不然看起来就是切片凭借的，不是一个完整的宠物在动的感觉了。」
#   ⚠️ 教训（比这个脚本本身值钱）：**验收清单要分两层——逐件 + 成组。**
#
# 用法：
#   直接跑（官方咪咪那 4 段，默认值，行为和以前完全一样）：
#     python3 tools/pet-video-pipeline/_align.py
#   给别的宠物/别的一组切片用：
#     python3 tools/pet-video-pipeline/_align.py \
#       --clips "idle=/abs/idle/idle.mov,shake=/abs/shake/idle.mov,spin=/abs/spin/idle.mov" \
#       --ref idle --outdir /abs/输出目录
#   🔴 `--ref` 指的是【待机那一段】：所有段都缩到它的首帧狗高、脚对齐同一位置。
#      所以**做一组动作切片必须先有待机段**，它不是可有可无的第四段，它是基准。
#
# 把 4 段动作切片【统一尺寸 + 统一位置，不改内容、不引入黑边】重对齐：
#  ① 尺寸：把每段起始帧的猫高缩放到与待机一致(规格化按每段动作范围缩放→尺寸不一,摸摸偏大)。
#  ② 位置：脚横向中心→画布正中、脚底→同高。
#  ③ 干净边：paste 不用 alpha 蒙版(保留抠图去边后的边缘补色)→ lanczos 缩放不会把黑底渗进边缘(修上版黑边 bug)。
import os, sys, subprocess, glob, tempfile, shutil
import imageio_ffmpeg
from PIL import Image
import numpy as np

def _arg(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv): return sys.argv[i + 1]
    return default

FF = imageio_ffmpeg.get_ffmpeg_exe()
REPO = "/path/to/repo"
S = 600
TARGET_CX = 0.50 * S   # 脚横向中心 → 画布正中
TARGET_BY = 0.93 * S   # 脚底 → 93%

# 默认＝官方咪咪那 4 段（不传参数时行为和 2026-06 那版完全一样）
CLIPS = [
    ("pet-cat",        "tools/pet-video-pipeline/_regen_out/wf-idle-A/idle.mov"),   # 待机=尺寸基准
    ("pet-cat-nuzzle", "tools/pet-video-pipeline/_regen_out/nuzzle3/idle.mov"),
    ("pet-cat-bounce", "tools/pet-video-pipeline/_regen_out/wf-play-C/idle.mov"),
    ("pet-cat-tilt",   "tools/pet-video-pipeline/_regen_out/tilt/idle.mov"),
]
REF_NAME = "pet-cat"          # 尺寸基准＝待机那一段
OUTDIR = os.path.join(REPO, "media")

_clips = _arg("--clips")
if _clips:
    CLIPS = []
    for item in _clips.split(","):
        item = item.strip()
        if not item: continue
        name, _, path = item.partition("=")
        CLIPS.append((name.strip(), path.strip()))
    REF_NAME = _arg("--ref", CLIPS[0][0])
OUTDIR = _arg("--outdir", OUTDIR)
# 顺带存一份对齐后的高清透明 .mov：要把几段接成一条连贯视频时得用它
#   （webp 动图 ffmpeg 解不动，gif 只有 300px）。默认不出，加 --mov 才出。
WANT_MOV = "--mov" in sys.argv
#   逐级量过——闪【是模型出片时就带的】，蓝幕原片亮度起伏 5.4%、相邻帧最大跳 3.0/255；
#   我们的抠蓝/去边/规格化/对齐一步都没往上加（4.4~4.5%）。所以重生成一次也不保证不闪，
#   口令里早就写了「恒定柔和的光线、没有光影闪烁」，它照样闪 → 在后期压掉最稳，且不花钱。
#   做法两层，都只动 RGB、不碰 alpha（碰了会啃边）：
#     ① 段内去抖：把每帧亮度对齐到【时间上平滑后】的那条曲线，只压掉高频抖动，
#        不压慢变化——转圈那段转到背面本来就该暗一点，那是真的，不能抹掉。
#     ② 段间对齐：整段乘一个常数，让它的首帧亮度和待机段首帧一致。
#        这和统一尺寸/位置是同一件事的另一面：四段亮度不一样，点按钮切过去也会"闪一下"。
WANT_DEFLICKER = "--deflicker" in sys.argv
#    几段是【几次独立生成】的，虽然同一张源图出发，但模型每次重新画一遍，毛的明暗、光的落点都会微微不同。
#    对齐修的是尺寸位置、去闪修的是平均颜色，**都没让接缝那一帧真的变成同一帧**。实测：
#      待机首帧 vs 握手首帧 平均差 3.5/255（1.1% 像素明显不同）；vs 转圈首帧 8.7/255（9.0%）；
#      转圈的末帧还比待机暗 4（三通道都暗）→ 「转完接回待机」那一下有可见台阶。
#    做法：把每一段的【头 K 帧和尾 K 帧】按权重渐变到基准段（待机）的首帧，
#    第 0 帧和最后一帧＝100% 用待机那一帧 → 接缝处是**货真价实的同一张图**，不是"很像"。
#    K 取小（默认 5 帧 ≈0.2 秒）：足够抹平差异，又不会把动作头尾吃掉。
ANCHOR_K = int(_arg("--anchor", "0") or 0)
# gif 硬上限（PET_ANIM_ASSET_PLAYBOOK 第 10 条）：超过微信会弹「GIF 太大、手机耗电严重」。
#   2026-09-27：72 号这只狗毛更细、卷耳更复杂，按老参数出来 820~850KB（官方咪咪是 486~523KB）。
#   所以把「压到达标为止」写进工具，别每次人肉调参数：lossy/限色逐档加大，还不行就降帧。
GIF_MAX_KB = int(_arg("--gif-max-kb", "512") or 512)
os.makedirs(OUTDIR, exist_ok=True)

def _subject_rgb(arr):
    """这一帧「狗身上」红绿蓝三个通道各自的平均值（只看不透明的像素，透明背景不算）。
       第一版只按整体亮度修、R/G/B 一起乘同一个数 —— 整体明暗是稳了，但三个通道各自在漂，
       看起来就是一会儿偏暖一会儿偏冷。实测（只看狗身上）：修完之后 R 还飘 2.3%、G 3.2%、
       → 改成三个通道各自对齐到各自的平滑曲线。"""
    m = arr[..., 3] > 200
    if m.sum() == 0: return None
    return [float(arr[..., c][m].mean()) for c in range(3)]

def _smooth(v, win=7):
    """时间上的滑动平均（窗口 ~0.3 秒 @24fps）。边缘用最近的值补，别让首尾被拉偏。"""
    n = len(v); half = win // 2; out = []
    for i in range(n):
        lo = max(0, i - half); hi = min(n, i + half + 1)
        out.append(sum(v[lo:hi]) / (hi - lo))
    return out

def deflicker(files, target_first=None, max_gain=0.12, flat=False):
    """就地去闪 + 去变色。三个通道各自处理。
    max_gain=0.12 ＝ 单帧单通道最多提/压 12%，防止某一帧被算歪时整帧发白或串色。
    返回这一段对齐后首帧的 [R,G,B] 均值，给后面几段当段间对齐的目标。

    flat=True ＝【整段恒定】：每一帧都拉到全段中位数，一点漂移都不留。**只给待机段用。**
      平滑窗口只有 0.3 秒，比它更慢的漂移会被当成"真实的光线变化"保留下来 ——
      对转圈那种真的在转的段落这是对的（转到背面本来就该暗），
      但**待机段本来就什么都不该变，任何漂移都是错的**。实测只用平滑时蓝通道整段仍起伏 4.2%。
    """
    vals, arrs = [], []
    for f in files:
        a = np.array(Image.open(f).convert("RGBA"), dtype=np.float32)
        arrs.append(a); vals.append(_subject_rgb(a))
    if any(v is None for v in vals): return None
    # 每个通道各自平滑：压掉高频抖动，保留慢变化（转圈转到背面本来就该暗一点，那是真的）。
    #   待机段走 flat：直接拿全段中位数当目标，连慢漂移也不留。
    if flat:
        sm = [[float(np.median([v[c] for v in vals]))] * len(vals) for c in range(3)]
    else:
        sm = [_smooth([v[c] for v in vals]) for c in range(3)]
    # 段间对齐：让首帧的 R/G/B 分别对上基准段首帧的 R/G/B（整段同一组常数，不影响段内真实变化）
    scale = [1.0] * 3
    if target_first:
        for c in range(3):
            scale[c] = min(max(target_first[c] / sm[c][0], 1 - max_gain), 1 + max_gain)
    for i, (f, a) in enumerate(zip(files, arrs)):
        changed = False
        for c in range(3):
            g = (sm[c][i] / vals[i][c]) * scale[c]
            g = min(max(g, 1 - max_gain), 1 + max_gain)
            if abs(g - 1.0) < 0.002: continue
            a[..., c] = np.clip(a[..., c] * g, 0, 255)     # ⚠️ 只动 RGB，alpha 一个字不碰（碰了会啃边）
            changed = True
        if changed:
            Image.fromarray(a.astype(np.uint8), "RGBA").save(f)
    return [sm[c][0] * scale[c] for c in range(3)]

def anchor_ends(files, ref_png, k):
    """把这一段的头 k 帧和尾 k 帧渐变到 ref_png（基准段首帧）。第 0 帧和最后一帧＝完全等于它。
    ⚠️ RGBA 一起混：端点两边姿势本来就几乎一样，混 alpha 不会啃边；只混 RGB 反而会让轮廓对不上。"""
    if k <= 0 or len(files) < 2 * k + 2: return
    ref = np.array(Image.open(ref_png).convert("RGBA"), dtype=np.float32)
    n = len(files)
    for i, f in enumerate(files):
        # 距离最近那一端有多远（0＝就是端点）
        d = min(i, n - 1 - i)
        if d >= k: continue
        w = d / float(k)                       # 0 → 完全用待机那帧；1 → 完全用自己
        a = np.array(Image.open(f).convert("RGBA"), dtype=np.float32)
        out = ref * (1.0 - w) + a * w
        Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA").save(f)

def measure(a0):
    al = a0[..., 3].astype(float)
    ys, _ = np.where(al > 40)
    h = ys.max() - ys.min()
    band = al[int(S * 0.86):, :]; bw = band.sum(0)
    cx = (bw * np.arange(S)).sum() / bw.sum()
    return h, cx, ys.max()

# 第一遍：提帧 + 量首帧；以待机(pet-cat)的猫高为统一目标
data = {}; REF = None
for name, mov in CLIPS:
    tmp = tempfile.mkdtemp(); ins = tmp + "/in"; os.makedirs(ins)
    src = mov if os.path.isabs(mov) else os.path.join(REPO, mov)
    subprocess.run([FF, "-y", "-i", src, ins + "/f_%04d.png"], check=True, capture_output=True)
    frames = sorted(glob.glob(ins + "/f_*.png"))
    a0 = np.array(Image.open(frames[0]).convert("RGBA"))
    h, cx, bot = measure(a0)
    data[name] = (tmp, frames, h, cx, bot)
    if name == REF_NAME: REF = h
if REF is None:
    raise SystemExit(f"基准段 --ref {REF_NAME} 不在 --clips 里，没法统一尺寸（做一组切片必须先有待机段）")
print(f"统一目标身高 = {REF:.0f}px ({REF/S*100:.0f}%)，基准段 = {REF_NAME}")

REF_LUM = None   # 基准段（待机）对齐后首帧狗身上的 [R,G,B] 均值；后面几段都对到它
# 第二遍：缩放到 REF + 平移对齐 + 干净 paste + 重编码
# ⚠️ 基准段必须先处理：后面几段要拿它的亮度当目标。别指望调用者把待机写在 --clips 第一个。
ORDER = sorted(CLIPS, key=lambda c: 0 if c[0] == REF_NAME else 1)
for name, mov in ORDER:
    tmp, frames, h, cx, bot = data[name]
    s = REF / h
    ox = TARGET_CX - cx * s; oy = TARGET_BY - bot * s
    print(f"{name}: 猫高{h:.0f} 缩放×{s:.3f} 脚({cx:.0f},{bot:.0f}) 平移({ox:+.0f},{oy:+.0f})")
    outs = tmp + "/out"; os.makedirs(outs)
    for i, f in enumerate(frames):
        im = Image.open(f).convert("RGBA")
        if abs(s - 1.0) > 0.002:
            im = im.resize((int(round(S * s)), int(round(S * s))), Image.LANCZOS)
        canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        canvas.paste(im, (int(round(ox)), int(round(oy))))   # ⚠️ 不传蒙版：保留 im 透明区的去边补色 → 缩放无黑边
        canvas.save(outs + f"/o_{i:04d}.png")
    if WANT_DEFLICKER:
        # 待机段（基准段）＝整段恒定；动作段＝保留慢变化
        got = deflicker(sorted(glob.glob(outs + "/o_*.png")), target_first=REF_LUM, flat=(name == REF_NAME))
        if REF_LUM is None and name == REF_NAME: REF_LUM = got   # 基准段自己定标，后面几段都对它
        print(("  去闪去色偏：这一段首帧 RGB 对齐到 %.1f/%.1f/%.1f" % tuple(REF_LUM)) if REF_LUM else "  去闪去色偏：只做了段内去抖")
    if ANCHOR_K > 0:
        if name == REF_NAME:
            REF_FRAME = outs + "/o_0000.png"
            import shutil as _sh; _sh.copyfile(REF_FRAME, os.path.join(OUTDIR, "_ref_frame.png"))
            print(f"  接缝锚定：这一段是基准，它的首帧被存下来给其余几段当锚点")
        else:
            rp = os.path.join(OUTDIR, "_ref_frame.png")
            if os.path.exists(rp):
                anchor_ends(sorted(glob.glob(outs + "/o_*.png")), rp, ANCHOR_K)
                print(f"  接缝锚定：头尾各 {ANCHOR_K} 帧渐变到待机首帧（端点＝同一张图）")
            else:
                print("  ⚠️ 找不到基准帧，跳过接缝锚定")
    pat = outs + "/o_%04d.png"
    webp = os.path.join(OUTDIR, name + ".webp"); gif = os.path.join(OUTDIR, name + ".gif")
    #   出到 600=画布原生分辨率、不上采样，首页/名片显著变清；两只狗本就 600，咪咪对齐它们。gif 仍 300(见下,控 <512KB)。
    subprocess.run([FF, "-y", "-framerate", "24", "-i", pat, "-vf", "fps=12,scale=600:-1:flags=lanczos,format=rgba",
        "-c:v", "libwebp_anim", "-loop", "0", "-lossless", "0", "-q:v", "55", "-compression_level", "6", "-an", webp], check=True, capture_output=True)
    # gif：安卓 / 开发者工具用（iOS 走 webp）。**必须 <512KB**，否则微信弹「GIF 太大、手机耗电严重」。
    #   🔴 降质的顺序有讲究（2026-09-27 实测排过）：**先降帧 → 再降尺寸 → 颜色最后才动。**
    #      砍颜色最伤画质：48 色出来整只狗一身颗粒，一眼看得出；而慢动作少几帧几乎看不出来。
    #      老版本第一刀就砍色（128→96→64→48），是反的。
    #   ⚠️ gif 天生只有 256 色 + 抖动，毛茸茸的主体一定会有颗粒感 —— 官方咪咪那几段也一样。
    #      这是格式限制，不是做坏了；iPhone 那边看到的是 webp，是干净的。
    GS = os.path.join(REPO, "node_modules/gifsicle/vendor/gifsicle")
    def _gif_once(fps, px, colors, lossy):
        subprocess.run([FF, "-y", "-framerate", "24", "-i", pat, "-vf",
            f"fps={fps},scale={px}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=sierra2_4a",
            "-loop", "0", gif], check=True, capture_output=True)
        if os.path.exists(GS):
            subprocess.run([GS, "-O3", f"--lossy={lossy}", "--colors", str(colors), gif, "-o", gif + ".tmp"], check=True, capture_output=True)
            os.replace(gif + ".tmp", gif)
        return os.path.getsize(gif) / 1024.0
    LADDER = [
        (8, 300, 128, 130),   # 理想档：官方咪咪那几段就停在这儿
        (6, 300, 128, 200),
        (6, 280, 128, 200),
        (5, 280, 128, 200),   # 72 号这只（10 秒、毛细）实测停在这一档 ≈417KB
        (5, 260, 128, 200),
        (5, 260, 96, 260),    # 到这儿才开始动颜色
        (5, 240, 64, 340),
    ]
    for fps, px, colors, lossy in LADDER:
        kb = _gif_once(fps, px, colors, lossy)
        if kb <= GIF_MAX_KB:
            print(f"  gif {int(kb)}KB（{fps}fps / {px}px / {colors}色 / lossy{lossy}）")
            break
    else:
        print(f"  ⚠️ gif 仍 {int(kb)}KB > {GIF_MAX_KB}KB —— 片子太长了，得缩短时长")
    if WANT_MOV:
        mov_out = os.path.join(OUTDIR, name + ".mov")
        subprocess.run([FF, "-y", "-framerate", "24", "-i", pat,
            "-c:v", "qtrle", "-pix_fmt", "argb", mov_out], check=True, capture_output=True)  # qtrle 透明只认 argb(旧 ffmpeg5.1 不自动转)
    shutil.rmtree(tmp)
    print(f"  → {os.path.relpath(webp, REPO) if webp.startswith(REPO) else webp} 已重对齐(同尺寸/同位置/干净边)")
print("DONE")
