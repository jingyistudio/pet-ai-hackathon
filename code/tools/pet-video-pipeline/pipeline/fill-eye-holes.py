#!/usr/bin/env python3
"""抠完蓝幕以后，把「被身子围住、颜色又不是幕布色」的透明小洞补回来（2026-11-07 · 示例猫蓝眼睛被蓝幕抠空）。

为什么：蓝幕抠背景时，宠物身上偏蓝的地方（蓝眼珠那一圈）会跟着被抠透明，前端透出底色＝白眼珠加小黑点。
  换绿幕不行：Seedance 会把绿底当草地、画成户外风景（11-07 v135 测试猫）。所以还是蓝幕，抠完再补。
怎么判断哪些洞该补（团队评审 11-07 提的坑：腿缝、尾巴和身子之间的空隙也是「被围住的洞」，那里本来就该透明）：
  1. 只看不连着画面边缘的透明块（真背景都连着边）。
  2. 面积上限：最多占身子的 1.5%（眼珠一圈远小于这个；大块围出来的空隙不碰）。
  3. 看抠图之前原视频里这块是什么颜色：
     - 眼珠：比幕布亮得多（蓝眼睛是浅蓝 / 中蓝，还有高光渐变），或者色相明显不是幕布那个蓝；
     - 腿缝 / 胳膊和身子之间：就是一片幕布蓝，有影子的地方只会更暗。
     洞里一半以上的像素「比幕布亮 25 以上，或者色相角跟幕布差 25° 以上（且不是灰白）」才补。
     ⚠️ 不能用「U/V 距离大」当条件：幕布变暗（影子）时 U/V 会往中间缩、距离也会变大，本地验过会把带影子的腿缝补成一块蓝；
     变暗不改色相角，所以比色相角。
  补的时候：透明度设回不透明、颜色用抠图之前的原色（抠图那步的 despill 会把蓝色压掉，直接放回会发灰）；
  往外扩 2 像素把羽化的半透明边一起补上（不碰连着边的真背景）。
第二遍「看前后帧」（2026-11-09 · 示例猫呼吸出 3 次都漏：26 / 6 / 15 帧）：
  眨眼、眯眼前后那几帧，蓝眼珠被画得更深，颜色贴近幕布蓝，上面的颜色判断认成幕布不补——睁着眼的帧也有（第 3 次第 26、28、91 帧）。
  所以第一遍补完以后再看一遍还剩的洞：同一块地方在前后 1.5 秒里大多数帧都是身子（不透明）→ 这一帧也是身子，补回来（颜色照样用原色）。
  腿缝 / 胳膊和身子之间：前后帧里也一直是透明的 → 不补。尾巴偶尔扫过腿缝：只有少数帧是身子 → 过不了「大多数」→ 不补。
  另加两道：洞的中心在身子外框上面 55% 以内（眼睛只会在上半身）；面积上限同第一遍。
  ⚠️ 每一帧都漏的（比幕布还暗的深蓝眼睛）前后帧也帮不上——还是补不回来，少见，先记着。
用法：python3 fill-eye-holes.py <抠好的.mov（qtrle argb）> <抠之前的原视频.mp4> <输出.mov> [面积上限=0.015] [fps=24]
末行 JSON：{frames, holesFilled, pxFilled, holesSkippedBig, holesSkippedScreen, holesFilledTemporal, pxFilledTemporal, key}
本地验片也直接 import 这里的 temporal_fill_mask（别另抄一份判断）。
"""
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image
from scipy import ndimage

BRIGHTER = 25.0   # 比幕布亮这么多才算「不是幕布」（蓝眼珠比蓝幕亮 50～60）
HUE_FAR = 25.0    # 色相角差这么多度才算「不是幕布那个蓝」
SAT_MIN = 12.0    # 灰白像素色相角不稳，不参与比色相（灰白靠「亮」那一条）
# 第二遍「看前后帧」
TEMP_WIN = 36     # 前后各看这么多帧（24fps ≈ 1.5 秒）
TEMP_PIX = 0.7    # 某一帧里这块洞有七成以上像素是身子，才算「那一帧这里是身子」
TEMP_SHARE = 0.5  # 看过的帧里过半是身子，才补
TEMP_MIN_REF = 6  # 至少要有这么多帧可比（片子太短就不补）
TOP_FRAC = 0.55   # 洞的中心要在身子外框上面这一截里


