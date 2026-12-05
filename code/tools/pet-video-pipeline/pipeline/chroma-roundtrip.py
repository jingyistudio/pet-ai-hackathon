#!/usr/bin/env python3
"""零成本验抠图：拿一张透明形象图，走一遍「压幕布 → 压成 h264 小视频 → 抠背景（key-chroma.py）→ 去边（defringe）」，
量宠物身上被抠透明了多少、背景干不干净（2026-11-07 · 蓝眼睛被蓝幕抠空那次加）。
不调 Seedance、不花钱：出片那一步换成「同一张图循环 1 秒」——模型会重新画一遍、会有反光，所以这里过了 ≠ 真出片一定过，
但「幕布颜色选错 → 眼珠整圈抠空」这类问题在这里就能看出来（示例猫的蓝眼睛用蓝幕在这里一样会被抠空）。

用法：python3 chroma-roundtrip.py <形象图.png> <输出目录> [auto|blue|green] [--fill] [--shade-gaps]
  --fill：抠完多走一步 fill-eye-holes.py（补回被身子围住、颜色不是幕布色的小洞＝蓝眼珠），跟线上加了这一步以后一样。
  --shade-gaps：压幕布时把「被身子围住的透明空隙」（腿缝、胳膊和身子之间）涂成暗三成的幕布色，模拟模型在空隙里画的影子——验补洞不会把它们补成一块蓝。
输出：末行 JSON {screen, petLost, petLostPct, eyeLostPct?, bgLeftPct, png}；<输出目录>/roundtrip-<screen>.png 是铺灰底的结果（肉眼看）。
  petLost：形象图里不透明（alpha ≥ 128）、抠完变得「看得见底」（alpha < 128）的像素数。
  bgLeftPct：形象图里全透明的地方，抠完还留着（alpha > 24）的比例——背景没抠干净。
"""
import json
import os
import subprocess
import sys

import imageio_ffmpeg
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
FF = imageio_ffmpeg.get_ffmpeg_exe()
HEX = {'blue': '#0047BB', 'green': '#00B140'}


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        sys.exit('失败：' + ' '.join(cmd[:3]) + '\n' + (p.stderr or '')[-600:])
    return p.stdout


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    do_fill = '--fill' in sys.argv; shade = '--shade-gaps' in sys.argv
    src, out = args[0], args[1]
    mode = args[2] if len(args) > 2 else 'auto'
    os.makedirs(out, exist_ok=True)
    if mode == 'auto':
        pick = json.loads(run(['python3', os.path.join(HERE, 'pick-chroma.py'), src]).strip().splitlines()[-1])
        screen = pick['screen']
    else:
        screen = mode
    # 统一成偶数边长（h264 yuv420p 要求），跟线上一样先缩到 1024 宽
    im = Image.open(src).convert('RGBA')
    w = 1024; h = round(im.height * w / im.width / 2) * 2
    im = im.resize((w, h), Image.LANCZOS)
    srcn = os.path.join(out, '_src.png'); im.save(srcn)
    tag = screen + ('-fill' if do_fill else '') + ('-shade' if shade else '')
    chroma = os.path.join(out, '_in_%s.png' % tag)
    run(['python3', os.path.join(HERE, 'make-chroma-input.py'), srcn, chroma, HEX[screen]])
    if shade:
        from scipy import ndimage
        a = np.asarray(im)[..., 3] < 128
        lab, n = ndimage.label(a)
        border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
        gaps = (lab > 0) & ~np.isin(lab, list(border))
        c = np.asarray(Image.open(chroma).convert('RGB')).astype(np.float64)
        c[gaps] *= 0.7
        Image.fromarray(c.astype(np.uint8)).save(chroma)
    mp4 = os.path.join(out, '_%s.mp4' % tag)
    run([FF, '-y', '-loop', '1', '-i', chroma, '-t', '1', '-r', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', mp4])
    keyed = os.path.join(out, '_keyed_%s.mov' % tag)
    run(['python3', os.path.join(HERE, 'key-chroma.py'), mp4, keyed, '--keep-corner'])
    fill_stats = None
    if do_fill:
        filled = os.path.join(out, '_filled_%s.mov' % tag)
        fill_stats = json.loads(run(['python3', os.path.join(HERE, 'fill-eye-holes.py'), keyed, mp4, filled]).strip().splitlines()[-1])
        keyed = filled
    defr = os.path.join(out, '_defr_%s' % tag)
    run(['python3', os.path.join(HERE, 'defringe-alpha-video.py'), keyed, defr, '24', '2'])
    f0 = os.path.join(out, '_f0_%s.png' % tag)
    run([FF, '-y', '-i', defr + '.mov', '-frames:v', '1', f0])
    res = Image.open(f0).convert('RGBA')
    a0 = np.asarray(im)[..., 3]; a1 = np.asarray(res)[..., 3]
    pet = a0 >= 128; bg = a0 == 0
    lost = pet & (a1 < 128)
    bg_left = bg & (a1 > 24)
    r = {'screen': screen, 'fill': do_fill, 'shade': shade, 'petLost': int(lost.sum()), 'petLostPct': round(100.0 * lost.sum() / max(1, pet.sum()), 3),
         'bgLeft': int(bg_left.sum()), 'bgLeftPct': round(100.0 * bg_left.sum() / max(1, bg.sum()), 3)}
    if fill_stats is not None: r['fillStats'] = fill_stats
    # 铺灰底给人看；被抠掉的宠物像素标红，不该留下的背景标黄
    grey = Image.new('RGBA', res.size, (225, 225, 225, 255)); grey.alpha_composite(res)
    png = os.path.join(out, 'roundtrip-%s.png' % tag); grey.convert('RGB').save(png)
    mark = np.asarray(grey.convert('RGB')).copy(); mark[lost] = [255, 0, 0]; mark[bg_left] = [255, 200, 0]
    Image.fromarray(mark).save(os.path.join(out, 'roundtrip-%s-lost.png' % tag))
    r['png'] = png
    print(json.dumps(r, ensure_ascii=False))


if __name__ == '__main__':
    main()
