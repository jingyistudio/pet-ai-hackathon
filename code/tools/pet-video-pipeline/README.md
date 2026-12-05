# 工具二 · 图生视频 `pet-video-pipeline`

> 输入**透明宠物形象图** → 压蓝底 → 可灵图生视频 → 抠蓝 / 去黑边 / 规格化 → **交付 3 件套**
> (`-idle.webm` + `-idle.mov` + `-idle-poster.png`),前端按约定命名直接读取、推前端。
>
> 交付规格 + 前端契约的**权威文档**:[`OUTPUT_SPEC.md`](./OUTPUT_SPEC.md)。

---

## 1. 全链路

```
透明形象图(来自 pet-image-studio)
  → pipeline/make-chroma-input.py     压蓝底 #0047BB
  → run.mjs --provider kling          可灵图生视频,出不透明蓝幕 mp4(选 1:1、付费档去水印、首尾帧一致)
  → pipeline/video-key.py             抠蓝 + despill + boomerang 无缝(或 key-chroma.py)
  → pipeline/defringe-alpha-video.py  去黑边/灰环(收边 + 颜色去污)
  → pipeline/normalize-alpha-video.py 规格化(统一画布/大小/居中/底对齐)
        ├─ {base}-idle.webm           VP9-alpha,web/Chromium
        ├─ {base}-idle.mov            alpha 母版(iOS 交付需转 HEVC-alpha,见 OUTPUT_SPEC §3.2)
        └─ {base}-idle-poster.png     ★ 视频第 0 帧透明 poster(前端"先图后视频"无缝切换的关键)
```

> 🔴 **线上默认仍是蓝底（2026-11-07 晚 · 加工厂 chroma-2026-11-07b）**：当天试过按形象图自动换绿幕。上线后第一只测试猫（白猫蓝眼）眼睛保住了，
> 但 Seedance 1.0-pro-fast 中间几帧把绿底当草地，整片画成户外风景（树、草地、田野），抠图找不到绿色，风景整片留下。所以当天退回默认蓝幕。
> 下面的自动挑色只在 `--screen auto` / 云托管 `CHROMA_SCREEN=auto` 时用；蓝眼睛的宠物要另想办法（例如抠完补回被身子围住的透明小洞）。
>
> 只补「被身子围住、颜色不是幕布色」的透明小洞（比幕布亮 25 以上，或色相角差 25° 以上且有饱和度），颜色用抠之前那一帧的原色；
> 腿缝 / 胳膊空隙是幕布色或更暗（影子）→ 不补；单个洞超过身子 1.5% 不补。这一步出错不拦出片，退回没补的那份；云托管 `CHROMA_FILL=0` 可关。
> 呼吸和本领都走（本领拿的是 gen-fullchain 的 `_defr.mov`，在 ③b 之后）。零成本先验：`chroma-roundtrip.py <形象图> --fill [--shade-gaps]`。
>
> 全在眨眼、眯眼前后——蓝眼珠被画得更深、贴近幕布蓝，颜色判断认成幕布不补（睁着眼的帧也有）。第一遍补完再看还剩的洞：同一块地方在前后 1.5 秒里
> 过半的帧是身子 → 补（颜色照样用原色）；腿缝一直透明 / 尾巴偶尔扫过 → 不补；洞中心要在身子上面 55%。本地验：三段线上片子补完逐帧 0 洞、轮廓深蓝像素不变；
> 压暗模拟（眼珠 ×0.9～0.4）老版每帧剩 45～3,745 像素洞、新版全 0。每帧都漏的深蓝眼睛还是补不回来。
> 原片（Seedance 出的蓝幕 mp4）存一份：呼吸 `pets/raw/<单号>-<时间>.mp4`，本领 `pets/skill/<单号>-<段>-raw.mp4`；存失败不影响出片。测试：`scripts/test-eye-fill-temporal-1109.mjs`。
>
> 自动挑色（`--screen auto` 时）：压幕布前先跑 `pipeline/pick-chroma.py <形象图>`，在蓝 `#0047BB` / 绿 `#00B140` 里挑会被抠掉最少的那个。
> 先比身子里面（眼睛、毛色），再比轮廓边；轮廓边多半是形象图自带的紫色轮廓光。
> 抠背景那步 `key-chroma.py` 本来就取视频四角颜色当色键，跟着自动对上。
> 为什么改：白猫蓝眼睛用蓝幕，蓝眼珠整圈被抠成透明（示例猫）；当年选蓝幕只是因为咪咪是绿眼。
> - 强制某一种：`gen-fullchain --screen blue|green`；云托管环境变量 `CHROMA_SCREEN=blue` 可以整体退回老样子（改环境变量要重建）。
> - 零成本先验：`python3 pipeline/chroma-roundtrip.py <形象图> <输出目录> auto|blue|green`。它走「压幕布 → h264 → key-chroma → defringe」，回报宠物被抠掉的比例和背景残留，并出一张标红图。
> - 不用品红：ffmpeg despill 只认 blue / green，品红幕布去不掉反光，白毛边会发粉。

