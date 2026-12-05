#!/usr/bin/env python3
"""按这只宠物的形象图挑色键幕布颜色（2026-11-07 · 示例猫蓝眼睛被蓝幕抠空）。

为什么：出片前把形象图压到纯色幕布上（make-chroma-input.py），出完按幕布颜色抠背景（key-chroma.py 取四角颜色）。
  宠物身上跟幕布同色的地方会被一起抠成透明。以前固定蓝幕 #0047BB——白猫蓝眼睛，蓝眼珠那一圈整圈抠透明，
  前端透出底色就成了「白眼珠 + 小黑点」；本领从这段呼吸的第一帧起步，质检判「第一帧接不上」全刷掉。
怎么挑：拿形象图里宠物身上的像素（alpha ≥ 128），用跟 ffmpeg chromakey 一样的算法（BT.601 全范围的 U/V 距离，
  diff = sqrt((du² + dv²) / (2·255²))）算每个候选幕布会抠掉多少：diff < similarity + blend 的像素多少会变透明。
  分两处数：「身子里面」（轮廓往里收一圈以后剩下的：眼睛、脸、毛色）和「全部」（含轮廓边上那一圈）。
  - 先比身子里面：眼睛、毛色被抠是大事；轮廓边上那圈多半是形象图自带的紫色轮廓光，被抠只是边缘薄一点。
    只数总数会被它带偏（本地验过：绿眼睛的猫，紫色轮廓光的像素比眼珠还多，按总数会选绿幕、把绿眼睛抠掉）。
  - 身子里面一样（都几乎没有）再比全部；还一样就用蓝幕——线上一直是它，跑得最多。
  - 「几乎没有」：里面 ≤ 万分之二或 10 个像素，全部 ≤ 万分之五或 40 个像素（512 边长的图上眼珠一圈就有几百个）。
  只有蓝 / 绿两个候选：ffmpeg 的 despill（去掉毛边反光）只认 blue / green，品红幕布去不掉品红反光，白毛边会发粉，先不用。
  蓝绿身子里面都会被抠（比如一只眼蓝一只眼绿）→ 挑少的那个，并在输出里标 both_hit，日志能看到。
用法：python3 pick-chroma.py <形象图.png> [similarity=0.14] [blend=0.04]
输出：一行 JSON {"screen": "blue|green", "hex": "#0047BB", "hit": {"blue": n, "green": n}, "inner": {...}, "pet": 像素数, "both_hit": bool}
"""
import json
import sys

import numpy as np
from PIL import Image, ImageFilter

CANDS = [('blue', '#0047BB'), ('green', '#00B140')]  # 顺序＝同样好时的优先级（蓝幕优先，见上）


def hex_rgb(h):
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float64)


def uv(rgb):
    # 跟 ffmpeg vf_chromakey.c 的 RGB_TO_U / RGB_TO_V 同一套系数（BT.601 全范围，128 居中）
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    u = -0.16874 * r - 0.33126 * g + 0.5 * b + 128
    v = 0.5 * r - 0.41869 * g - 0.08131 * b + 128
    return u, v


def main():
    src = sys.argv[1]
    sim = float(sys.argv[2]) if len(sys.argv) > 2 else 0.14
    blend = float(sys.argv[3]) if len(sys.argv) > 3 else 0.04
    im = Image.open(src).convert('RGBA')
    im.thumbnail((512, 512))  # 只是数像素，缩小不影响判断，快
    a = np.asarray(im, dtype=np.float64)
    opaque = a[..., 3] >= 128
    n = int(opaque.sum())
    if n == 0:
        print(json.dumps({'screen': 'blue', 'hex': '#0047BB', 'hit': {}, 'inner': {}, 'pet': 0, 'both_hit': False, 'note': 'no_opaque_pixels'}))
        return
    # 身子里面＝轮廓往里收一圈：收的宽度按宠物外框宽的 6%（512 图上二三十个像素，盖得住轮廓光那条带，眼睛离边远得多）
    ys, xs = np.nonzero(opaque)
    ring = max(4, int(round((xs.max() - xs.min() + 1) * 0.06)))
    m = Image.fromarray((opaque * 255).astype(np.uint8))
    for _ in range(ring):
        m = m.filter(ImageFilter.MinFilter(3))
    inner_mask = np.asarray(m) >= 128
    u, v = uv(a[..., :3])
    hit, inner = {}, {}
    for name, hx in CANDS:
        ku, kv = uv(hex_rgb(hx))
        diff = np.sqrt(((u - ku) ** 2 + (v - kv) ** 2) / (2 * 255.0 ** 2))
        cut = diff < sim + blend
        hit[name] = int((cut & opaque).sum())
        inner[name] = int((cut & inner_mask).sum())
    tol = max(40, int(n * 0.0005))
    tol_in = max(10, int(n * 0.0002))
    # 低于阈值的当 0（零星噪点不该让幕布换来换去），先比里面再比全部，再按候选顺序（蓝幕优先）
    key = lambda c: (inner[c[0]] if inner[c[0]] > tol_in else 0, hit[c[0]] if hit[c[0]] > tol else 0, CANDS.index(c))
    pick = min(CANDS, key=key)[0]
    both = all(inner[c[0]] > tol_in for c in CANDS)
    hx = dict(CANDS)[pick]
    print(json.dumps({'screen': pick, 'hex': hx, 'hit': hit, 'inner': inner, 'ring': ring, 'pet': n, 'tol': tol, 'tol_in': tol_in, 'both_hit': both}))


if __name__ == '__main__':
    main()