def run_ff(args, what):
    p = subprocess.run(args, capture_output=True, text=True)
    if p.returncode != 0:
        sys.stderr.write(f"\n===FFMPEG_ERR_TAIL ({what})===\n" + (p.stderr or '')[-1400:] + "\n===END===\n")
        sys.exit(f"{what} 失败 (returncode={p.returncode})")


def yuv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    y = 0.299 * r + 0.587 * g + 0.114 * b
    u = -0.16874 * r - 0.33126 * g + 0.5 * b + 128
    v = 0.5 * r - 0.41869 * g - 0.08131 * b + 128
    return y, u, v


def temporal_fill_mask(opaque, i, max_frac=0.015):
    """第二遍：frame i 里还剩的洞，哪些在前后帧里大多数时候是身子。
    opaque：每帧一个「不透明（alpha ≥ 128）」的 bool 数组（第一遍补完以后的）；返回 (要补的 bool 数组, 补了几个洞)。"""
    op = opaque[i]
    trans = ~op
    lab, n = ndimage.label(trans)
    none = np.zeros_like(trans)
    if not n:
        return none, 0
    ys = np.where(op.any(axis=1))[0]
    if not len(ys):
        return none, 0
    top = ys.min() + TOP_FRAC * (ys.max() - ys.min())
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    body = int(op.sum())
    idxs = np.arange(1, n + 1)
    sizes = ndimage.sum(np.ones_like(lab), lab, index=idxs)
    cy = [c[0] for c in ndimage.center_of_mass(trans, lab, idxs)]
    cand = [k for k in idxs if k not in border and sizes[k - 1] <= max_frac * max(1, body) and cy[k - 1] <= top]
    if not cand:
        return none, 0
    refs = [j for j in range(max(0, i - TEMP_WIN), min(len(opaque), i + TEMP_WIN + 1)) if j != i]
    if len(refs) < TEMP_MIN_REF:
        return none, 0
    fill = np.zeros_like(trans)
    got = 0
    for k in cand:
        m = lab == k
        hits = sum(1 for j in refs if opaque[j][m].mean() >= TEMP_PIX)
        if hits / len(refs) >= TEMP_SHARE:
            fill |= m
            got += 1
    return fill, got