## 2. 目录

```
pet-video-pipeline/
├── run.mjs                    # 调可灵出蓝幕 mp4(node run.mjs --action idle)
├── providers/{kling,mock,_template}.mjs
├── pipeline/                  # 后处理(Python)
│   ├── make-chroma-input.py   #   透明图 → 蓝底(喂可灵)
│   ├── video-key.py           #   蓝幕视频 → 透明素材(清水印→抠蓝→boomerang→.mov)
│   ├── key-chroma.py          #   通用抠色(自动取背景色 + despill)
│   ├── defringe-alpha-video.py#   去黑边/灰环
│   └── normalize-alpha-video.py # 规格化 + 自动输出 webm/mov/-poster.png
├── prompts/video-{idle,nuzzle,bounce,tilt}-v3.md
├── OUTPUT_SPEC.md             # ★ 交付 3 件套 + 前端契约 + 交付检查清单
├── .env.example
└── .gitignore
```

## 3. 跑起来

```bash
cd tools/pet-video-pipeline
cp .env.example .env                 # 填 KLING_ACCESS_KEY / KLING_SECRET_KEY(只放这里,永不提交)

# 1) 出蓝幕视频
node run.mjs --provider kling --action idle

# 2) 后处理(按需逐步;依赖见 §4)
python3 pipeline/video-key.py             蓝幕.mp4 keyed
python3 pipeline/defringe-alpha-video.py  keyed.mov  defr
python3 pipeline/normalize-alpha-video.py defr.mov   assets-out/yorkie-idle   # 出 .webm/.mov/-poster.png
```

> `normalize` 末尾会自动切**第 0 帧**当 poster——这是前端无缝切换的硬要求(见 OUTPUT_SPEC §3.3)。

## 4. 依赖

- Node(无 npm 依赖,adapter 用内置 `node:crypto` 签 JWT)。
- Python:`rembg`、`scipy`、`numpy`、`pillow`、`imageio-ffmpeg`(VP9-alpha webm 用它就能编码;iOS 的 HEVC-alpha 需 Mac 原生/完整 ffmpeg 另转)。

## 5. 产出 → 前端(契约摘要)

把 3 件套按 `{clipBase}-idle.{webm,mov}` + `{clipBase}-idle-poster.png` 丢进 `assets/`,
前端按 `USE_MOV` 自动选 webm/mov、用 poster「先图后视频」无缝起播,**无需改代码**。
完整契约 + 交付前检查清单见 `OUTPUT_SPEC.md` 第 6 节。

## 6. 可视化 QA 窗口

后台测试时用浏览器看**哪一环出了问题**:

```bash
node qa/serve.cjs            # 起本地服务(带 Range,视频可 seek)
# 打开 http://localhost:8200
```

三块视图 + 一条管线状态条:
- **① 抠像质量**:透明素材放在棋盘/白/黑/场景四种底上 → 找黑边·灰环·缺口。
- **② 无缝循环**:抽第 0 帧与最后一帧自动算差异(<2% 判无缝),配差异热力图。
- **③ 三件套对齐**:poster↔视频淡入淡出找重影 + 三件套齐全/同尺寸核对。
- **状态条**:蓝幕→抠像→去黑边→webm/mov/poster 六环节,哪步缺产物一眼可见。

数据源 `qa/manifest.json`:每只宠物列出各环节产物路径(相对仓库根)。
跑管线时把中间产物(蓝幕/抠像/去黑边)输出路径填进 manifest,对应环节就会在 QA 页亮起、可视化检查。

## 7. 安全

- Key **只从 `.env` 读**;不贴聊天、不写代码/文档;`.env*` 已忽略,不提交。
