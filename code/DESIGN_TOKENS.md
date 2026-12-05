# DESIGN_TOKENS.md — Moodmold 双端视觉锚点

> CLAUDE.md line 23：双端一致性锚定本文件（配色/字体/圆角/毛玻璃），**不锚定"共用同一个网页"**。
> 源自 `moodmold.html :root`。小程序侧实现：`miniprogram/styles/tokens.wxss`（WXSS 变量）+ `miniprogram/utils/tokens.js`（JS 常量），二者必须与本表一致。

## 1. 配色

| Token | 值 | 用途 |
|-------|-----|------|
| `--primary` | `#9B86D9` | 主色（柔雾紫） |
| `--primary2` | `#C99AD8` | 主色渐变端 |
| `--primary-dark` | `#6B5BBE` | 主色加深 / 链接强调 |
| `--ink` | `#4A3D7A` | 主文字（墨紫） |
| `--ink-soft` | `#8A7DB8` | 次要文字 |
| `--pink` | `#e8547a` | 情绪·心情 |
| `--purple` | `#7B6EF6` | 情绪·亲密 |
| `--green` | `#3DC87A` | 在线/成功（圆点 `#5BD08C`） |
| `--tag-pink` | `#E8A0C4` | 标签 |
| `--tag-mint` | `#7FD4A8` | 标签 |

### 柔雾紫背景三段（页面底）
`--mist1 #EDE9FB` → `--mist2 #E6DEF7` → `--mist3 #DCD2F2`，`linear-gradient(165deg, m1 0%, m2 45%, m3 100%)`

### 情绪进度条渐变
- 心情：`linear-gradient(90deg,#f6a8cb,#e0589b)`，数字 `#d74b8f`
- 亲密：`linear-gradient(90deg,#b9a3f5,#7250d3)`，数字 `#7250d3`

## 2. 字体
- UI：`'MiSans','PingFang SC','Hiragino Sans GB','Microsoft YaHei',system-ui,sans-serif`
- Display(标题重)：`'AlibabaPuHuiTi 2.0' …` 回退同上（小程序无自定义字体时退系统）
- 字重（token · 精调 2026-07-06）：常规 `--fw-regular 400` / 中 `--fw-medium 500` / 粗 `--fw-bold 700`——去掉最重 800、常用降 500，整体更克制精致；弃 800/900/1000。
- 字号（token · 精调 2026-07-06）：`--fs-display 28` · `--fs-title 20` · `--fs-h 16` · `--fs-body 15` · `--fs-sub 13` · `--fs-cap 11`——标题收一号去「又粗又大」，正文及以下不动保可读。

## 3. 圆角（token 梯度 + 同心圆角铁律）
- token：`--r-xs 8` · `--r-sm 12` · `--r-md 16` · `--r-lg 22` · `--r-xl 28` · `--r-pill 999`
- 用法：chip/标签 `--r-xs`；按钮/输入 `--r-sm`；普通卡 `--r-md`；大卡/主舞台 `--r-lg`；弹层/sheet顶 `--r-xl`；胶囊/头像圈 `--r-pill`/50%。
- 🟣 **圆角保持偏大**（项目负责人 2026-07-06 定）：精调字重/字号那轮**特意没收窄圆角**——圆润是品牌气质，别为「极简」把 `--r-lg/--r-xl` 改小。
- 🔴 **同心圆角铁律**（学苹果 iOS26）：嵌套元素 **内圆角 = 外圆角 − 内边距(padding)**。例：大卡 `--r-lg(22)` + padding 16 → 里面按钮用 `22−16≈6`(就近 `--r-xs`)。**绝不让外壳圆角 ≤ 内元素圆角**（会翻车）。
- 连续圆角(squircle) 微信做不了 → 用"比直觉大一档的 border-radius + overflow:hidden"逼近柔感，不上 SVG clip-path（会吃掉阴影）。
- 气泡：`23px 23px 23px 7px`（左下收角）；大圆：头像/圆钮 50%。

