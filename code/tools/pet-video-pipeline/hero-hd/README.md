# 首页高清版官方宠物（2026-10-11）

首页「给你家宝贝 做一张主页」那三只（咪咪 / 布丁 / 奶糖）专用的一套素材，和别处用的 `media/pet-X.webp` **分开**。

## 为什么单独一套

- 旧的 `pet-X.webp` 是 600 方图，宠物只占 ~250×430，放进 440 CSS 的方框，3 倍屏上被放大 2.2 倍 → 动起来也糊。
- 母版 `_regen_out/*/idle.mov` 和蓝幕原片都只有 600/640，重压出不来更清楚的 → 只能重出片。
- **旧 `pet-X.webp` 不能原地换**：试玩房的待机 + 三段互动、社交页、附近都按它对齐（首尾帧同一张），换一段就接不上。

## 成品规格

| | 文件 | 尺寸 | 说明 |
|---|---|---|---|
| 动画 | `media/pet-X-hd.webp` | 720×1092，12fps，36~40 帧（一圈 3~3.3 秒） | 窗口＝旧 440 方框里 左100 上70 右340 下434（CSS）；每 CSS 像素 3 个图像像素 |
| 封面 | `miniprogram/assets/pet-X-hd-cover.png` | 300×455，PNG8 256 色带抖动 | ＝动画第一帧；每 CSS 像素 1.25 个；~45KB |

前端摆位见 `miniprogram/pages/home/home.wxss` 的 `--hero-*`：窗口居中、底边比旧方框高 6px → 宠物大小、脚的位置和旧的一模一样。

## 重做一遍（三步）

```bash
# ① 出片（¥1.01 一段：2.0-mini 720p 5 秒 109,586 tokens × ¥9.2/百万）
node tools/pet-video-pipeline/hero-hd/gen.mjs --pet cat --image generation-runs/2026-06-17T01-29-12-844Z-F1cat-seedream-image/output/F1cat-character_front.png --prompt video-idle-mimi-v1 --out <目录>/cat
# ② 裁切对齐清边压 webp（--seg 先看接触表挑：一头闭眼、一头睁眼、中间没有大动作）
python3 tools/pet-video-pipeline/hero-hd/post.py pet-cat <目录>/cat <成品目录> --seg 68:105 --from-end
# ③ 封面
NODE_PATH=<主目录>/node_modules node tools/pet-video-pipeline/hero-hd/cover.cjs <成品目录>/pet-cat-hd-first.png miniprogram/assets/pet-cat-hd-cover.png
```

源图（2026-10-11 用的）：
- 咪咪 = `F1cat-character_front.png`（1024 透明）。⚠️ **不是** `参考/golden/02-mimi角色金标准`——那张是侧身带尾巴的另一版，首页上的咪咪是 F1cat 正脸。口令用锁色版 `video-idle-mimi-v1`（防绿眼漂成琥珀）。
- 布丁 = `F1pom-character_front.png`，奶糖 = `G1yorkie-character_front.png`（都是 1024 透明），口令 `video-idle-seedance-v1`。
- 同目录的 `_白底原图.png` 和透明版**不是同一张**（逐像素差 15~37），别拿它当源。

循环段（2026-10-11）：咪咪 `68:105`、布丁 `20:61`、奶糖 `18:59`，都 `--from-end`。奶糖 60~84 帧耳朵往两边摊开，避开。

## 踩过的坑（都是这次实测）

1. **封面只能是 PNG**：包里的本地 webp 在 iOS 上不显示（2026-07-02 真机）。
2. **PIL 压 PNG8 会出色斑**：带透明的图它不做抖动（参数被忽略）。用 sharp（libimagequant）。128 色会发灰满脸噪点，别省这点。
3. **主包装不下 1.5 倍封面**：旧 mini 在社交 / 附近 / 试玩房还在用删不掉，新封面是纯增量；1.25 倍三张 +133KB。
4. **webp 体积只看帧数**：q70→q60 只省 8%。「把不动的地方定住」也试了——咪咪眨眼时整个头会低一下，全身都算在动，省不下来。
5. **对齐基准别用循环第一帧**：闭眼帧头是低的，拿它当基准整只会被放大、脸往下沉 → 用整段高度中位数那一帧。
6. **第一帧必须睁眼**（`--from-end`）：封面＝第一帧；安卓微信里动图 webp 只显示第一帧不动。
7. **高清以后抠蓝残留会露馅**：布丁毛尖、奶糖耳边一圈深紫小点，600 版看不出。post.py 第④步清掉（只换颜色不动透明度），顺带每只还小了 15%。
8. 同一份 post.py，换个 ffmpeg 版本 webp 体积会差 ±2%（libwebp 版本不同），画面一样。