def main():
    import imageio_ffmpeg
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    src_keyed, src_orig, out = sys.argv[1], sys.argv[2], sys.argv[3]
    max_frac = float(sys.argv[4]) if len(sys.argv) > 4 else 0.015
    fps = sys.argv[5] if len(sys.argv) > 5 else '24'
    tmp = tempfile.mkdtemp(prefix='fillholes_')
    try:
        kin, oin, outs = (os.path.join(tmp, d) for d in ('k', 'o', 'out'))
        for d in (kin, oin, outs): os.makedirs(d)
        run_ff([ff, '-y', '-i', src_keyed, '-vsync', '0', os.path.join(kin, 'f_%04d.png')], '补洞·拆抠好的帧')
        run_ff([ff, '-y', '-i', src_orig, '-vsync', '0', os.path.join(oin, 'f_%04d.png')], '补洞·拆原视频帧')
        kf = sorted(glob.glob(os.path.join(kin, 'f_*.png'))); of = sorted(glob.glob(os.path.join(oin, 'f_*.png')))
        if not kf:
            sys.exit('补洞·拆帧得到 0 帧')
        stats = {'frames': len(kf), 'holesFilled': 0, 'pxFilled': 0, 'holesSkippedBig': 0, 'holesSkippedScreen': 0,
                 'holesFilledTemporal': 0, 'pxFilledTemporal': 0}
        if len(of) != len(kf):
            # 帧数对不上就不补，原样交给下一步（宁可不补，不能把颜色补错位）
            for i, fp in enumerate(kf): shutil.copy(fp, os.path.join(outs, f'o_{i:04d}.png'))
            stats['note'] = f'frame_count_mismatch {len(kf)} vs {len(of)}'
        else:
            # 幕布色：原视频第一帧四角平均（跟 key-chroma.py 取色键同一个办法）
            o0 = np.asarray(Image.open(of[0]).convert('RGB'), dtype=np.float64)
            h0, w0 = o0.shape[:2]
            corners = np.array([o0[2, 2], o0[2, w0 - 3], o0[h0 - 3, 2], o0[h0 - 3, w0 - 3]])
            key = corners.mean(axis=0)
            ky, ku, kv = yuv(key)
            kang = float(np.degrees(np.arctan2(kv - 128, ku - 128)))
            stats['key'] = [int(round(c)) for c in key]

            def orig(i, shape):
                o = Image.open(of[i]).convert('RGB')
                if (o.height, o.width) != shape: o = o.resize((shape[1], shape[0]))
                return np.asarray(o, dtype=np.float64)

            packed, shape = [], None
            # 第一遍：看颜色
            for i, kp in enumerate(kf):
                k = np.asarray(Image.open(kp).convert('RGBA')).copy()
                shape = k.shape[:2]
                o = orig(i, shape)
                trans = k[..., 3] < 128
                lab, n = ndimage.label(trans)
                border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
                body = int((~trans).sum())
                bg = np.isin(lab, list(border)) if border else np.zeros_like(trans)
                if n:
                    sizes = ndimage.sum(np.ones_like(lab), lab, index=np.arange(1, n + 1))
                    y, u, v = yuv(o)
                    ang = np.degrees(np.arctan2(v - 128, u - 128))
                    dang = np.abs((ang - kang + 180) % 360 - 180)
                    sat = np.hypot(u - 128, v - 128)
                    petlike = ((y - ky) > BRIGHTER) | ((dang > HUE_FAR) & (sat > SAT_MIN))
                    frac = ndimage.mean(petlike.astype(np.float64), lab, index=np.arange(1, n + 1))
                    fill = np.zeros_like(trans)
                    for idx in range(1, n + 1):
                        if idx in border: continue
                        if sizes[idx - 1] > max_frac * max(1, body): stats['holesSkippedBig'] += 1; continue
                        if frac[idx - 1] < 0.5: stats['holesSkippedScreen'] += 1; continue
                        fill |= lab == idx
                        stats['holesFilled'] += 1
                    if fill.any():
                        grow = ndimage.binary_dilation(fill, iterations=2) & ~bg
                        k[grow, :3] = np.clip(o[grow], 0, 255).astype(np.uint8)
                        k[grow, 3] = 255
                        stats['pxFilled'] += int(grow.sum())
                Image.fromarray(k).save(os.path.join(outs, f'o_{i:04d}.png'))
                packed.append(np.packbits(k[..., 3] >= 128))
            # 第二遍：看前后帧（判断只看第一遍补完的样子，跟补的先后无关）
            size = shape[0] * shape[1]
            opaque = [np.unpackbits(p)[:size].reshape(shape).astype(bool) for p in packed]
            del packed
            for i in range(len(kf)):
                fill, got = temporal_fill_mask(opaque, i, max_frac)
                if not got: continue
                op_path = os.path.join(outs, f'o_{i:04d}.png')
                k = np.asarray(Image.open(op_path).convert('RGBA')).copy()
                trans = k[..., 3] < 128
                lab, _ = ndimage.label(trans)
                border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
                bg = np.isin(lab, list(border)) if border else np.zeros_like(trans)
                grow = ndimage.binary_dilation(fill, iterations=2) & ~bg
                o = orig(i, shape)
                k[grow, :3] = np.clip(o[grow], 0, 255).astype(np.uint8)
                k[grow, 3] = 255
                Image.fromarray(k).save(op_path)
                stats['holesFilledTemporal'] += got
                stats['pxFilledTemporal'] += int(grow.sum())
        run_ff([ff, '-y', '-framerate', fps, '-i', os.path.join(outs, 'o_%04d.png'), '-c:v', 'qtrle', '-pix_fmt', 'argb', out], '补洞·合成')
        print(json.dumps(stats))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