## 4. 毛玻璃（glass）——⚠️ 只做"假玻璃"，别做真 backdrop-filter
- 🔴 **真 `backdrop-filter:blur` 在微信不可靠**：安卓 webview 内核老(Chromium53 不支持)、iOS18.4+/鸿蒙5 花屏、Skyline 也没修好。**别做、别为它切引擎、必须真机验（模拟器会骗你）**。见记忆 `wechat-frosted-glass-infeasible`。
- ✅ **假玻璃(主方案)**：`--glass-bg` 半透明白 + `--glass-bd` 1px 高光边 + `--glass-sh` 柔投影 + 内容用 `--ink-deep` 深墨字。**只叠一层、只叠在干净背景(纯色/渐变/一张图)上**——叠在另一半透明层或一堆彩色上=项目负责人 说的"半透明叠糊"。内容卡/表单卡仍用纯白 `#fff`。
  - `--glass-bg: rgba(255,255,255,0.42)`（实战常用 .30–.56）· `--glass-bd: rgba(255,255,255,0.62)` · `--glass-sh: 0 8px 24px rgba(120,90,180,0.12)` · 高光内阴影 `inset 0 1px 1px rgba(255,255,255,.62)`
- 个别封面要"真透过玻璃看模糊背景"：设计侧预先把背景高斯模糊导出成一张 webp 垫底(`<image mode=aspectFill>`)，真实但静态。

## 4b. 动效（token + 铁律 · 2026-07-04 新增）
- 时长：`--dur-press 140` · `--dur-fast 180` · `--dur-base 260` · `--dur-enter 380` · `--dur-breath 3600`
- 曲线：`--ease-out`(交互/入场首选) · `--ease-drawer`(抽屉升起) · `--ease-move`(屏内移动) · `--ease-spring`(按压回弹)
- 🔴 **点击反馈统一三档 + 必带 transition**：按钮/chip/小图标 `scale(--press-btn .97)`；大卡/行/面板 `scale(--press-card .985)`；文字链 `opacity .6`。无 transition=瞬切=呆板。
- 铁律：只动 transform/opacity（别动 layout 属性）；UI 动画 <300ms；别用 ease-in/linear(loading除外)；idle 呼吸只给宠物本体/唯一主CTA/AI气泡(幅度≤4px、缩放≤1.5%)；`prefers-reduced-motion` 下去掉位移循环、保留淡入。

## 5. 静态素材登记（PNG 原图，非 CSS 绘制）
> 当前经 `tokens.js ASSET_BASE` 指向 Vercel；**Phase 3 迁 COS / 云存储后只改这一个常量**。大陆用户验证前必须完成迁移（避免 Vercel 可达性问题）。

| 用途 | 文件 |
|------|------|
| 房间背景 | `pet-room-bg-v5.png` |
| 顶部图标 | `mm-p5-edit-pencil-v5` / `mm-p5-download-v5` / `mm-p5-share-nodes-v5` |
| 场景图标 | `mm-p5-scene-{home,park,city,playground}-v5` |
| 状态图标 | `mm-p5-mood-heart-v5` / `mm-p5-energy-star-v5` |
| 互动图标 | `mm-icon-{feed,play,chat}-v4` |
| 宠物头像/分身 | 动态，来自 `/api/me` → `pet.avatar`（Blob/COS） |

## 6. AI 生成合规标识（CLAUDE.md line 28）
- 生成结果渲染层预留「AI生成」角标位 + 隐式水印接入点（《AI生成合成内容标识办法》）。

## 7. 合规改造差异（原版有、小程序刻意不还原）

> 依据 `CLAUDE.md` v2 红线（宠物本体数值系统 = 游戏判定 = 项目死刑）。
> **视觉验收时，以下差异为预期内，不算还原失误。** 完整对照见 `（内部文档，未随快照提供）`。

| H5 原版有 | 小程序版（去数值化） | 原因 |
|-----------|--------------------|------|
| 心情 95 + 进度条 | 情绪词「开朗」，无分数/无条 | 宠物本体数值系统 |
| 亲密 100 + 进度条 | 改为性格人设卡（ISFP·阳光艺术家），无分数 | 亲密度=绝对禁区 |
| 🔥连续互动 N 天 + 🎁奖励待领取 | 「☀️今天也来陪 TA 了」，无计数/无奖励 | 签到/积分/奖励 |
| （访客页）今天心情 98 / 被收藏 12 次 | 冻结屏，解冻时改情绪词/去计数 | 同上（登记在对照表「解冻时必改」） |

**原则**：宠物本体一律不出现可累积/可比较的分数、等级、天数、奖励进度。情绪/性格用**词**不用**数**。
