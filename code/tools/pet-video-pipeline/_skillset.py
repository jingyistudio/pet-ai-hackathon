#!/usr/bin/env python3
# 一只宠物的「本领动作切片」对着它【自己现有的待机】对齐 —— gen-skill-set.mjs 的后半段。
#
#   「原来的那个呼吸形态的感觉更好看……你可以帮我重新基于原来那个呼吸态的首帧的样子出一下其他三个动作吗？
#    确保它们看起来是一个完整的数字宠物的样子，而不是 4 个视频切片……后面我想要其他宠物也可以这样的批量生成技能，
#    都不会出问题，目前左右无法完整展示是不是也可以帮我修复一下」
#   _align.py 是「一组切片里挑一段当待机、其余对齐它、连待机一起重新导出」；
#   这里反过来：**待机是用户已经在用的那一段，一个像素都不动**，只把新出的本领对齐到它的首帧。
#
#   ① 尺寸 / 位置：首帧身高缩到待机首帧的身高，脚的横向中心和脚底对到待机的同一处。
#   ② 画布左右放宽（默认 1.25 倍宽、高不变）：转圈侧过身比坐着宽，正方形画布装不下 → 09-29 截图左右被切。
#      页面上宠物的框是 92% 宽 × 47% 高、图按 aspectFit 放——框本身宽高比 ≥1.25，
#      所以宽一点的画布和正方形待机**显示出来的大小、脚的位置完全一样**，只是左右多了地方。
#   ③ 贴边检查：每一帧的身体（alpha）碰到画布边、或者在出片那一步就碰到视频边 → 报错退出，不许"切着也交"。
#   ④ 去闪去色偏：三通道各自平滑（段内）+ 首帧颜色对到待机首帧（段间）。
#   ⑤ 接缝锚定：头尾各 K 帧渐变到待机首帧，第 0 帧和最后一帧＝待机首帧本身（不是"很像"）。
#   ⑥ 倒放拼接（握手 / 击掌）：口令只做「抬起来停住」，这里正放 + 倒放（不重复端点帧），首尾天然回到坐姿。
#   ⑦ 出 webp（iOS，和待机同 12fps、q70）+ gif（安卓，<512KB 逐档压）+ 白底连播 mp4（给人看成组效果）。
#
# 子命令：
#   pad    --in 待机首帧.png --out 输入.png [--ratio 1.3333]     把首帧左右加透明边做成出片输入（给模型留转身的地方）
#   align  --ref 待机首帧.png --clips "shake=/a/_defr.mov:bm,spin=/b/_defr.mov:loop" --outdir DIR
#          [--canvas-ratio 1.25] [--anchor 5] [--gif-max-kb 512] [--preview-idle 待机.webp]
import os, sys, subprocess, glob, tempfile, shutil, json
import numpy as np
from PIL import Image, ImageSequence

def _arg(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv): return sys.argv[i + 1]
    return default

try:
    import imageio_ffmpeg
    FF = imageio_ffmpeg.get_ffmpeg_exe()
except Exception:
    FF = 'ffmpeg'
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
GS = os.path.join(REPO, 'node_modules/gifsicle/vendor/gifsicle')

def alpha_bbox(a, thr=40):
    ys, xs = np.where(a[..., 3] > thr)
    if len(ys) == 0: return None
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())

def measure(a):
    """身高、脚的横向中心、脚底。脚＝身体最下面 12% 那一条带里 alpha 加权的横向中心。"""
    x0, y0, x1, y1 = alpha_bbox(a)
    h = y1 - y0
    band = a[max(y0, y1 - int(0.12 * h)):y1 + 1, :, 3].astype(float)
    w = band.sum(0)
    cx = float((w * np.arange(a.shape[1])).sum() / max(w.sum(), 1))
    return h, cx, y1

def subject_rgb(a):
    m = a[..., 3] > 200
    if m.sum() == 0: return None
    return [float(a[..., c][m].mean()) for c in range(3)]

def smooth(v, win=7):
    n = len(v); half = win // 2; out = []
    for i in range(n):
        lo = max(0, i - half); hi = min(n, i + half + 1)
        out.append(sum(v[lo:hi]) / (hi - lo))
    return out

def eye_box(ref, padx=0):
    """待机首帧里两只眼睛所在的那一条带（身高 10%~26%、身宽中间 60%）。"""
    x0, y0, x1, y1 = alpha_bbox(ref.astype(np.uint8))
    h = y1 - y0; w = x1 - x0
    return (int(x0 + 0.2 * w) + padx, int(y0 + 0.10 * h), int(x0 + 0.8 * w) + padx, int(y0 + 0.26 * h))

def _lum(q):
    return 0.299 * q[..., 0] + 0.587 * q[..., 1] + 0.114 * q[..., 2]

