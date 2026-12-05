#!/usr/bin/env python3
"""把透明背景的形象图合成到纯色色键底,做成"可抠背景"的图生视频输入。

为什么需要它:
  图生视频会跟随输入图的背景。直接喂透明 PNG,模型会把透明区填成白/灰,
  口令里的"绿幕/蓝幕"不生效,出来的视频背景不是纯色 -> 没法抠。
  先把形象图压到真色键底上再喂模型,出来的视频背景才是真纯色,抠像才干净。

选色键颜色(关键):
  色键颜色必须是宠物身上"没有"的颜色,否则会把宠物同色部位一起抠掉。
  - 咪咪有绿色眼睛 -> 不能用绿幕(会把眼睛抠成洞)-> 用蓝幕。
  - 通用安全色:大多数猫狗用蓝幕(#0047BB)最稳;无绿眼时绿幕(#00B140)也可。
  - 永远不要用白底(白毛会和背景粘连)。

用法:
  python3 .../make-chroma-input.py 输入透明.png 输出.png [#0047BB]
  # 蓝幕:#0047BB(默认) 绿幕:#00B140

依赖:Pillow(系统 python3 通常已带;没有则 pip3 install --user Pillow)。
"""
import sys
from PIL import Image


def hex_to_rgb(s: str):
    s = s.lstrip("#")
    return tuple(int(s[i : i + 2], 16) for i in (0, 2, 4))


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    src, dst = sys.argv[1], sys.argv[2]
    color = hex_to_rgb(sys.argv[3]) if len(sys.argv) > 3 else (0, 71, 187)  # 默认蓝幕 #0047BB

    pet = Image.open(src).convert("RGBA")
    bg = Image.new("RGBA", pet.size, color + (255,))
    bg.alpha_composite(pet)
    bg.convert("RGB").save(dst)
    print(f"saved {dst}  size={pet.size}  bg=#{''.join(f'{c:02X}' for c in color)}")


if __name__ == "__main__":
    main()
