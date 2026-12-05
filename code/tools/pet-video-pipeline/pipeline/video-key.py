#!/usr/bin/env python3
# 蓝底视频 → 可复用透明素材。流程:清右下水印 → 抠蓝+despill → boomerang 无缝 → 透明母版(.mov),
# 再从母版派生:合到浅卡片 / 合到场景 / RGB|alpha 并排(小程序/canvas 运行时换背景)。
#
# 用法: python3 video-key.py 名字=视频路径 [名字2=视频路径2 ...]
#   例: python3 video-key.py pomeranian=/tmp/vid1.mp4 yorkie=/tmp/vid2.mp4
import sys, os, subprocess
import imageio_ffmpeg
from PIL import Image

FF = imageio_ffmpeg.get_ffmpeg_exe()
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
os.chdir(REPO)
OUTROOT = "generation-runs/2026-06-08-product-idle-keyed"
SCENE = "assets/bg1.png"

def run(cmd):
    r = subprocess.run([FF, "-y", *cmd], capture_output=True, text=True)
    if r.returncode != 0:
        print("FFMPEG ERROR:\n", r.stderr[-800:]); raise SystemExit(1)

def probe_blue(video):
    # 抽首帧,从顶边中点取干净蓝色(避开水印/虚化角)
    tmp = "/tmp/_vk_f0.png"
    run(["-i", video, "-vframes", "1", tmp])
    im = Image.open(tmp).convert("RGB"); w, h = im.size
    pts = [im.getpixel((w//2, 4)), im.getpixel((w//4, 4)), im.getpixel((3*w//4, 4)), im.getpixel((4, h//2))]
    # 取最“蓝”的(B 最大、R 最小)
    b = max(pts, key=lambda c: c[2] - c[0])
    return (w, h), "0x%02X%02X%02X" % b

def make_bg(path, color, w, h):
    Image.new("RGB", (w, h), color).save(path)

def scene_bg(path, w, h):
    sc = Image.open(SCENE).convert("RGB"); r = max(w/sc.width, h/sc.height)
    sc = sc.resize((int(sc.width*r), int(sc.height*r)))
    x = (sc.width-w)//2; y = (sc.height-h)//2
    sc.crop((x, y, x+w, y+h)).save(path)

def process(name, video):
    (w, h), blue = probe_blue(video)
    outdir = os.path.join(OUTROOT, name); os.makedirs(outdir, exist_ok=True)
    print(f"[{name}] {w}x{h} 蓝色={blue}")

    # 水印框(右下角,生成时把它涂成蓝色,随后被抠掉)
    bw, bh = 300, 100
    bx, by = w - bw, h - bh
    drawbox = f"drawbox=x={bx}:y={by}:w={bw}:h={bh}:color={blue}:t=fill"
    key = f"chromakey={blue}:0.18:0.07,despill=type=blue"
    boomerang = "split[a][b];[b]reverse[rb];[a][rb]concat=n=2:v=1"

    # 1) 透明母版 .mov(QTRLE,真 alpha)
    master = os.path.join(outdir, f"{name}_alpha.mov")
    run(["-i", video, "-filter_complex",
         f"[0:v]{drawbox},{key},{boomerang},format=rgba[out]",
         "-map", "[out]", "-an", "-c:v", "qtrle", master])

    # 背景图
    light = "/tmp/_vk_light.png"; scene = "/tmp/_vk_scene.png"
    make_bg(light, (242, 238, 230), w, h); scene_bg(scene, w, h)

    # 2) 合到浅卡片 / 场景(从母版叠,h264 浏览器可播)
    for tag, bg in (("on-light", light), ("on-scene", scene)):
        run(["-loop", "1", "-i", bg, "-i", master, "-filter_complex",
             "[0:v][1:v]overlay=0:0:shortest=1,format=yuv420p[out]",
             "-map", "[out]", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
             "-movflags", "+faststart", os.path.join(outdir, f"{name}_{tag}.mp4")])

    # 3) RGB|alpha 并排(左=主体合到黑底,右=alpha 灰度)。给小程序/canvas 运行时换任意背景。
    run(["-f", "lavfi", "-i", f"color=black:s={w}x{h}", "-i", master, "-filter_complex",
         "[1:v]format=rgba[fg];[0:v][fg]overlay=0:0:shortest=1[rgb];"
         "[1:v]alphaextract[al];[rgb][al]hstack=inputs=2,format=yuv420p[out]",
         "-map", "[out]", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
         "-movflags", "+faststart", os.path.join(outdir, f"{name}_rgba-split.mp4")])

    print(f"[{name}] 完成 -> {outdir}")
    return outdir

if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        print("用法: python3 video-key.py 名字=视频路径 ..."); raise SystemExit(1)
    os.makedirs(OUTROOT, exist_ok=True)
    for a in args:
        name, _, path = a.partition("=")
        process(name, path)
    print("全部完成 ->", OUTROOT)