def _crop(a, b):
    x0, y0, x1, y1 = max(0, int(b[0])), max(0, int(b[1])), max(0, int(b[2])), max(0, int(b[3]))   # 负数下标会从另一头绕回来
    return a[y0:y1, x0:x1].astype(np.float32)

# ── 找眼睛用的两个小工具：numpy 写，不用 OpenCV（2026-10-19）────────────────────────────────
# 🔴 加工厂镜像（Dockerfile.petvideo）没装 OpenCV。原来这里 import cv2，线上每一单都在「出片（已经花钱）→ 对齐」这一步崩掉，
#   每段都回 no_output，换种子重出一次照崩——「做成动作」上线以来一段都没做成过。本机（Mac 有 cv2）一直是好的，所以没人发现。
#   换成 numpy 等价写法，按 OpenCV 源码对齐（scripts/test-skillset-nocv2-1019.mjs 在装了 cv2 的机器上逐项比对）：
#     · 转灰度：cv2.cvtColor(RGB2GRAY) 的 15 位定点（R*9798 + G*19235 + B*3735，四舍五入；OpenCV 4.x 的取法，
#       老资料里的 14 位 4899/9617/1868 和它差 1 的像素约千分之二，对过本机 4.13 是这一套）
#     · 模板匹配：cv2.matchTemplate(TM_CCOEFF_NORMED) + cv2.minMaxLoc 取最大值和它的位置（x, y）；
#       平坦窗口 / 模板的处理照 templmatch.cpp（分母≈0 → 0；略超 1 → ±1；模板本身平坦 → 全 1）
#   以后流水线里的 .py 只能 import 镜像里装了的库（scripts/test-pipeline-py-deps-1019.mjs 管这件事）。
def gray_u8(a):
    q = np.ascontiguousarray(a[..., :3]).astype(np.uint8).astype(np.uint32)
    return ((q[..., 0] * 9798 + q[..., 1] * 19235 + q[..., 2] * 3735 + 16384) >> 15).astype(np.uint8)

def match_max(win, t):
    """win 里哪儿最像模板 t：返回 (最大相关系数, (x, y))，和 cv2.matchTemplate(TM_CCOEFF_NORMED) + minMaxLoc 一致。"""
    from numpy.lib.stride_tricks import sliding_window_view
    T = t.astype(np.float64)
    Tz = T - T.mean()
    tn = float(np.sqrt((Tz * Tz).sum()))
    if tn < np.finfo(np.float64).eps:
        return 1.0, (0, 0)
    V = sliding_window_view(win.astype(np.float64), T.shape)
    n = T.size
    num = np.einsum('ijkl,kl->ij', V, Tz)
    wm = V.mean(axis=(2, 3))
    wvar = (V * V).sum(axis=(2, 3)) - n * wm * wm
    den = np.sqrt(np.maximum(wvar, 0.0)) * tn
    r = np.zeros_like(num)
    ok = np.abs(num) < den
    r[ok] = num[ok] / den[ok]
    near = ~ok & (np.abs(num) < den * 1.125)
    r[near] = np.sign(num[near])
    i = int(np.argmax(r))
    y, x = divmod(i, r.shape[1])
    return float(r.flat[i]), (int(x), int(y))

