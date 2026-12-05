#!/usr/bin/env python3
# AI 抠像(rembg)→ 透明 / 蓝底 / 场景。按"形状"抠,不挑颜色,不会漏进浅色身体。
# 用法: python3 rembg-key.py "图1.png" "图2.png" ...  (留空则用默认两张)
import sys, os
from PIL import Image, ImageFilter
import numpy as np
from rembg import remove, new_session

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
os.chdir(REPO)
OUT = "./--main/exports/keyed"; os.makedirs(OUT, exist_ok=True)
BLUE = (0, 71, 187, 255)
scene = Image.open("assets/bg1.png").convert("RGB")

DEFAULTS = [
    ("yorkie", "./--main/assets/_character_baseball_cap_render.png"),
    ("pomeranian", "./--main/assets/_character_baseball_cap_render (30).png"),
]

# isnet-general-use: 对一般物体/毛发边缘比 u2net 更干净;下载失败回退 u2net
try:
    session = new_session("isnet-general-use")
    print("model: isnet-general-use")
except Exception as e:
    print("isnet 失败,回退 u2net:", e)
    session = new_session("u2net")

def matte(src):
    im = Image.open(src).convert("RGBA")
    out = remove(
        im, session=session,
        alpha_matting=True,
        alpha_matting_foreground_threshold=245,
        alpha_matting_background_threshold=15,
        alpha_matting_erode_size=4,
    )
    r, g, b, a = out.split()
    a = a.filter(ImageFilter.MinFilter(3))        # 向内收 1px,去掉最外圈杂边
    a = a.filter(ImageFilter.GaussianBlur(1.2))   # 向内羽化,绒毛边更软
    out.putalpha(a)
    return out

def on_blue(t):
    bg = Image.new("RGBA", t.size, BLUE); bg.alpha_composite(t); return bg.convert("RGB")

def on_scene(t):
    w, h = t.size; s = max(w / scene.width, h / scene.height)
    g = scene.resize((int(scene.width * s), int(scene.height * s)))
    x = (g.width - w) // 2; y = (g.height - h) // 2
    g = g.crop((x, y, x + w, y + h)).convert("RGBA"); g.alpha_composite(t); return g.convert("RGB")

def checker(t):
    w, h = t.size; b = Image.new("RGBA", (w, h), (255, 255, 255, 255)); px = b.load(); c = 24
    for y in range(0, h, c):
        for x in range(0, w, c):
            if ((x // c) + (y // c)) % 2 == 0:
                for yy in range(y, min(y + c, h)):
                    for xx in range(x, min(x + c, w)): px[xx, yy] = (200, 195, 222, 255)
    b.alpha_composite(t); return b.convert("RGB")

args = sys.argv[1:]
if args:
    inputs = [(os.path.splitext(os.path.basename(p))[0].replace(" ", "_"), p) for p in args]
else:
    inputs = DEFAULTS

cells = []
for name, src in inputs:
    t = matte(src)
    t.save(f"{OUT}/{name}_transparent.png")
    on_blue(t).save(f"{OUT}/{name}_blue.png")
    on_scene(t).save(f"{OUT}/{name}_scene.png")
    cells.append([checker(t), on_blue(t), on_scene(t)])
    print("done:", name)

TH = 340
def thumb(im):
    im = im.copy(); im.thumbnail((TH, TH)); c = Image.new("RGB", (TH, TH), (245, 245, 248))
    c.paste(im, ((TH - im.width) // 2, (TH - im.height) // 2)); return c
pad = 10; W = 3 * TH + 4 * pad; H = len(cells) * TH + (len(cells) + 1) * pad
M = Image.new("RGB", (W, H), (255, 255, 255))
for ri, row in enumerate(cells):
    for ci, im in enumerate(row):
        M.paste(thumb(im), (pad + ci * (TH + pad), pad + ri * (TH + pad)))
M.save("/tmp/rembg_montage.png")
print("montage -> /tmp/rembg_montage.png")
