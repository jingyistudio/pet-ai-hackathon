#!/usr/bin/env python3
"""把色键(蓝幕/绿幕)视频抠成透明视频,用于宠物名片透明动画测试。

前提:视频背景必须是较纯的色键色(用 make-chroma-input.py 生成的色键底图喂模型)。
      色键色必须是宠物身上没有的颜色(咪咪有绿眼 -> 用蓝幕,别用绿幕)。

用法:
  python3 .../key-chroma.py 输入.mov 输出.webm [--color 0xRRGGBB] [--similarity 0.14] [--blend 0.04]
  # 不传 --color 时,自动取视频四角的背景色当色键色(推荐)。

去水印:**默认抹掉右下角水印区**(可灵免费档水印在右下)。抠完那块已是透明背景,主体不在那里。
  --corner br|bl|tr|tl  选水印所在角(默认 br 右下)
  --keep-corner         不清角(当主体动作大、会移到该角时用,如 bounce;或改走付费档无水印)

无缝循环:idle 首尾常有轻微跳动。加 --boomerang 正放+倒放拼接,首尾必然相同,真无缝(适合 idle/呼吸;
  bounce/扑跳别用,倒放会怪)。APNG 默认已 -plays 0 无限循环。

依赖:imageio-ffmpeg(pip3 install --user imageio-ffmpeg)自带 ffmpeg,无需 Homebrew。

输出:默认 QTRLE 的透明 .mov(无损 alpha 母版);输出名以 .png 结尾则输出 APNG。
实测此 pip 静态 ffmpeg 的 libvpx(VP8/VP9)不编码 alpha,故用 QTRLE 做可靠透明母版。
要小体积透明 webm(VP9 alpha)或 iOS 的 HEVC-alpha,需用完整版 ffmpeg(brew)或 Mac 原生工具另转;
微信小程序 <video> 不直接支持透明视频,落地走 VAP/APNG,见 OUTPUT_SPEC.md。本脚本用于验证抠像效果。
"""
import argparse
import subprocess
import sys

try:
    import imageio_ffmpeg
except ImportError:
    sys.exit("缺少 imageio-ffmpeg:请先 pip3 install --user imageio-ffmpeg")


