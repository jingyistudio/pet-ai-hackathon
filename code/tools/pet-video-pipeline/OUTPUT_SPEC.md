# OUTPUT_SPEC · 形象图 / 互动视频 的尺寸 · 格式 · 透明规范

> 目的:统一咪咪及后续宠物的输出规格,保证能直接放进移动端宠物名片(小程序 / H5),
> 并能复用到海报、贴纸、周边。
> 配套口令:`prompts/image-v3.md`(图,透明优先)、`prompts/video-*-v3.md`(视频,蓝幕 + 首尾帧一致)。
> **最后更新**:2026-06-08

> **2026-06-08 实测修订(本次)**:
> 1. ~~pip ffmpeg 不能编码 alpha webm~~ → **更正**:imageio-ffmpeg 的 `libvpx-vp9 + yuva420p` **能可靠编码 VP9-alpha webm**(只是不能再"解码"回 alpha)。所以 **web 透明 webm 这步已通,不再依赖 brew ffmpeg**。
> 2. 抠像后必须**规格化(统一大小/位置)+ 去黑边(defringe)**,否则不同宠物在 UI 里大小不一、边缘带暗环。
> 3. 新增**「首帧 poster 切片」**作为标准产物 —— 前端用「先 poster 静态图 → 视频后台加载好自动无缝起播」,poster 必须是视频**第 0 帧**(见 §3.3、§6)。
> 4. iOS/微信真机走 `.mov`,**必须是带 alpha 的 .mov(HEVC-alpha 或 ProRes4444/QTRLE)**;不透明 mov 会让宠物出现在黑底上。

---

## 0. 一句话结论

- **图片**:做成**透明 PNG**,小程序 `<image>` 可直接显示。✅
- **视频**:图生视频 API(含可灵)**只给不透明 mp4**;透明要"生成→抠像→规格化→去黑边→编码成 alpha 格式 + 切首帧 poster"。
  - H5 / Chromium(含本项目 web 预览):用 **VP9-alpha webm**,pip ffmpeg 已能产出。✅
  - iOS / Safari / 微信真机:`<video>` 走 **HEVC-alpha 的 .mov**(`USE_MOV` 开关已在前端区分)。⚠️ 必须带 alpha。
  - 原生微信小程序 `<video>` 仍不支持透明 → 需 VAP / APNG(见 §4,未定稿)。
- **每只宠物的标准交付 = 3 件套**:`-idle.webm`(VP9-alpha)+ `-idle.mov`(HEVC-alpha)+ `-idle-poster.png`(透明第 0 帧)。详见 §6。

---

## 1. 透明从哪来(口令做不到的部分)

| 阶段 | 图片 | 视频 |
|---|---|---|
| 生成口令 | 透明优先 / 干净背景(`image-v3`) | 蓝幕、均匀光、无投影、主体不出框(`video-*-v3`) |
| 是否原生透明 | Nano Banana 偶尔可直接透明,不稳 | **不可能**,API 输出不透明 mp4 |
| 后处理 | 抠图 → 透明 PNG(alpha) | 抠绿(chroma key / 抠像)→ 带 alpha 的视频 |
| 落地 | 小程序 `<image>` 直接用 | 见第 4 节(小程序透明视频方案) |

> 咪咪有大面积白毛/白袜 → **不能用纯白背景**抠图,必须**绿幕**。

---

## 2. 图片规范(形象图)

| 项 | 规范 |
|---|---|
| 格式 | 透明 PNG(PNG-24 + alpha);周边/印刷另留无压缩源 |
| 母版尺寸 | **2048 × 2048**(1:1 正方,主体居中,约 10% 透明边距) |
| 小程序展示版 | **1024 × 1024**(或 750×750),便于加载;可另存 WebP-alpha 进一步压缩 |
| 全身竖版(可选) | 1536 × 2048(3:4),需要竖构图时用 |
| 色彩 | sRGB |
| 命名 | `{petId}.png`(母版)/ `{petId}@display.png`(展示版) |
| 体积建议 | 展示版 < 500KB–1MB |
| 检查 | 白毛边缘无缺失、无绿边残留(green spill)、无残影 |

