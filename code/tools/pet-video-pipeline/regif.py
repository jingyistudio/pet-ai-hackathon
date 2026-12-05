#!/usr/bin/env python3
"""把一只宠物「会动的待机」的清楚版（动态 webp，苹果用的那份）重压成高清安卓版 GIF。

   用法：python3 regif.py 输入.webp 输出.gif
   规格和 gen-fullchain.mjs ⑨、PET_ANIM_ASSET_PLAYBOOK 第 10 条一致：400 宽、8 帧、有序点阵（bayer）、gifsicle 轻有损 30。
   为什么是有序点阵：误差扩散（sierra）+ 重度有损＝安卓上那层颗粒（09-30 对比图，执行板 T-CARE-AI-0930）。
"""
import os
import shutil
import subprocess
import sys
import tempfile

from PIL import Image

FF = os.environ.get('IMAGEIO_FFMPEG_EXE') or shutil.which('ffmpeg') or 'ffmpeg'
GS = next((p for p in ['/usr/bin/gifsicle', '/usr/local/bin/gifsicle',
                       os.path.join(os.path.dirname(__file__), '../../node_modules/gifsicle/vendor/gifsicle')]
           if os.path.exists(p)), None)
PX = 400
FPS = 8
LOSSY = 30


def main(src, dst):
    if not GS:
        raise SystemExit('没有 gifsicle：不带有损的 400 宽会到 3MB+，宁可不做')
    im = Image.open(src)
    n = getattr(im, 'n_frames', 1)
    if n < 2:
        raise SystemExit('输入不是动图')
    # 源帧率：webp 每帧时长（毫秒）；拿不到就按出片流水线的 12 帧
    dur = im.info.get('duration') or 0
    fps_in = round(1000 / dur) if dur else 12
    tmp = tempfile.mkdtemp()
    try:
        for i in range(n):
            im.seek(i)
            im.convert('RGBA').save(os.path.join(tmp, f'f_{i:04d}.png'))
        vf = (f'fps={FPS},scale={PX}:-1:flags=lanczos,split[s0][s1];'
              f'[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];'
              f'[s1][p]paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=4')
        raw = os.path.join(tmp, 'raw.gif')
        subprocess.run([FF, '-y', '-loglevel', 'error', '-framerate', str(fps_in), '-i', os.path.join(tmp, 'f_%04d.png'),
                        '-vf', vf, '-loop', '0', raw], check=True)
        subprocess.run([GS, '-O3', f'--lossy={LOSSY}', raw, '-o', dst], check=True, capture_output=True)
        print(f'{n} 帧 → {os.path.getsize(dst) // 1024}KB')
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
