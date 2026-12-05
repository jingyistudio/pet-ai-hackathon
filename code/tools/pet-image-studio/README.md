# 工具一 · 图生图 `pet-image-studio`

> 输入宠物照片 → 生成 **软糯发光 3D 卡通形象** → BiRefNet 抠成**透明居中 PNG**。
> 透明 PNG 是下游 **`pet-video-pipeline`(图生视频)** 的输入。

---

## 1. 两条线（按市场分流）

| 线 | 入口 | 模型 | 口令 | 状态 |
|---|---|---|---|---|
| **中国(定稿)** ⭐ | `cli/run.mjs`(默认) | **Seedream 4.5**(火山方舟) | **`lib/prompts/image-cn-v1.md`**(生产正本) | 2026-08-10 个体还原优先版 |
| 海外 | `server.ts` UI / `cli --provider google_gemini` | Gemini(Nano Banana) | `prompts/image-v3.md` | 实验/海外线 |

> 合规红线:**中国小程序用户侧只用 Seedream**(已备案);Gemini/海外模型禁入中国用户侧。

## 2. 中国线定稿流程（`cli/run.mjs`,默认 provider=seedream）

> 🔴 **本流程是线上出图的本地镜像**,必须与 `lib/genai/provider.js` 的 `generateImageCnV1` 逐项一致。
> 分叉了不会报错,只会让"本地试片"给不了线上背书 —— 2026-08-12 就对账修回过三处(双图/漏占位符/旧 vision 问法),
> 本地质量因此低于线上整整两天。改这条线前先读 `（内部文档，未随快照提供）`。

```
照片 ① 豆包 vision 找「记忆点」(1-2 个个体特征;默认【关】=与线上一致,--vision 可开)
     ② 注入三个占位符 {{IDENTITY}} / {{SIGNATURE}} / {{FIX}} 到生产正本口令
        (口令读 lib/prompts/image-cn-v1.md;三个都必须替换,漏一个就会把字面量发给模型)
     ③ Seedream 4.5 【单图·只传宠物照】@2048 纯白底, watermark=true
     ④ BiRefNet(keying/rembg_soft.py)抠图 → 透明居中 PNG
```

要点(均已写进 `lib/prompts/image-cn-v1.md`):**纯白底**(蓝底已废弃,消蓝光染边)、**保真体型**(瘦保持瘦/胖保持胖/长毛保持长毛)、**双眼直视**、**保留原本表情**、**软糯短毛绒**、**完整全身坐姿**。

**不许往回改的三句**(改回去 = 把"不像我家宠物"重新造出来):
❶ **不许再加第二张动物样板图**(`参考/style_ref.png` 是一只有身份的橘白猫,白胸兜/四白袜/橘虎斑会顺图像通道流到目标身上);
❷ 不许再写"头略大/眼睛放大/口鼻简化/对称";❸ 不许把卡通化写回几何层(风格化只准做在质感层)。

每次跑完,`generation-runs/<时间>-.../` 下会留 `_实际发出的口令.txt` = 这一格真正发出去的口令全文(口令文件一直在改,只记路径两周后就对不上账)。

## 3. 目录

```
pet-image-studio/
├── cli/                        # 命令行(中国线定稿主路径)
│   ├── run.mjs                 #   node cli/run.mjs --pet mimi --inputs "咪咪/正面.jpeg"
│   └── providers/{seedream,google_gemini,mock}.mjs
├── keying/
│   ├── rembg_soft.py           # ★ BiRefNet 抠图(定稿,边缘远好于 isnet;需 ~1GB 模型)
│   └── rembg-key.py            #   isnet 旧版(兜底)
├── prompts/                    # ⚠️ 中国线口令【不在这里】,读生产正本 lib/prompts/image-cn-v1.md
│   │                           #   (这里曾有一份同名副本,md5 一样却被另一个提取器读成另一条口令,已删)
│   ├── image-v3.md             #   海外 Gemini 口令
│   └── product-mockup-v1.md    #   周边 mockup
├── server.ts / src/            # 海外 Gemini UI App(实验)
├── .env.example / package.json / vite.config.ts ...
└── .gitignore
```

## 4. 跑起来

```bash
cd tools/pet-image-studio
npm install                         # 含 sharp(图像预处理)
cp .env.example .env                 # 填 ARK_API_KEY + ARK_MODEL_* (火山方舟;只放本地,不提交)
# 中国线定稿(默认,与线上逐项一致):
node cli/run.mjs --pet mimi --inputs "咪咪/正面.jpeg"
# → generation-runs/<时间>-mimi-seedream-image/output/mimi-character_front.png(透明)
#   同目录还有 _白底原图.png(抠图前) + _实际发出的口令.txt(这一格的口令全文)

# 可选开关(默认都不开 = 线上现状):
#   --vision            开豆包身份识别(线上 = 环境变量 GEN_VISION_IDENTITY=1,默认没设)
#   --fix "<中文句子>"   模拟用户点了「哪里还不够像 TA」;线上那六句正本在 api/genai/image.js 的 FIX_CLAUSES
#   --model <模型名>     切 4.5/4.0(4.0 自动降到 1024²)
```

⚠️ **无 mock、每张真实计费**(4.5 @2048 约 ¥0.25/张)。

依赖:
- **Node**:`sharp`(已入 package.json)。
- **Python**:`onnxruntime`、`numpy`、`pillow`、`scipy`(rembg_soft.py 用)。
- **BiRefNet 模型**:`~/.u2net/birefnet-general.onnx`(~1GB)。缺失时 rembg_soft.py 回退 isnet。⚠️ CPU ~24s/张、serverless 跑不动,需云托管/GPU。

> 海外 UI:`npm run dev`(起 server.ts,Gemini,需 `.env.local` 填 `GEMINI_API_KEY`)。

## 5. 产出 → 下游

- **透明居中 PNG**:小程序 `<image>` 直接用;也作 `pet-video-pipeline` 的输入(压蓝底→图生视频)。
- 命名/规格见 `../pet-video-pipeline/OUTPUT_SPEC.md`。

## 6. 安全

- Key **只从 `.env` / `.env.local` 读**;不贴聊天、不写代码/文档;`.env*` 已忽略,不提交。