def fur_lum(a, boxes):
    """眼睛周围那圈毛的亮度（每个眼框往外扩一半，取中位数）。"""
    vals = []
    for b in boxes:
        w, h = b[2] - b[0], b[3] - b[1]
        q = _crop(a, (b[0] - w // 2, b[1] - h // 2, b[2] + w // 2, b[3] + h // 2))
        m = q[..., 3] > 200
        if m.sum(): vals.append(_lum(q)[m])
    return float(np.median(np.concatenate(vals))) if vals else 128.0

def eye_val(a, boxes, fur):
    """眼框里和周围毛色差得多的像素有多少（浅色毛＝深色眼珠；深色毛＝亮的眼珠和高光）。闭眼 / 半闭眼时会掉一截。
    🔴 09-29 做豆丁丁（黑白雪纳瑞）时改：原来只数深色像素，对深色毛的狗失灵——闭上眼也是一片黑。"""
    n = 0
    for b in boxes:
        q = _crop(a, b)
        n += int(((np.abs(_lum(q) - fur) > 60) & (q[..., 3] > 200)).sum())
    return n

def cmd_pad():
    # --top（2026-10-19 · 转圈单独一张输入）：顶上再加 h×top 的透明空（宠物贴着底边不动），给站起来 / 侧身留地方。
    #   默认 0＝和以前一模一样（握手 / 击掌 / 趴下不受影响）。对齐那一步按「首帧身高缩到待机身高、脚对到同一处」算，
    #   输入里宠物变小只影响模型那一步有没有地方转，成品大小和站位不变（scripts/test-skill-spin-input-1019.mjs 证）。
    src, dst = _arg('--in'), _arg('--out')
    ratio = float(_arg('--ratio', '1.3333'))
    top = max(0.0, float(_arg('--top', '0')))
    im = Image.open(src).convert('RGBA')
    w, h = im.size
    H = h + int(round(h * top))
    W = int(round(H * ratio))
    if W <= w: W = w
    canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    canvas.paste(im, ((W - w) // 2, H - h))
    canvas.save(dst)
    print(json.dumps({'in': [w, h], 'out': [W, H], 'top': H - h}))

def cmd_align():
    ref_path = _arg('--ref'); outdir = _arg('--outdir'); os.makedirs(outdir, exist_ok=True)
    ratio = float(_arg('--canvas-ratio', '1.25'))
    K = int(_arg('--anchor', '5'))
    #   现在按约 2MB 以内：450 宽、8 帧、有序点阵 + 轻度有损（实测 72号 三段 1.6～1.8MB）。PET_ANIM_ASSET_PLAYBOOK 第 10 条同步改了。
    gif_max = int(_arg('--gif-max-kb', '2048'))
    ref = np.array(Image.open(ref_path).convert('RGBA'), dtype=np.float32)
    RH, RW = ref.shape[0], ref.shape[1]
    H = RH; W = max(RW, int(round(RH * ratio)))
    if W % 2: W += 1
    PADX = (W - RW) // 2
    ref_h, ref_cx, ref_bot = measure(ref)
    tgt_cx, tgt_bot = ref_cx + PADX, ref_bot
    ref_pad = np.zeros((H, W, 4), dtype=np.float32); ref_pad[:, PADX:PADX + RW] = ref
    ref_rgb = subject_rgb(ref)
    #   口令里写死「不许眨眼」模型照样会眨，所以要靠量：眼睛那条带里的深色像素不到待机首帧的七成＝闭眼 / 半闭眼。
    #   正面的段落（握手 / 击掌）逐帧查；转圈只查开头和结尾坐着的 1.25 秒（中间转过身看不到眼睛，不算）。
    #   眼睛在哪：--eye-box "x0,y0,x1,y1;x0,y0,x1,y1"（待机首帧坐标，两只眼各一个框，最准）；不给就用身高 10%~26% 那一条带
    #   （72 号这种眼睛在上面的够用；豆丁丁眼睛在 27% 左右，得手给）。
    _eb = _arg('--eye-box')
    EYE_BOXES = [tuple(int(v) for v in b.split(',')) for b in _eb.split(';') if b.strip()] if _eb else [eye_box(ref)]
    FUR = fur_lum(ref.astype(np.uint8), EYE_BOXES)
    _rb = alpha_bbox(ref.astype(np.uint8)); REF_TOP, REF_CX = _rb[1], (_rb[0] + _rb[2]) / 2.0
    print(f'  眼睛框 {EYE_BOXES}（{"手给" if _eb else "自动的一条带"}），周围毛色亮度 {FUR:.0f}')
    _g = gray_u8   # 原来是 cv2.cvtColor(RGB2GRAY)，镜像里没有 cv2 → 见上面 gray_u8
    TPL = [_g(ref_pad)[b[1]:b[3], b[0] + PADX:b[2] + PADX] for b in EYE_BOXES]

    def track_eyes(frames, bbs, loop, wr_w):
        """每帧先找眼睛在哪，再看睁没睁。
        🔴 09-29 豆丁丁：握手时头往下沉、趴下时头挪位置，固定的框会框歪，把「白眉毛挪了」当成闭眼。
           → 用待机首帧里的眼睛当样板，每帧在上一帧位置附近找最像的地方（只在找得准时挪框，闭眼那几帧别被带跑）；
             转过身（身宽和待机差得多）不查，转回来时按身体位置重新估一个起点。"""
        S = 40; pos = [(b[0] + PADX, b[1]) for b in EYE_BOXES]; prev = True; vals = []; bxs = []
        for c, bb in zip(frames, bbs):
            if not bb or (loop and abs((bb[2] - bb[0]) - wr_w) >= 0.12 * wr_w):
                vals.append(None); bxs.append(None); prev = False; continue
            if not prev:
                dx = (bb[0] + bb[2]) / 2.0 - (REF_CX + PADX); dy = bb[1] - REF_TOP
                pos = [(b[0] + PADX + dx, b[1] + dy) for b in EYE_BOXES]
            g = _g(c); bl = []
            for k, t in enumerate(TPL):
                h, w = t.shape; x, y = int(pos[k][0]), int(pos[k][1])
                x0, y0 = max(0, x - S), max(0, y - S)
                win = g[y0:y + h + S, x0:x + w + S]
                if win.shape[0] >= h and win.shape[1] >= w:
                    mv, ml = match_max(win, t)   # 原来是 cv2.matchTemplate(TM_CCOEFF_NORMED) + minMaxLoc
                    if mv > 0.45: pos[k] = (x0 + ml[0], y0 + ml[1])
                bl.append((int(pos[k][0]), int(pos[k][1]), int(pos[k][0]) + w, int(pos[k][1]) + h))
            vals.append(eye_val(c, bl, FUR)); bxs.append(bl); prev = True
        return vals, bxs

    def blink_runs(vals, check, base):
        """眨眼＝又短又深：连着低于中位数 85% 的一小段，不超过 12 帧（半秒），而且最低掉到 65% 以下。
        慢慢变的一长段不算（09-29 豆丁丁握手：头往下沉、白眉毛挪位置，偏低将近一秒半，放大看一直睁着眼）。
        72 号握手那次真眨眼：0.91/0.68/0.62/0.66/0.81；豆丁丁转圈那次：0.84/0.55/0.27/0.26/0.24/0.73。"""
        if not base: return []
        low = [i for i in check if vals[i] is not None and vals[i] < 0.85 * base]
        runs = []
        for i in low:
            if runs and i == runs[-1][-1] + 1: runs[-1].append(i)
            else: runs.append([i])
        out = []
        for r in runs:
            if len(r) <= 12 and min(vals[i] for i in r) < 0.65 * base: out.extend(r)
            elif len(r) > 12: print(f'  （{r[0]/24:.2f}s 起眼睛附近有 {len(r)} 帧持续变化——姿势或光线，不算眨眼）')
        return out
    print(f'待机首帧 {RW}x{RH}，身高 {ref_h}px，脚 ({ref_cx:.0f},{ref_bot})；出片画布 {W}x{H}（左右各加 {PADX}px）')
    report = {'canvas': [W, H], 'ref': {'size': [RW, RH], 'height': ref_h}, 'clips': {}}
    NO_FIX = '--no-fix-blinks' in sys.argv
    NO_RECENTER = '--no-recenter' in sys.argv
    bad = False
    for item in [c for c in (_arg('--clips') or '').split(',') if c.strip()]:
        name, _, rest = item.partition('=')
        path, _, spec = rest.partition(':')
        mode, _, eyemode = spec.partition(':')
        name = name.strip(); mode = (mode or 'loop').strip()
        # 眼睛框跟不跟着头走：坐着不动的（握手 / 击掌）固定；头会挪的（转圈 / 趴下）跟着身体最高点和中心走
        eyemode = (eyemode or ('track' if mode == 'loop' else 'fixed')).strip()
        tmp = tempfile.mkdtemp(); ins = tmp + '/in'; os.makedirs(ins)
        subprocess.run([FF, '-y', '-i', path.strip(), '-pix_fmt', 'rgba', ins + '/f_%04d.png'], check=True, capture_output=True)
        files = sorted(glob.glob(ins + '/f_*.png'))
        a0 = np.array(Image.open(files[0]).convert('RGBA'))
        sh, sw = a0.shape[0], a0.shape[1]
        h, cx, bot = measure(a0)
        s = ref_h / h
        ox, oy = tgt_cx - cx * s, tgt_bot - bot * s
        nw, nh = int(round(sw * s)), int(round(sh * s))
        print(f'{name}（{mode}）：{len(files)} 帧 {sw}x{sh}，首帧身高 {h} → ×{s:.3f}，平移 ({ox:+.0f},{oy:+.0f})')
        # 先放到左右各多 M 像素的宽画布上：「拉回中间」要用到偏出去的那一截，直接放进最终画布就已经被切掉了
        M = 240; WW = W + 2 * M
        frames = []; src_edge = 0
        # 哪一边、几帧（2026-10-19）：图图转圈两次都是 edge、722 一次就过，原来只数「碰了几帧」，分不清是转身横过来太长（左 / 右）
        #   还是站起来顶到上边（上）——改法完全不同。顺手留下第一帧碰边的原样，没过时传一张缩略图进桶给人看。
        src_side = {'left': 0, 'right': 0, 'top': 0}; edge_shot = None
        for f in files:
            im = Image.open(f).convert('RGBA')
            a = np.array(im)
            # ③a 出片那一步就贴着视频边了（模型自己把身体画出了画面）
            e = a[..., 3]
            hit = {'left': (e[:, :3] > 60).sum() > 8, 'right': (e[:, -3:] > 60).sum() > 8, 'top': (e[:3, :] > 60).sum() > 8}
            if hit['left'] or hit['right'] or hit['top']:
                src_edge += 1
                for side in hit:   # ⚠️ 别用 s：外面的 s 是缩放倍数（下面报告里 'scale' 要用），10-19 用 s 当循环变量直接把它盖成了字符串
                    if hit[side]: src_side[side] += 1
                if edge_shot is None: edge_shot = im.copy()
            im = im.resize((nw, nh), Image.LANCZOS)
            canvas = Image.new('RGBA', (WW, H), (0, 0, 0, 0))
            canvas.paste(im, (int(round(ox)) + M, int(round(oy))))   # 不传蒙版：保留去边补色，缩放不渗黑边
            frames.append(np.array(canvas))   # uint8：十秒 24fps 的片子全按 float 存要近 2GB，只在逐帧运算时转
        # ⑧ 转圈「拉回中间」（2026-09-29 第二、三轮：2.0 完整版 / mini 换种子，都让 TA 边转边往旁边走，侧身时碰到画布边）：
        #   口令写了「原地打转」也拦不住。跟踪每帧身体的重心（alpha 加权的横向中心），平滑后把走偏的量平移回去；
        #   头尾各 12 帧渐入渐出不挪（TA 那时坐着，正是和待机接缝的地方）。只给有方向的段落（loop）用。
        shifts = [0] * len(frames)
        if mode == 'loop' and not NO_RECENTER:
            cxs = []
            for c in frames:
                al = c[..., 3].astype(np.float32); tot = al.sum()
                cxs.append(float((al.sum(0) * np.arange(WW)).sum() / tot) if tot else WW / 2)
            d = smooth([cxs[0] - x for x in cxs], 13)
            n = len(d); R = 12
            want = [d[i] * min(1.0, min(i, n - 1 - i) / float(R)) for i in range(n)]
            # 再加一条「整只装得下」：只按重心拉，尾巴一甩长，外轮廓还是会顶到边（09-29 第二轮那版）。
            #   每帧算出「挪多少才能整只都在画布里」的区间，把想挪的量夹进去，平滑一遍再夹一次（夹完的量才是硬约束）。
            lohi = []
            for c in frames:
                bb = alpha_bbox(c)
                lohi.append((M + 4 - bb[0], M + W - 5 - bb[2]) if bb else (-1e9, 1e9))
            clamp = lambda v, lh: v if lh[0] > lh[1] else min(max(v, lh[0]), lh[1])   # 区间为空＝比画布还宽，夹不了
            fit = smooth([clamp(want[i], lohi[i]) for i in range(n)], 7)
            shifts = [int(round(clamp(fit[i], lohi[i]))) for i in range(n)]
            if any(shifts): print(f'  拉回中间：最多挪了 {max(abs(x) for x in shifts)}px（TA 边转边走偏的量 + 保证整只装得下）')
        wr = alpha_bbox(ref.astype(np.uint8)); wr_w, wr_h = wr[2] - wr[0], wr[3] - wr[1]
        cut = 0; minx, miny, maxx = W, H, 0; bbs = []
        cut_side = {'left': 0, 'right': 0, 'top': 0}; cut_shot = None
        for i in range(len(frames)):
            c = frames[i]; sft = shifts[i]
            if sft:
                c2 = np.zeros_like(c)
                if sft > 0: c2[:, sft:] = c[:, :-sft]
                else: c2[:, :sft] = c[:, -sft:]
                c = c2
            c = np.ascontiguousarray(c[:, M:M + W])
            bb = alpha_bbox(c)
            if bb:
                minx, miny, maxx = min(minx, bb[0]), min(miny, bb[1]), max(maxx, bb[2])
                if bb[0] <= 2 or bb[2] >= W - 3 or bb[1] <= 1:
                    cut += 1
                    if bb[0] <= 2: cut_side['left'] += 1
                    if bb[2] >= W - 3: cut_side['right'] += 1
                    if bb[1] <= 1: cut_side['top'] += 1
                    if cut_shot is None: cut_shot = c.copy()
            bbs.append(bb)
            frames[i] = c
        eyes, boxes = track_eyes(frames, bbs, mode == 'loop', wr_w)
        # ④ 去闪去色偏（每个通道各自平滑 + 首帧对到待机首帧）
        vals = [subject_rgb(c) for c in frames]
        if all(v is not None for v in vals) and ref_rgb:
            sm = [smooth([v[k] for v in vals]) for k in range(3)]
            scale = [min(max(ref_rgb[k] / sm[k][0], 0.88), 1.12) for k in range(3)]
            for i in range(len(frames)):
                c = frames[i].astype(np.float32)
                for k in range(3):
                    g = min(max((sm[k][i] / vals[i][k]) * scale[k], 0.88), 1.12)
                    if abs(g - 1) > 0.002: c[..., k] = np.clip(c[..., k] * g, 0, 255)   # 只动 RGB，alpha 不碰
                frames[i] = c.astype(np.uint8)
        # 接缝差（锚定前）：这一段首 / 尾帧和待机首帧差多少——太大说明模型没回到原姿势，锚定会变成"变形"，该重出
        def seam(c):
            c = c.astype(np.float32)
            m = (np.maximum(c[..., 3], ref_pad[..., 3]) > 40)
            return float(np.abs(c[..., :4][m] - ref_pad[..., :4][m]).mean()) if m.sum() else 0.0
        seam_first, seam_last = seam(frames[0]), seam(frames[-1])
        edge_n = int(1.25 * 24)
        check = [i for i in range(len(eyes)) if eyes[i] is not None and (mode == 'bm' or i < edge_n or i >= len(eyes) - edge_n)]
        # 基准＝这一段自己被查的那些帧的中位数（眨眼很短，中位数就是睁着眼的样子；模型画的眼睛和原图反差本来就可能不一样）。
        #   72 号握手实测：睁眼 0.92~1.0、眨眼那几帧 0.61~0.79 → 门槛 0.85。
        EYE_BASE = float(np.median([eyes[i] for i in check])) if check else 0
        blinks = blink_runs(eyes, check, EYE_BASE)
        # 眨眼修补：一段眨眼前后两帧（都睁着眼）姿势几乎没动，就用这两帧渐变补掉中间那几帧——
        #   模型最爱在开头 0.3 秒、TA 还坐着没动的时候眨一下（09-29 第一轮三段全是），这种补了看不出来。
        #   前后姿势差得多（身体在动）就不补——补了会有重影——老实报「要重出」。
        fixed = 0
        if blinks and not NO_FIX:
            segs = []
            for i in blinks:
                if segs and i == segs[-1][1] + 1: segs[-1][1] = i
                else: segs.append([i, i])
            for a, b in segs:
                pa, pb = a - 1, b + 1
                if pb >= len(frames) or b - a > 16: continue
                B = frames[pb].astype(np.float32)
                def _mot(X):
                    m = np.maximum(X[..., 3], B[..., 3]) > 40
                    return float(np.abs(X[..., 3][m] - B[..., 3][m]).mean()) if m.sum() else 99
                # 左边那一帧：眨眼前一帧，或者（贴着开头时）待机首帧——挑和眨眼后那一帧更像的（09-29 第四轮：第 2~5 帧）
                cands = []
                if pa >= 0: cands.append((_mot(frames[pa].astype(np.float32)), pa, frames[pa].astype(np.float32)))
                if pa <= K: cands.append((_mot(ref_pad), -1, ref_pad))
                motion, pa, A = min(cands, key=lambda c: c[0])
                # 短眨眼（≤6 帧、0.25 秒内）放宽到 18：这个差里有一截是模型画的毛边和原图不一样，不是真在动；长的仍按 12
                if motion > (18 if b - a <= 5 else 12):
                    # 身体在动、整帧渐变会有重影 → 只「换眼睛」（09-29 豆丁丁转圈：TA 起身那一刻眨的）：
                    #   把眨眼前（或后）那一帧睁着的两只眼睛贴进来，位置按前后两帧找到的眼睛位置插值、边缘羽化，只动 RGB。
                    src = a - 1 if a - 1 >= 0 and boxes[a - 1] else (b + 1 if b + 1 < len(frames) and boxes[b + 1] else None)
                    if src is not None and boxes[a - 1 if a - 1 >= 0 and boxes[a - 1] else src] and (b + 1 < len(frames) and boxes[b + 1] or boxes[src]):
                        L = boxes[a - 1] if a - 1 >= 0 and boxes[a - 1] else boxes[src]
                        Rb = boxes[b + 1] if b + 1 < len(frames) and boxes[b + 1] else boxes[src]
                        S0 = frames[src].astype(np.float32)
                        for i in range(a, b + 1):
                            w = (i - (a - 1)) / float((b + 1) - (a - 1))
                            T = frames[i].astype(np.float32)
                            for k in range(len(L)):
                                sb = boxes[src][k]; hh, ww = sb[3] - sb[1], sb[2] - sb[0]
                                m = int(0.35 * max(hh, ww))   # 连眼皮一起换
                                tx = int(round(L[k][0] * (1 - w) + Rb[k][0] * w)); ty = int(round(L[k][1] * (1 - w) + Rb[k][1] * w))
                                y0, x0 = sb[1] - m, sb[0] - m; Y0, X0 = ty - m, tx - m
                                ph, pw = hh + 2 * m, ww + 2 * m
                                if min(y0, x0, Y0, X0) < 0 or y0 + ph > H or Y0 + ph > H or x0 + pw > W or X0 + pw > W: continue
                                yy, xx = np.mgrid[0:ph, 0:pw]
                                e = ((xx - pw / 2.0) / (pw / 2.0)) ** 2 + ((yy - ph / 2.0) / (ph / 2.0)) ** 2
                                mask = np.clip((1.0 - e) / 0.35, 0, 1)[..., None]      # 椭圆、边缘三成五羽化
                                T[Y0:Y0 + ph, X0:X0 + pw, :3] = T[Y0:Y0 + ph, X0:X0 + pw, :3] * (1 - mask) + S0[y0:y0 + ph, x0:x0 + pw, :3] * mask
                            frames[i] = np.clip(T, 0, 255).astype(np.uint8)
                        fixed += b - a + 1
                        print(f'  （{a/24:.2f}s 那次眨眼：身体在动，只把 {b - a + 1} 帧的眼睛换成第 {src} 帧睁着的）')
                    else:
                        print(f'  （{a/24:.2f}s 那次眨眼没补：前后姿势差 {motion:.1f}，也找不到睁眼的那一帧来换眼睛）')
                    continue
                a0 = 0 if pa == -1 else a      # 用待机首帧补时，从第 0 帧起整段平滑过渡过去
                for i in range(a0, b + 1):
                    w = (i - pa) / float(pb - pa)
                    frames[i] = np.clip(A * (1 - w) + B * w, 0, 255).astype(np.uint8)
                fixed += b - a0 + 1
            eyes2 = list(eyes)
            for i in check: eyes2[i] = eye_val(frames[i], boxes[i], FUR)
            blinks = blink_runs(eyes2, check, EYE_BASE)
            if fixed: print(f'  眨眼修补：一共补了 {fixed} 帧')
        # ⑥ 倒放拼接：正放 + 倒放（去掉两个端点，免得同一帧停两下）
        if mode == 'bm': frames = frames + frames[-2:0:-1]
        # ⑤ 接缝锚定：头尾 K 帧渐变到待机首帧，端点＝待机首帧本身
        n = len(frames)
        if K > 0 and n > 2 * K + 2:
            for i in range(n):
                d = min(i, n - 1 - i)
                if d >= K: continue
                w = d / float(K)
                frames[i] = np.clip(ref_pad * (1 - w) + frames[i].astype(np.float32) * w, 0, 255).astype(np.uint8)
        outs = tmp + '/out'; os.makedirs(outs)
        for i, c in enumerate(frames):
            Image.fromarray(c, 'RGBA').save(outs + f'/o_{i:04d}.png')
        pat = outs + '/o_%04d.png'
        webp = os.path.join(outdir, name + '.webp'); gif = os.path.join(outdir, name + '.gif'); mov = os.path.join(outdir, name + '.mov')
        # ⑦ webp：和用户那段待机同规格（gen-fullchain ⑧：fps12 / q70 / 原生尺寸不上采样）
        subprocess.run([FF, '-y', '-framerate', '24', '-i', pat, '-vf', 'fps=12,format=rgba', '-c:v', 'libwebp_anim', '-loop', '0',
                        '-lossless', '0', '-q:v', '70', '-compression_level', '6', '-an', webp], check=True, capture_output=True)
        subprocess.run([FF, '-y', '-framerate', '24', '-i', pat, '-c:v', 'qtrle', '-pix_fmt', 'argb', mov], check=True, capture_output=True)
        # gif：先降帧 → 再降尺寸 → 最后才动颜色（_align.py 2026-09-27 实测的顺序）；px 指宽
        def gif_once(fps, px, colors, lossy):
            subprocess.run([FF, '-y', '-framerate', '24', '-i', pat, '-vf',
                f'fps={fps},scale={px}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=4',
                '-loop', '0', gif], check=True, capture_output=True)
            if os.path.exists(GS):
                subprocess.run([GS, '-O3', f'--lossy={lossy}', '--colors', str(colors), gif, '-o', gif + '.tmp'], check=True, capture_output=True)
                os.replace(gif + '.tmp', gif)
            return os.path.getsize(gif) / 1024.0
        gif_note = ''
        # 有序点阵（bayer）比误差扩散（sierra）干净得多：后者加上重度有损就是安卓上那层颗粒（09-30 对比图）
        for fps, px, colors, lossy in [(8, 450, 256, 30), (8, 420, 256, 30), (8, 400, 256, 40), (6, 400, 256, 60), (6, 360, 256, 80)]:
            kb = gif_once(fps, px, colors, lossy)
            gif_note = f'{int(kb)}KB（{fps}fps/{px}px/{colors}色）'
            if kb <= gif_max: break
        else:
            gif_note += ' ⚠️ 超过上限'
        dur = n / 24.0
        ok = cut == 0 and src_edge == 0 and not blinks
        bad = bad or not ok
        print(f'  帧数 {n}（{dur:.2f}s）· 身体范围 x {minx}–{maxx} / {W}，最高 y {miny}' +
              f' · 贴画布边 {cut} 帧 · 出片时贴视频边 {src_edge} 帧 · 接缝差（锚定前）首 {seam_first:.1f} 尾 {seam_last:.1f} /255 · webp {os.path.getsize(webp)//1024}KB · gif {gif_note}')
        if cut or src_edge: print('  🔴 有帧被切到——这一段不能用，重出（口令里再强调留空，或把 --pad-ratio 调大）')
        if blinks: print(f'  🔴 眨眼 / 半闭眼：{len(blinks)} 帧，在 ' + '、'.join(f'{i/24:.2f}s' for i in blinks[:6]) + (' …' if len(blinks) > 6 else '') + ' ——换种子（--seed）或换模型重出这一段')
        if mode == 'loop' and seam_last > 14: print('  🟠 尾帧和待机首帧差得多：模型没回到原来的坐姿，锚定会看得出在"变形"，建议重出')
        if cut or src_edge: print(f'    出片时贴视频边：左 {src_side["left"]} / 右 {src_side["right"]} / 上 {src_side["top"]} 帧；贴画布边：左 {cut_side["left"]} / 右 {cut_side["right"]} / 上 {cut_side["top"]} 帧')
        report['clips'][name] = {'mode': mode, 'frames': n, 'seconds': round(dur, 2), 'bodyX': [minx, maxx], 'topY': miny,
                                 'cutFrames': cut, 'srcEdgeFrames': src_edge, 'blinkFrames': len(blinks), 'blinkFixed': fixed, 'seamFirst': round(seam_first, 1), 'seamLast': round(seam_last, 1),
                                 'webpKB': os.path.getsize(webp) // 1024, 'gif': gif_note, 'scale': round(s, 3),
                                 'srcEdge': src_side, 'cutSide': cut_side}
        # 碰边的那一帧留一张缩略图（白底、最长边 320、JPEG）：只有那一帧，不带别的；没碰边不留
        shot = edge_shot if edge_shot is not None else (Image.fromarray(cut_shot, 'RGBA') if cut_shot is not None else None)
        if shot is not None:
            bgw = Image.new('RGB', shot.size, (255, 255, 255)); bgw.paste(shot, mask=shot.split()[3]); bgw.thumbnail((320, 320))
            bgw.save(os.path.join(outdir, name + '-edge.jpg'), 'JPEG', quality=80)
            report['clips'][name]['edgeShot'] = name + '-edge.jpg'
        else:
            try: os.remove(os.path.join(outdir, name + '-edge.jpg'))   # 上一次（重出之前）留下的那张作废
            except OSError: pass
        # 预览用：白底 12fps 帧留一份
        pv = os.path.join(outdir, '_pv_' + name); shutil.rmtree(pv, ignore_errors=True); os.makedirs(pv)
        for i in range(0, n, 2):
            c = np.array(Image.open(outs + f'/o_{i:04d}.png')).astype(np.float32)
            al = c[..., 3:4] / 255.0
            Image.fromarray((c[..., :3] * al + 255 * (1 - al)).astype(np.uint8)).save(pv + f'/p_{i//2:04d}.png')
        shutil.rmtree(tmp)
    # 白底连播：待机 → 本领 1 → 待机 → 本领 2 → …（待机就是用户那段原片，只左右补透明边）
    idle_src = _arg('--preview-idle')
    if idle_src:
        pvi = os.path.join(outdir, '_pv_idle'); shutil.rmtree(pvi, ignore_errors=True); os.makedirs(pvi)
        im = Image.open(idle_src); k = 0
        for fr in ImageSequence.Iterator(im):
            c = np.zeros((H, W, 4), dtype=np.float32); c[:, PADX:PADX + RW] = np.array(fr.convert('RGBA')).astype(np.float32)
            al = c[..., 3:4] / 255.0
            Image.fromarray((c[..., :3] * al + 255 * (1 - al)).astype(np.uint8)).save(pvi + f'/p_{k:04d}.png'); k += 1
        seq = []
        # 已经在这个目录里的几段都放进来（只重出某一段时，其余几段沿用上次的），按握手 / 击掌 / 转圈的顺序
        have = [os.path.basename(d)[4:] for d in glob.glob(os.path.join(outdir, '_pv_*')) if os.path.isdir(d) and not d.endswith('_pv_idle')]   # _pv_list.txt 也叫 _pv_*，别当成一段
        order = ['shake', 'highfive', 'spin']
        names = [n for n in order if n in have] + sorted(n for n in have if n not in order)
        def add(d):
            seq.extend(sorted(glob.glob(os.path.join(outdir, d, 'p_*.png'))))
        add('_pv_idle')
        for nm in names: add('_pv_' + nm); add('_pv_idle')
        lst = os.path.join(outdir, '_pv_list.txt')
        with open(lst, 'w') as fh:
            for p in seq: fh.write(f"file '{p}'\nduration {1/12:.6f}\n")
        mp4 = os.path.join(outdir, '连播预览.mp4')
        subprocess.run([FF, '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-vf', 'fps=12,format=yuv420p', '-c:v', 'libx264', '-crf', '18', mp4], check=True, capture_output=True)
        print(f'连播预览：{mp4}（{len(seq)/12:.1f}s）')
    with open(os.path.join(outdir, 'report.json'), 'w') as fh: json.dump(report, fh, ensure_ascii=False, indent=1)
    print('DONE' if not bad else 'DONE_WITH_PROBLEMS')
    sys.exit(0 if not bad else 3)

if __name__ == '__main__':
    sub = sys.argv[1] if len(sys.argv) > 1 else ''
    if sub == 'pad': cmd_pad()
    elif sub == 'align': cmd_align()
    else: print(__doc__ or '用法见文件头'); sys.exit(1)