## 3. 视频规范(互动视频)

| 项 | 规范 |
|---|---|
| 比例 | **1:1 正方**(名片主角最稳、最易复用);需满屏可另出 9:16 |
| 分辨率 | 1:1 → **720 × 720**(或 1080×1080 母版);9:16 → 720 × 1280 |
| 时长 | idle **4–5s 无缝循环**;nuzzle / bounce / tilt **2–3s**,播完回原位 |
| 帧率 | 24 或 30 fps |
| 体积 | 单段 **< 1–1.5MB**(项目硬线 < 1–2MB) |
| 透明编码(Android/Chrome) | **WebM / VP9 / 像素格式 yuva420p(带 alpha)** |
| 透明编码(iOS/Safari/微信) | **HEVC(H.265)带 alpha 的 .mov(hvc1)** |
| 剪辑母版 | ProRes 4444 .mov(带 alpha,体积大,仅用于剪辑/留档) |
| 命名 | `{petId}-idle.webm` / `.mov`,动作 `idle|nuzzle|bounce|tilt` |

> 可灵图生视频:**输出比例跟随输入形象图**(不是单独的 aspect_ratio 参数),
> 想要 1:1 视频就喂 1:1 的形象图;`duration` 用 `5` 秒即可。
> 输出是不透明 mp4,落地前必须抠绿。

### 3.1 首尾帧一致(无缝循环 / 干净切回待机)

idle 需要无缝循环、其余动作需要播完干净切回 idle,都要求**最后一帧 ≈ 第一帧**。两条手段:

1. **口令层(`video-*-v3`)**:要求"闭合循环动作、最后一帧回到与第一帧完全相同的姿态、构图无整体位移"。
   能显著提高一致性,但图生视频是随机的,**不保证 100%**。
2. **参数层(更稳)**:用可灵「首尾帧」能力,把**同一张形象图同时作为首帧和尾帧**
   (`image` 与 `image_tail` 传同一张图),模型被强制首尾落在同一帧 → **必然无缝**。
   adapter 目前只传首帧;需要时给 `kling.mjs` 加 `image_tail`(约 5 行)+ 一个 `.env` 开关。

> 实操建议:先用 v3 口令跑;若首尾仍有跳变,再开启「首尾帧」参数。两者可叠加。

### 3.2 色键颜色 + 抠像(2026-06-03 实测)

抠像是**按颜色**抠的,所以色键颜色必须是宠物身上**没有**的颜色,否则同色部位会被一起抠掉。

- **咪咪有绿/琥珀色眼睛 → 绝不能用绿幕**(实测:绿幕把两只眼睛抠成洞)。**改用蓝幕 `#0047BB`**
  (实测:蓝幕背景干净去除、眼睛完整保留)。白底也不行(白毛粘连)。
- 通用建议:多数猫狗用**蓝幕**最稳;确认无绿眼时才用绿幕。
- 流程:`make-chroma-input.py` 把透明形象图压到蓝底 → 喂可灵(选 1:1、付费档去水印)→
  出真蓝幕视频 → `key-chroma.py` 抠蓝(自动取背景色、自动 despill 蓝)。