def sample_corner_color(ffmpeg, video):
    """抽第一帧四角平均色,返回 (r,g,b)。需要 Pillow。"""
    import tempfile, os
    from PIL import Image
    tmp = os.path.join(tempfile.gettempdir(), "_chroma_probe.png")
    subprocess.run([ffmpeg, "-y", "-i", video, "-frames:v", "1", tmp],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    im = Image.open(tmp).convert("RGB"); w, h = im.size
    pts = [(2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3)]
    r = g = b = 0
    for x, y in pts:
        pr, pg, pb = im.getpixel((x, y)); r += pr; g += pg; b += pb
    return r // 4, g // 4, b // 4


def despill_type(rgb):
    r, g, b = rgb
    if b >= r and b >= g:
        return "blue"
    return "green"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--color", default=None, help="色键色 0xRRGGBB;留空则自动取四角背景色")
    ap.add_argument("--similarity", default="0.14", help="抠除范围(0-1),越大抠得越多,默认 0.14")
    ap.add_argument("--blend", default="0.04", help="边缘羽化,默认 0.04")
    ap.add_argument("--corner", default="br", choices=["br", "bl", "tr", "tl"], help="清水印的角,默认 br(右下)")
    ap.add_argument("--keep-corner", action="store_true", help="不清角水印(主体会进到该角时用)")
    ap.add_argument("--boomerang", action="store_true",
                    help="正放+倒放拼接成真无缝循环(适合 idle/呼吸类;bounce/扑跳别用,倒放会怪)")
    ap.add_argument("--speed", default="1.0",
                    help="播放速度倍率,默认 1.0;0.5 = 放慢一半(更慢更治愈)")
    args = ap.parse_args()

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()

    if args.color:
        hexcolor = args.color
        rgb = tuple(int(args.color.lstrip("0x")[i:i+2], 16) for i in (0, 2, 4))
    else:
        rgb = sample_corner_color(ffmpeg, args.input)
        hexcolor = "0x" + "".join(f"{c:02X}" for c in rgb)
        print(f"自动取背景色 = {hexcolor}")

    despill = despill_type(rgb)
    vf = (
        f"chromakey={hexcolor}:{args.similarity}:{args.blend},"
        f"despill=type={despill},"
        "format=rgba"
    )
    if not args.keep_corner:
        cw, ch = 0.30, 0.15  # 水印角区域大小(占画面比例)
        x = "0" if args.corner in ("bl", "tl") else f"iw*{round(1 - cw, 3)}"
        y = "0" if args.corner in ("tr", "tl") else f"ih*{round(1 - ch, 3)}"
        vf += f",drawbox=x={x}:y={y}:w=iw*{cw}:h=ih*{ch}:color=black@0:t=fill:replace=1"
        print(f"清水印角: {args.corner}(占画面 {int(cw*100)}%×{int(ch*100)}%)")
    if args.boomerang:
        # 正放 + 倒放,首尾必然相同 -> 真无缝循环
        vf += ",split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0"
        print("boomerang: 正放+倒放无缝循环")
    speed = float(args.speed)
    if speed != 1.0:
        # setpts 倍率 = 1/speed(0.5 速度 -> 时间戳 ×2 -> 放慢一半)
        vf += f",setpts={round(1.0 / speed, 4)}*PTS"
        print(f"调速: {speed}x")
    if args.output.lower().endswith(".png"):
        # -plays 0 让 APNG 无限循环
        cmd = [ffmpeg, "-y", "-i", args.input, "-vf", vf, "-plays", "0", "-f", "apng", args.output]
    else:
        # 显式 -pix_fmt argb：qtrle 的原生透明像素格式。新版 ffmpeg 会自动把 rgba 转 argb，
        #   Debian 旧版 ffmpeg(5.1) 可能不自动转 → "Press [q] 后编码失败"。显式指定让两版都稳。
        cmd = [ffmpeg, "-y", "-i", args.input, "-vf", vf, "-c:v", "qtrle", "-pix_fmt", "argb", args.output]
    print("运行:", " ".join(cmd))
    proc = subprocess.run(cmd, stderr=subprocess.PIPE, stdout=subprocess.PIPE, text=True, errors="replace")
    if proc.returncode != 0:
        # 诊断:打退出码(负=被信号杀=OOM/资源/被杀;正=ffmpeg 内部错)+ 失败瞬间内存/磁盘,
        #   区分「ffmpeg兼容报错」vs「进程被外力杀(在'Press [q]'后无报错就退=典型被杀)」。
        rc = proc.returncode
        sig = f"被信号 {-rc} 杀死(负退出码 → OOM/资源限制/被重启,不是 ffmpeg 报错)" if rc < 0 else f"ffmpeg 退出码 {rc}"
        diag = ""
        try:
            du = subprocess.run(["df", "-h", "/tmp"], capture_output=True, text=True).stdout
            mem = subprocess.run(["sh", "-c", "free -m 2>/dev/null || cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.current 2>/dev/null"], capture_output=True, text=True).stdout
            diag = f"\n--df /tmp--\n{du}--内存(free / cgroup)--\n{mem}"
        except Exception as _e:
            diag = f"(诊断采集失败 {_e})"
        sys.stderr.write(f"\n===FFMPEG_ERR returncode={rc} [{sig}]===\nstderr尾:\n{(proc.stderr or '')[-900:]}\nstdout尾:\n{(proc.stdout or '')[-300:]}{diag}\n===END===\n")
        sys.exit(f"ffmpeg 失败 rc={rc}")
    print(f"完成 -> {args.output}  (despill={despill})")
    print("抠不干净就调 --similarity(调大抠更多)/ --blend(调大边缘更软)。")


if __name__ == "__main__":
    main()