**alpha 编码(2026-06-08 更正,已推翻 06-03 的结论)**:
- ✅ **VP9-alpha webm 用 pip 的 imageio-ffmpeg 就能出**:`-c:v libvpx-vp9 -pix_fmt yuva420p -auto-alt-ref 0 -b:v 0 -crf 30`(`normalize-alpha-video.py` 已内置)。web/Chromium 端透明 webm **不再需要 brew ffmpeg**。
- ✅ **QTRLE/.mov、ProRes4444/.mov** 仍可作无损透明母版(体积大,留档/剪辑用)。
- ⚠️ **iOS/微信真机要的 HEVC-alpha .mov**:pip 静态 ffmpeg 一般**不带** videotoolbox,需 **Mac 原生(`hevc_videotoolbox -alpha_quality`)或完整版 ffmpeg** 另转;若不便,退而用 **QTRLE/ProRes 的 alpha .mov** 也能在 iOS 透明(只是体积大)。**关键:交付到前端的 `.mov` 必须含 alpha**,否则真机黑底。
- ⚠️ **不能反向解码**:imageio-ffmpeg 能"编码"alpha webm,但**不能再把 alpha webm 解回带 alpha 的帧**(`alphaextract` 拿到全 0)。所以要从视频取透明静帧(poster),**只能在抠像/规格化阶段、趁手里还有透明 PNG 帧时切**,不要事后从 webm/不透明 mov 里抠(那只能 rembg 兜底)。

### 3.3 首帧 poster 切片(前端「先图后视频·无缝起播」的关键产物)

前端**不**等视频加载完才显示——而是:

```text
打开瞬间:显示透明静态图 poster(秒开、不黑屏)
        → 视频 preload=auto 后台加载
        → canplay 一就绪 muted 自动起播,无缝替换 poster
```

因为 poster 和视频在**同一个 `<video>` 元素**(poster 属性),只要 **poster = 视频第 0 帧**,切换时位置/尺寸/姿态完全一致,用户几乎察觉不到,也没有黑边。

- **怎么产出**:`normalize-alpha-video.py` 已自动输出 `{outbase}-poster.png` = 规格化后的**第 0 帧透明 PNG**(与 webm/mov 同画布、同位置)。**这是首选,免抠图、最准。**
- **兜底(只在拿不到透明帧时用)**:若手里只有不透明 mov,用 `rembg` 抠掉底色 + 收边2px + 颜色去污(defringe)再当 poster;会有少量误差,不如直接切第 0 帧。
- **命名**:`{petId}-idle-poster.png`,前端按 `assets/{petId}-idle-poster.png` 读取。

---

## 4. 微信小程序透明视频的现实(必须先验证)

小程序 `<video>` 组件**不支持 alpha 透明视频**。能透明动起来的常见方案:

1. **腾讯 VAP**(Video Animation Player):把 RGB + 遮罩并排打包成一个 mp4,用 canvas/WebGL 解码出透明动画。小程序可用,是目前最主流方案。
2. **APNG / 动图**:短循环可透明,但体积大、帧率受限,适合 idle 这种轻动作。
3. **透明 PNG + CSS/帧动画**:最稳的兜底(项目已有此降级策略),牺牲一点真实感。

**建议路径**:先用 `video-idle-v3` + 蓝底输入跑一段 → `key-chroma.py` 抠蓝出透明样片 → 在小程序里分别试 VAP 和 APNG → 定方案后再批量做 nuzzle/bounce/tilt。在没验证前,产品侧按"透明 PNG + CSS 可兜底"来设计,不要假设透明视频已通。

---

## 5. 落地管线(生成 → 透明 → 入产品)

```text
图片:  照片 → image-v3(透明优先/干净背景) → AI 抠图 → 透明 PNG(2048 母版 + 1024 展示) → 前端 <image>

视频:  透明形象图
        → make-chroma-input.py  压蓝底(#0047BB)
        → video-idle-v3 喂可灵   出不透明 mp4(选 1:1、付费档去水印、首尾帧一致)
        → video-key.py / key-chroma.py  抠蓝(自动取背景色 + despill)→ 透明帧/母版
        → defringe-alpha-video.py  去黑边/色污(收边 + 颜色去污)
        → normalize-alpha-video.py  规格化(裁主体→统一画布/大小/居中/底对齐)
              ├─ {petId}-idle.webm        ← VP9-alpha,web/Chromium
              ├─ {petId}-idle.mov         ← (默认 QTRLE alpha 母版;iOS 交付需转 HEVC-alpha)
              └─ {petId}-idle-poster.png  ← 第 0 帧透明 poster(首帧切片)
        → 产品按 §6 命名直接读取、推前端
```

> 全链路已用 pip 自带 ffmpeg(imageio-ffmpeg)跑通,**含 VP9-alpha webm + 首帧 poster**。
> 唯一需要额外工具的是 **iOS 用的 HEVC-alpha .mov**(Mac 原生 / 完整 ffmpeg 另转;或先用 QTRLE/ProRes alpha .mov 顶着)。

---

## 6. 每只宠物交付清单 + 前端契约(产品直接读取)

### 6.1 一只宠物 = 一套固定命名的文件(放 `assets/`)

| 文件 | 格式 | 用途 | 谁读 |
|---|---|---|---|
| `{petId}.png` / `{petId}@display.png` | 透明 PNG | 形象图、列表静态缩略图 | `<image>` |
| `{petId}-idle.webm` | VP9-alpha(yuva420p) | idle 动画(web/Chromium) | `<video>`(webm 分支) |
| `{petId}-idle.mov` | **HEVC-alpha**(真机)/ QTRLE(母版) | idle 动画(iOS/Safari/微信) | `<video>`(`USE_MOV` 分支) |
| `{petId}-idle-poster.png` | 透明 PNG(**视频第 0 帧**) | 视频起播前的静态首帧 | `<video poster>` |
| (可选)`{petId}-{nuzzle\|bounce\|tilt}.webm/.mov/-poster.png` | 同上 | 互动动作 | 同上 |

> **命名基名说明**:表中 `{petId}` 指该宠物的**素材基名**(前端字段叫 `clipBase`,如 `yorkie` / `pomeranian` / `mimi`),它可与业务 `petId`(如 `demo_buding`)不同。社交数据里每只宠物用 `clipBase` 指向这套素材;**只要文件按 `{clipBase}-idle.*` 命名放进 `assets/`,前端就自动读到,无需改代码**。
>
> **硬规则**:`-poster.png` 必须 = 对应视频的第 0 帧;webm 与 mov 必须**同画布/同主体大小/同位置**(由 `normalize` 保证);三者宠物大小/位置一致,UI 才不会"换只宠物就大小不一"。

### 6.2 前端怎么消费(已在 `moodmold.html` 实现,作为契约)

```js
// 选格式:Apple WebKit(iOS/Safari/微信) → mov,否则 webm
USE_MOV = _isAppleWebKit() || !_canWebmVP9;
src     = `assets/${petId}-idle.` + (USE_MOV ? 'mov' : 'webm');

// 统一行为:先 poster 静态图,后台加载,canplay 自动无缝起播,无按钮
<video poster="assets/${petId}-idle-poster.png"
       preload="auto" muted playsinline autoplay loop>
```

- 详情卡:`initVisitorStage()`(`#vstrIdle`)。社交主页 hero:`_renderEncounterHero()`(`#encounterHeroVid`)。两处同一套逻辑。
- 视频元素需 `background:transparent`,让透明 poster/视频透出场景背景。
- 兜底:`error` 或无源 → 退回透明 PNG 静态图(`vstrFallback`)。

### 6.3 「新视频做好后必做」检查清单(交付前逐项打勾)

- [ ] 抠像干净:无蓝边/绿边 spill、无黑边暗环(`defringe` 已跑)
- [ ] 已规格化:主体大小/位置与其它宠物一致(`normalize` 同参数)
- [ ] 出齐 3 件套:`-idle.webm` + `-idle.mov` + `-idle-poster.png`
- [ ] **`.mov` 带 alpha**(真机不黑底)——HEVC-alpha 优先,QTRLE/ProRes 兜底
- [ ] poster = 视频**第 0 帧**(切换无跳变)
- [ ] 命名严格 `{petId}-idle.*`,放进 `assets/`(产品按约定路径自动读取,无需改代码)
- [ ] 体积:webm 单段 < 1–1.5MB;poster < 500KB
- [ ] idle 首尾帧一致(无缝循环)
