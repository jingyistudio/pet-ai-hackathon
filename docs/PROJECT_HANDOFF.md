# 宠小传（Moodmold）项目交接报告

核查日期：2026-12-05（北京时间）。
核查对象：`code/` 目录里的代码快照，只读，没有改动任何文件。
版本信息：快照，无提交历史，无分支名，无提交号。代码里写的后端版本标记是 `v143-nfc-scheme-1123`（`code/server.js` 的 `APP_VERSION`）。线上跑的是哪一版：线上版本未核实。
未提交或未跟踪文件：不适用（快照没有 git 历史）。
参考线索：`docs/01-产品现状.md`、`docs/02-技术架构.md` 是团队写的，我没有直接采信，用到的结论都回代码核过。核出不一致的地方列在最后一节「对 01、02 号文档的更正」。

本文里的路径除特别说明外，都相对 `code/`。

## 0. 先读这个：快照里少了什么

这份快照做过裁剪。下面这些在快照里不存在，本报告不猜它们长什么样，统一标「快照中已移除」。

| 被移除的部分 | 对其余代码的影响 |
|---|---|
| 运营后台：`api/admin/`、`miniprogram/pkg-admin/`、`pkg-shop/order-admin/`（数据看板、建档录入台、审核、出牌出码）| 标记：『快照中已移除』。路由表里没有 `/api/admin/*`。制牌（`lib/pet-tag.js` 的 `mintTags`）和发领取码在 `api/`、`lib/` 里已无调用方，只有测试脚本在用。要做演示用的牌或领取码，需要自己写脚本调这些函数 |
| 订单与支付接口：`api/orders/` | 标记：『快照中已移除』。`lib/orders.js`、`lib/payments.js`、`lib/order-handlers.js` 等代码还在，但没有接口入口。小程序里 `pages/shop`、`pages/cart`、`pages/order`、`pages/address`、`pages/my-orders`、`pages/pay-result`、`pkg-shop/order-detail` 页面还在，进去下单会请求失败。`api/cron/send-reminders.js` 和 `api/cron/expire-deposits.js` 里仍有对订单、支付代码的调用，在这份快照里没有意义 |
| 内部文档、历史、素材：`docs/`、`archive/`、`CLAUDE.md`、`AGENTS.md`、`media/`、`assets/` 等 | `/media/` 路径返回 404，官方示例宠物的动图缺失 |
| 约 40 个引用被删内容的测试脚本 | 剩 105 个测试脚本，其中 94 个在本机通过，失败的见第 5 节 |

另外，`api/nfc/admin.js`、`api/feedback/admin.js`、`api/posts/admin.js` 三个带「管理」字样的接口文件还留在路由表里，靠 `lib/admin-auth.js` 的管理员凭据拦着。它们的前端管理页已经被移除，本报告不展开。

## 1. 五分钟看懂产品

### 1.1 一句话

宠小传是一个微信小程序。养宠的人上传宠物照片，得到一个宠物形象和一段会动的待机动画，做成这只宠物的数字名片和个人主页；主人还能在上面记录疫苗、驱虫、体重，让家人一起记，向 AI 助手提问。

### 1.2 谁用、为什么用

| 角色 | 遇到的事 | 产品给什么 |
|---|---|---|
| 主人 | 想给宠物留一份好看、能分享的名片，又想把疫苗驱虫这些琐事管起来 | 名片和主页、健康记录、到期提醒、AI 问答 |
| 家人 | 家里几个人轮流照顾同一只宠物，容易漏喂、重复喂、不知道疫苗哪天到期 | 申请加入、一起记录、今天谁做了什么的打卡板 |
| 访客 | 朋友或路人扫到宠物的牌或链接 | 看一张公开名片；扫的是实体牌时，还能联系到主人 |
| 临时照看的人 | 主人出远门，把宠物托给朋友或寄养店 | 不用登录的限时照护卡，上面是怎么喂、怎么安抚、医院是哪家 |

### 1.3 三个典型场景

**场景一：朋友扫牌，认识这只宠物，必要时联系主人**

1. 谁遇到什么：小林给自家的狗挂了一块不锈钢牌，牌上印着二维码。她的朋友在公园遇到这只狗，想认识一下，或者想让主人知道它在这儿。
2. 他做了什么：朋友用手机相机或微信扫一下牌上的码。
3. 产品怎么回应：打开这只狗的公开名片，有形象、性格、简介。如果扫的是真实的牌，页面还多一个「联系主人」按钮，页面上只显示打码后的号码。如果只是看到别人转发的链接，没有这个按钮。
4. 结果：朋友认识了这只狗，需要时能一键联系到主人；主人在小程序里收到一条「有人扫了 TA 的牌」的消息。

**场景二：全家一起记，谁也不漏**

1. 谁遇到什么：小林和妈妈都喂狗，上周狗重复吃了两顿，疫苗也不知道哪天到期。
2. 她做了什么：小林在小程序里生成一张邀请，发给妈妈。妈妈点开，起个称呼「妈妈」，发申请。小林在家人管理页点同意。之后妈妈每次喂完点一下「喂了」，或者记一笔体重。
3. 产品怎么回应：妈妈能看到狗的完整健康档案和日常，但看不到小林的开销、私密日记、手机号。妈妈每打一次卡，小林和其他家人在问候页收到一条消息。
4. 结果：全家都知道今天谁做了什么，疫苗快到期时有人提醒。

**场景三：疫苗快到期，收到提醒；以及把宠物交给新主人**

1. 谁遇到什么：小林记了狗的疫苗，并写了下次日期。
2. 她做了什么：什么也不用做。到期前三天，系统每天晚上检查一遍。
3. 产品怎么回应：在小程序站内生成一条提醒，如果她之前授权过订阅消息，还会推一条微信通知。没授权就只有站内那条。
4. 结果：她看到「疫苗要到时间了」。如果她以后要送养这只狗，可以发起「交给新主人」，对方点开邀请接下，就能当场完成交接；日记、开销这些主人私域内容不会跟着走。

### 1.4 谁付钱、收费规则

- 实体牌（不锈钢牌，印二维码，没有芯片）和周边在小程序商店里卖。订单支付的接口在快照中已移除，价格以代码里的 `miniprogram/utils/products.js` 为准，本文不引用。
- 生成形象和会动版有次数额度（`lib/quota.js`），内测码决定档位，示例码是占位值。
- 家人名额：默认一只宠物最多 5 位家人；打开环境变量 `FAMILY_FREE_LIMIT=1` 后固定 2 位（`lib/pet-members.js` 的 `familyCap`）。
- 团队对渠道、定价的口径：团队已有记录在 `docs/01-产品现状.md`，我没有逐条核；代码里能看到的收费规则就是上面三条。

### 1.5 当前交付边界

| 能用（代码有，本地测试验证过的部分另标） | 代码在但默认关或要开关 | 没做 |
|---|---|---|
| 照片出形象、会动版；名片和访客页；扫牌访客页；家人一起养和打卡；健康记录；成长和到期提醒（站内）；品种养护小档案；AI 助手；照护卡 | 宠物第一人称对话（要 `PET_VOICE_ENABLED=true`）；交给新主人（要 `PET_TRANSFER_ENABLED=true`）；社交广场（`SOCIAL_LAUNCHED`、`SOCIAL_UI_ENABLED`）；周边效果图自动生成（`MERCH_MOCKUP_ENABLED=false`）；衣橱演示（`CLOTHING_DEMO_ENABLED=false`）| 天气触发提醒没接线；公共数据接入；跨宠物的汇总分析；NFC 芯片牌（后端生成接口在，芯片写码在快照里看不到）|

## 2. 系统架构与技术选型

### 2.1 架构图

```mermaid
flowchart LR
  subgraph 用户端
    MP[微信小程序<br/>miniprogram/ 原生框架]
    Cam[手机相机或微信扫牌<br/>二维码 /t/牌号]
  end
  subgraph 服务端_Node
    S[server.js<br/>node:http 自写路由<br/>STATIC_ROUTES 70 个接口文件]
    API[api/*.js 接口]
    LIB[lib/*.js 业务逻辑]
    GATE[来源闸 source-gate<br/>公网白名单 public-surface]
  end
  subgraph 数据存储
    PG[(Postgres<br/>lib/db.js 首个请求懒建表)]
    COS[(对象存储<br/>lib/storage)]
  end
  subgraph 第三方
    ARK[火山方舟<br/>豆包文本和识图 / Seedream 出图 / Seedance 出视频]
    WX[微信开放接口<br/>内容安全 / 订阅消息 / URL Link / 小程序码]
    REMBG[抠图服务<br/>deploy/birefnet Python]
    VID[会动视频加工服务<br/>tools/pet-video-pipeline]
  end
  subgraph 异步任务
    CRON[定时触发器 GET<br/>/api/cron/send-reminders<br/>/api/cron/settle-skills]
    POLL[出图出视频任务<br/>返回 taskId 前端轮询]
  end
  MP -->|wx.cloud.callContainer<br/>微信注入 x-wx-openid| GATE
  Cam -->|HTTP GET /t/:tagId| GATE
  GATE --> S --> API --> LIB
  LIB --> PG
  LIB --> COS
  LIB --> ARK
  LIB --> WX
  LIB --> REMBG
  LIB --> VID
  CRON -->|CRON_KEY 校验| S
  API --> POLL
  Cam -.->|302 跳回小程序| MP
```

一段话解释：小程序用微信的 `callContainer` 把请求送进云托管上的一个 Node 容器，微信会在链路上附带用户的 `openid`，后端拿它当用户身份。容器里没有框架，`server.js` 自己用 `node:http` 起服务，把 `api/` 下每个文件当一个接口；业务逻辑在 `lib/`；数据存 Postgres，图片视频存对象存储；出图、出视频、识图、文本都走火山方舟；内容安全、订阅消息、扫牌跳转走微信开放接口；抠图和会动视频由两个独立服务加工。提醒由平台的定时触发器按天调一个带钥匙的 GET 接口驱动。手机相机扫牌上的二维码时，服务端会生成一个短效的小程序链接，再 302 跳进小程序。

### 2.2 代码地图

```
code/
  server.js              后端入口：STATIC_ROUTES 精确路由、DYNAMIC_ROUTES（/api/pets/:petId、/n/:token、/t/:tagId）、/healthz、/media/
  api/                   接口，一个文件一个 handler；子目录 pet/ pets/ genai/ tag/ nfc/ posts/ cron/ me/ media/ ...
  lib/                   业务逻辑；db.js 建表连库；auth.js 身份；pet-access.js 角色判断；pet-members.js 家人；
                         pet-tag.js 牌；pet-contact.js 联系主人的门控；reminders.js 提醒引擎；pet-facts.js 档案事实块；
                         ark-text.js 文本模型出口；genai/ 出图；kb/ 养宠词条；breed-care/ 品种养护表
  sql/init.sql           只有 17 张表，已落后，不要当建表依据
  miniprogram/           小程序：app.json 登记页面；pages/ 主包 42 页；pkg-shop pkg-social pkg-closet 分包；
                         utils/request.js 唯一请求出口；utils/api.js 业务接口封装；utils/config.js 切本地或云托管
  scripts/               test-*.mjs 105 个；smoke-boot.mjs 自检；_pglite-loader.mjs 内存库加载器
  tools/                 出图和视频的离线工具
  deploy/birefnet/       抠图服务
  Dockerfile             容器后端（Node 20）；Dockerfile.petvideo 视频加工服务
```

| 子应用 | 启动 | 配置 | 测试 |
|---|---|---|---|
| 后端容器 | `node server.js` | 环境变量，名单见 `.env.cloud.example`；数据库驱动 `DB_DRIVER` | `node scripts/smoke-boot.mjs`；`node scripts/test-*.mjs` |
| 小程序 | 微信开发者工具打开 `miniprogram/` | `miniprogram/utils/config.js`、`project.config.json`（appid 是占位 `touristappid`）、`utils/build-flags.js` | `scripts/test-*front*.mjs` 这类读源码的断言 |
| 抠图服务 | `deploy/birefnet/server.py` | `deploy/birefnet/Dockerfile` | 本次未运行 |
| 视频加工服务 | `tools/pet-video-pipeline/` | `Dockerfile.petvideo` | 本次未运行 |

### 2.3 技术选型表

| 技术 | 用途 | 版本依据 | 取舍或理由 | 证据路径 |
|---|---|---|---|---|
| Node ESM，自写 `node:http` 路由 | 后端 | Dockerfile 用 `node:20-bookworm-slim`；本次在 Node 22.19.0 上跑通。`package.json` 没写 `engines` | 零框架，一个文件一个 handler，兼容早期 Vercel 风格；代价是方法分流、预检都在各 handler 自己写 | `Dockerfile`、`server.js` |
| 微信小程序，原生框架 | 前端 | 基础库 `libVersion` 3.4.0（`project.config.json`）；没有 Taro、uni-app 之类 | 原生，直接用微信能力 | `miniprogram/project.config.json`、`miniprogram/app.json` |
| 微信云托管 `callContainer` | 小程序到后端的通道，免合法域名，自带 openid | 无版本号 | 免备案域名；单次请求要在约 15 秒内回，base64 请求体别超约 100KB | `miniprogram/utils/request.js`、`utils/config.js` |
| Postgres | 主存储 | 无锁定版本；建表用到 `gen_random_uuid`，需 13 以上（来自 `lib/db.js`） | 默认驱动是 `@vercel/postgres`（底层连 Neon），本机标准 Postgres 要设 `DB_DRIVER=pg` 并另装 `pg@8.21.0`（Dockerfile 里装的，`package.json` 里没有） | `lib/db.js`、`Dockerfile` |
| `@vercel/postgres` | 默认数据库驱动 | 声明 `^0.10.0`，锁定 0.10.0 | 已被官方标为弃用；本机用不上 | `package.json`、`package-lock.json` |
| `@electric-sql/pglite` | 测试用内存库 | 声明 `^0.5.8`，锁定 0.5.8 | 测试不用装 Postgres | `scripts/_pglite-loader.mjs` |
| `sharp` | 图片处理 | 声明 `^0.34.5`，锁定 0.34.5 | 需匹配平台的预编译包，Docker 里在 Linux 重新装 | `package.json`、`Dockerfile` |
| `jose`、`nanoid` | 令牌签名；牌号和随机串 | 锁定 5.10.0、5.1.11 | `nanoid(24)` 当牌号，猜不出来 | `lib/auth.js`、`lib/pet-tag.js` |
| 腾讯云 COS | 对象存储 | `cos-nodejs-sdk-v5@2.15.4`（Dockerfile 里装的，不在 `package.json`）| 本机用 `STORAGE_PROVIDER=local`，但 `server.js` 只对外提供 `/media/`，本机看不到生成图 | `Dockerfile`、`lib/storage/` |
| 火山方舟：豆包文本 | 助手、小传、提醒招呼 | 默认主模型 `doubao-seed-2-0-lite-260428`，备用 `doubao-seed-2-0-mini-260428`（代码默认值，线上实际用的未核实）| 一次调用总预算默认 9 秒；关掉深度思考；没有工具调用和流式 | `lib/ark-text.js` |
| 火山方舟：Seedream 出图 | 宠物形象 | 默认 `doubao-seedream-5-5-261028`，兜底 `doubao-seedream-5-0-flash-260915` | 每次花钱，有额度闸 | `lib/genai/provider.js`、`lib/quota.js` |
| 火山方舟：Seedance 出视频 | 会动版 | 默认含 `doubao-seedance-1-5-pro-251215`、`doubao-seedance-2-0-*-2601*`、`-2606*` 多档，按环境变量选 | 异步，前端轮询 | `lib/genai/provider.js` |
| 豆包识图 | 判断上传的是不是宠物 | 默认 `doubao-seed-2-0-mini-260428` | 公开主页上不能出现人脸，所以出图前过一道 | `lib/genai/provider.js`、`lib/pet-photo-gate.js` |
| 微信订阅消息（一次性订阅） | 提醒推送 | 无版本 | 用户每授权一次才能发一条；43101 表示用户没授权或额度用完 | `lib/wx-subscribe.js`、`lib/reminder-push.js` |
| 微信内容安全 | 文本和图片审核 | 无版本 | 审核没通过一律不展示 | `lib/wechat-sec.js`、`lib/moderation.js` |
| BiRefNet 抠图（独立 Python 服务） | 出透明底形象 | 以 `deploy/birefnet/requirements.txt` 为准，本次未装 | 独立容器 | `deploy/birefnet/` |
| 动画 | 会动名片 | 不是 Lottie 或前端动画库，是后端生成的 webp 或 gif，前端按平台选 | iOS 用 webp，安卓用 gif | `api/pet/public.js`（`idleWebp`、`idleGif`）、`miniprogram/utils/clip-player.js` |
| 支付 | 下单付款 | 微信支付 V3、支付宝（`lib/payments.js`、`lib/wxpay-h5.js`、`lib/alipay-wap.js`）| 接口在快照中已移除，代码是否可用未核实 | 『快照中已移除』 |
| 硬件 | 实体牌 | 不锈钢牌，印二维码，没有电子元件；NFC 方案只有后端生成链接的代码 | 一机一码的 scheme 生成见 `lib/nfc-scheme.js`，写芯片在快照里没有 | `lib/nfc-scheme.js`、`api/nfc/scheme.js` |

## 3. 全模块功能地图

### 3.1 总表

状态的含义：「已运行验证」指本次在本机跑通了对应的测试脚本（用内存库，不碰网络）；「源码已实现、未运行验证」指代码在，但没有跑到。

| 模块 | 给谁用、解决什么问题 | 用户入口或触发条件 | 主要代码位置 | 实现状态 | 验证方式 |
|---|---|---|---|---|---|
| 身份与来源闸 | 识别是谁；挡掉伪造的 openid | 所有请求 | `lib/auth.js`、`lib/source-gate.js`、`lib/public-surface.js` | 已运行验证（来源闸测试通过）| `scripts/test-security-source-gate.mjs` |
| 创建宠物与出形象 | 主人把照片变成宠物形象 | 小程序「创建」页 | `pages/create`、`pages/candidate`、`api/genai/validate.js`、`image.js`、`task.js`、`api/pets/index.js`、`lib/genai/` | 部分：占位出图路径能跑；真实出图要方舟 key | `test-image-ladder.mjs`、`test-create-flow-front.mjs`（通过）；真实出图未验证 |
| 会动版与本领动作 | 生成待机动画、本领动作片 | 宠物主页 | `api/genai/video.js`、`skill.js`、`lib/skill-anim.js`、`tools/pet-video-pipeline/` | 部分：定时结账和判定逻辑有测试，部分用例失败（见 5.3）| `test-pet-skills*.mjs`、`test-skill-*.mjs` |
| 宠物档案 | 读写宠物资料 | `pages/petinfo`、`pages/card-edit` | `api/pets/index.js`、`api/pets/[petId].js`、`lib/pets.js`、`lib/pet-profile.js` | 已运行验证 | `test-profile-guard*.mjs`、`test-profile-back-0919.mjs` |
| 名片与访客页 | 访客看公开名片 | 扫牌、点链接；`pages/visitor` | `api/pet/public.js`、`lib/pet-contact.js`、`lib/pet-media.js` | 已运行验证 | `test-public-tagged.mjs`、`test-security-pet-contact.mjs` |
| 牌扫码与绑定 | 牌绑到宠物；扫牌打开访客页；联系主人 | 手机相机或微信扫牌上的码 | `api/tag/landing.js`、`api/tag/index.js`、`lib/pet-tag.js`、`lib/tag-scan-echo.js`、`pages/claim`、`pages/tags` | 已运行验证（服务端逻辑）；微信跳转和消息推送未验证 | `test-claim-and-tag.mjs`、`test-tag-landing-fastjump-1111.mjs`、`test-tag-scan-track.mjs` |
| 访客向主人留地点说明 | 路过的人告诉主人在哪见到 TA | 访客页，需单独同意 | `api/pet/sighting.js`（逻辑在 `lib/pet-sighting.js`）| 源码已实现，本次未专项验证 | 无专项测试脚本 |
| 领取卡认领 | 凭领取码把预建的宠物认领到自己名下 | `pages/claim` 输码 | `api/pet/claim.js`、`lib/claim-card.js`、`lib/claim-code.js` | 认领端已运行验证；发码端『快照中已移除』| `test-claim-and-tag.mjs` |
| 家人一起养 | 家人申请、主人同意、家人看和记 | 邀请链接或扫牌；`pages/family-join`、`family-manage` | `api/pet/family.js`、`lib/pet-members.js`、`lib/pet-access.js` | 已运行验证 | `test-family-members.mjs`、`test-family-access.mjs`、`test-family-slots.mjs` |
| 家人打卡 | 今天谁喂了、谁遛了 | `pkg-social/checkin-week`、首页 | `api/pet/checkin.js`、`lib/pet-checkins.js` | 已运行验证 | `test-pet-checkins.mjs`、`test-checkin-front.mjs` |
| 健康记录 | 疫苗、驱虫、体重、症状按条写 | `pages/petdata` | `api/pet/health.js`、`lib/pet-health-ops.js` | 已运行验证 | `test-health-ops.mjs`、`test-records-health-ops.mjs` |
| 成长与到期提醒 | 站内提醒、微信推送 | 打开提醒页触发结算；每晚定时任务 | `api/pet/reminders.js`、`api/cron/send-reminders.js`、`lib/reminders.js`、`lib/reminder-push.js`、`lib/family-reminders.js` | 站内生成和去重已运行验证；微信送达未验证 | `test-reminders-moment.mjs`、`test-family-reminders.mjs`、`test-reminder-lines.mjs` |
| AI 助手 | 懂档案的问答 | `pkg-social/assistant` | `api/pet/assistant.js`、`lib/pet-facts.js`、`lib/kb/`、`lib/ark-text.js` | 提示词与解析已运行验证；真实模型调用未验证 | `test-assistant-chat.mjs`、`test-assistant-front.mjs` |
| 品种养护小档案 | 36 个品种分阶段养护，带出处 | `pages/breed` | `api/pet/breed-care.js`、`lib/breed-care/`、`lib/breed-care.js` | 已运行验证（580 项断言通过）| `test-breed-care.mjs` |
| 照护卡与寄养 | 给临时照看的人，不用登录 | 主人生成链接或码；`pkg-shop/boarding`、`pages/care` | `api/pet/boarding.js`、`boarding-token.js`、`boarding-assistant.js`、`care-note.js`、`lib/boarding.js` | 已运行验证 | `test-care-front.mjs`、`test-care-note.mjs`、`test-care-ai-exits.mjs` |
| 家人版助手 | 家人问 TA，只给家人档 | `pages/family-ask` | `api/pet/family-assistant.js` | 已运行验证 | `test-family-assistant.mjs` |
| 宠物第一人称对话 | 和 TA 聊聊，默认关 | `pages/voice-profile` | `api/pet/voice.js`、`voice-chat.js`、`memories.js`、`lib/pet-voice.js` | 源码已实现；要 `PET_VOICE_ENABLED=true` | `test-pet-reply.mjs`（部分）|
| 转交新主人 | 送养或交接 | `pkg-shop/transfer` | `api/pet/transfer.js`、`lib/pet-transfer.js` | 已运行验证；要 `PET_TRANSFER_ENABLED=true` | `test-transfer-recipient-gate.mjs`、`test-transfer-invite-front.mjs` |
| 日记与时间线 | 私密日记、近况小结 | `pages/daily`、`pages/pet-daily` | `api/logs.js`、`logs-summary.js`、`logs/publish.js`、`lib/` 下相关 | 已运行验证 | `test-daily-front.mjs` |
| 社交广场 | 公开动态、点赞评论、附近、关注、名片夹 | `pkg-social`、`pages/feed`、`pages/cardcase` | `api/posts/*`、`api/social/inbox.js`、`api/nearby/`、`api/follows/`、`api/collections/`、`lib/social.js` | 部分：代码在，对正式版受 `SOCIAL_LAUNCHED` 等开关限制 | `test-social-*.mjs`、`test-post-*.mjs` |
| 内容安全与审核 | 图片文本先放后审，违规隐藏 | 所有用户内容入口 | `lib/wechat-sec.js`、`lib/moderation.js`、`api/wechat/sec-callback.js`、`api/media/check.js` | 部分：回调通路依赖微信，未验证 | `test-moderation-fail-open.mjs`、`test-sec-timeout.mjs` |
| 商店与订单支付 | 买牌买周边 | `pages/shop`、`pages/cart` | 页面在；`api/orders/` | 『快照中已移除』（接口缺失，页面下单会失败）| 无 |
| 运营后台与录入台 | 运营看数据、替他人预建宠物档案、出牌出码 | 管理员号 | `api/admin/`、`pkg-admin/` | 『快照中已移除』| 无 |
| 账号与合规 | 注销、同意记录、反馈、意向登记、内测码 | `pages/account`、`pages/feedback`、`pages/beta` | `api/account/`、`api/feedback/index.js`、`api/merch/interest.js`、`api/beta/redeem.js`、`lib/consent.js`、`lib/quota.js` | 部分已验证 | `test-feedback.mjs`、`test-beta-redeem-tier.mjs` |
| 埋点与运行统计 | 漏斗和健康观察 | 自动 | `api/events/index.js`、`/healthz` | 已运行验证（事件白名单）| `test-events-allowlist.mjs`、`smoke-boot.mjs` |
| 衣橱演示 | 给合作方看的穿搭演示，默认关 | `pkg-closet` | `pkg-closet/*`、`utils/clothing.js` | 演示或占位 | `test-clothing-demo.mjs` |
| 天气触发提醒 | 按天气给提醒 | 无入口 | `lib/reminders.js` 的 `weatherReminder` | 部分实现：引擎有，没接线 | `test-reminders-engine.mjs` 里有引擎用例 |
| 公共数据接入 | 比赛要加的 | 无 | 代码中没有 | 仅规划（团队文档里提到，代码里不存在）| 无 |

### 3.2 对照与缺口

- 路由对照：`server.js` 的 `STATIC_ROUTES` 共 71 条精确路由，指向 70 个不同的接口文件（有两条路径共用同一个文件），另有 3 条动态路由（`/api/pets/:petId`、`/n/:token`、`/t/:tagId`）。`scripts/smoke-boot.mjs` 实跑：70 个接口文件全部加载成功。
- 主要页面对照：`app.json` 主包 42 页，加 `pkg-shop` 6 页、`pkg-social` 7 页、`pkg-closet` 4 页，上表里都能找到归属。商店相关 7 页因接口缺失处于失效状态。
- 设计稿提到而代码找不到的：公共数据接入、跨宠物汇总分析。
- 有开关控制、容易被误认为已上线的：见第 6.2 节。

### 3.3 核心模块展开

**牌扫码与访客页**
- 输入：牌上二维码里的 `https://<域名>/t/<tagId>`。
- 输出：微信里直接打开小程序；浏览器或相机则服务端生成 1 天有效的小程序链接并 302 跳转。
- 状态：牌有三种，未绑定、已绑定、已停用（`lib/pet-tag.js` 的 `UNBOUND`、`BOUND`、`LOST` 常量）。
- 权限：未绑定的牌不返回任何宠物信息；已停用的牌只回一句「该身份牌已停用」；绑定牌必须属于自己的、已被领取的宠物（SQL 里有结构性兜底）。
- 数据落点：`pet_tags`；扫牌记录写 `events` 表（`tag_scan_server`、`tag_landing_route`）；通知写 `social_notifications`。
- 异常：牌不存在返回 404 文案页；每牌每分钟超 30 次返回「扫得太频繁了」；微信内置浏览器打开会提示用相机扫。

**家人一起养**
- 状态机：申请 `pending` → 同意 `active`，或拒绝、过期、撤回。申请 72 小时没人理自动过期；被拒后 24 小时不能再发；可「拒绝并不再接收」。
- 名额：一只最多 5 位家人（唯一索引保证，不靠先数后插）；开 `FAMILY_FREE_LIMIT=1` 后为 2 位。
- 急停：`PET_FAMILY_ENABLED=false` 关掉整条流程。
- 家人能做的、不能做的：见 4.2 的表。

**提醒**：见 4.3。

## 4. 核心流程、数据和接口

### 4.1 流程一：挂牌扫码（访客页和联系主人）

**参与者**：访客（可能没登录）、主人、小程序、服务端。

| 步骤 | 谁操作 | 哪段代码处理 | 数据怎么变 | 谁看到结果 |
|---|---|---|---|---|
| 1 | 访客用相机扫牌上的码 | `GET /t/:tagId` → `api/tag/landing.js` 的 `handler` | 校验限频；`getTag` 查牌；牌绑着在世的宠物就生成直达访客页的短效链接，否则生成认领页链接；写一条 `tag_landing_route` 事件（只含牌号和路线，不含人）| 访客手机被 302 到小程序 |
| 2 | 访客的小程序打开访客页 | `pages/visitor/visitor.js` 调 `GET /api/pet/public?petId=…&from=nfc&tag=…`（`api/pet/public.js`）| 服务端用 `resolveTag` 核对「这块牌绑的就是这一只」，核对通过才把 `viaTag` 置真；牌号对不上一律静默当没带牌 | 访客看到公开名片 |
| 3 | 同一次请求里 | `resolveContactExposure`（`lib/pet-contact.js`）| 有牌凭据、主人没关扫牌拨号、主人信息里有号码，才返回 `tagContact`（含 `masked` 打码号和 `phone` 真号，真号只喂给拨号动作）| 持牌访客看到「联系主人」按钮 |
| 4 | 访客已登录且不是主人 | `noteServerTagScan`（`lib/tag-scan-echo.js`）| 同一人同一只一天只记一次，写 `events` 和 `social_notifications`；按只限频，默认 30 分钟最多推一条微信 | 主人在问候页看到「有人扫了 TA」，有订阅额度时收到微信通知 |
| 5（可选）| 访客留一条见到 TA 的地点说明 | `POST /api/pet/sighting`（`api/pet/sighting.js`）| 需先单独同意并记录；只返回 `{ok:true}`，不回主人的任何信息 | 主人在自己的页面看最近几条，保留天数见 `RETAIN_DAYS` |

**陌生人与家人各看到什么**

| 信息 | 拿分享链接的路人 | 扫实体牌的访客 | 家人 | 主人 |
|---|---|---|---|---|
| 名字、形象、简介、性格、日常、本领 | 能（形象图须过内容安全）| 能 | 能 | 能 |
| 主人联系方式 | 不能 | 页面显示打码号；接口响应里带真号供拨号 | 不能 | 能 |
| 主人手动开启公开联系模式后的联系方式 | 能（任何拿到链接的人）| 能 | 不适用 | 能 |
| 完整健康档案 | 不能 | 不能 | 能 | 能 |
| 开销、遛弯计数、私密日记、订单、牌设置 | 不能 | 不能 | 不能 | 能 |
| 被管理员隐藏的宠物 | 当作不存在，除非手里有牌，那时只回联系块 | 同左 | 同左 | 能 |

依据：`api/pet/public.js`、`lib/pet-contact.js`、`lib/pet-access.js`（`familyPetView` 白名单）、`scripts/test-public-tagged.mjs`、`scripts/test-security-pet-contact.mjs`。

失败时访客看到什么：牌不存在，一句「这张牌没找到，换一张再试」；限频，「扫得太频繁了」；牌停用，「该身份牌已停用」；链接生成失败，退回认领页，或「请在微信里扫这块牌上的二维码」；宠物是商家预建、还没被领走的，访客页回 404，当作不存在。

### 4.2 流程二：家人共同记录

| 步骤 | 谁操作 | 哪段代码处理 | 数据怎么变 | 谁看到结果 |
|---|---|---|---|---|
| 1 | 主人生成邀请 | `POST /api/pet/family {op:'invite'}` → `createInvite`（`lib/pet-members.js`）| 写 `pet_member_invites`，只存令牌摘要，7 天有效，最多同时 5 张 | 主人拿到链接 |
| 2 | 家人点链接或扫牌，起称呼，发申请 | `{op:'request', invite 或 tagId, label}` → `resolveEntry`、`requestToJoin` | 写 `pet_member_requests`；自定义称呼过内容安全；同一人同时最多 5 张待处理 | 申请人只得到「发出去了」，看不到宠物或主人任何信息；主人收到推送 |
| 3 | 主人同意 | `{op:'approve'}` → `approveRequest` | 一条 CTE 写 `pet_members`，名额由唯一索引卡死 | 家人从此能进 |
| 4 | 家人记一笔健康记录 | `POST /api/pet/health {petId, ops}` → `applyHealthOps(…, {onlyOwn: true})` | 原子写 `pets.profile.health`，每条记下是谁记的；家人只能改自己记的 | 主人和其他家人收到问候页消息，主人另收微信推送 |
| 5 | 家人打卡 | `POST /api/pet/checkin {op:'check', petId, kind}` → `checkIn` | 写 `pet_checkins`；同一人同一件 60 秒内连点算一次 | 全家看到「今天谁做了什么」 |

关键点：
- `lib/pet-access.js` 的 `petRole` 是唯一的角色判断，返回 `owner`、`family` 或 `null`。非成员一律得到「找不到」，不暴露宠物是否存在。
- 家人拿到的宠物视图是白名单（`familyPetView`），以后表里新增字段默认不给家人。
- 家人不能：改名换形象、删宠物、转交、读私密日记、读开销、用主人的 AI 助手（家人有自己的版本）。
- 这些规则的权威清单写在 `lib/pet-access.js` 文件头注释里。

### 4.3 流程三：疫苗到期提醒（三步分别能验证到哪）

| 阶段 | 发生了什么 | 代码 | 本次验证到哪 |
|---|---|---|---|
| 已保存日期 | 疫苗记录写进 `pets.profile.health.vaccines[]`，每条 `{id, name, date, next, note}`，`next` 是下次到期日 | `lib/pet-health-ops.js`、`api/pet/health.js` | 已运行验证：`test-health-ops.mjs`、`test-records-health-ops.mjs` 通过 |
| 已创建任务 | 每晚定时任务扫有生日的宠物，`dueReminders` 算出「3 天内到期或过期 60 天内」的项，同名取日期最新的一条，按去重键 `due:种类:名称:日期` 落进 `pet_reminders` 表；到期提醒的站内文案不走大模型 | `api/cron/send-reminders.js`、`lib/reminders.js` 的 `dueReminders` | 已运行验证：`test-family-reminders.mjs`、`test-reminders-moment.mjs` 通过（用内存库，微信发送被替身替换）|
| 已发出通知 | 调微信订阅消息接口；用户没授权返回 43101，标 `no_sub`，到期日过后 3 天宽限再放弃；一个人一晚最多一条；家人默认也收到期提醒，可自己关 | `lib/reminder-push.js`、`lib/wx-subscribe.js`、`lib/family-reminders.js` | 未验证：测试里发送被替身替换；真实送达需要真实 openid、模板和订阅额度 |

补充：
- 成长提醒（按月龄的里程碑）由主人打开提醒页时懒结算：`GET /api/pet/reminders?petId=`，每次最多新生成 2 条，文案由豆包生成并过内容安全。没有模型 key 时用兜底文案。
- 天气触发：`lib/reminders.js` 的 `pendingReminders` 支持 `ctx.weatherEvent`，但唯一的调用方 `api/pet/reminders.js` 注释写明不传，定时任务里也没有调用，所以天气这条没接线。
- 定时任务的入口是 `GET /api/cron/send-reminders?key=<CRON_KEY>`。没配或配错钥匙一律 403。快照里没有定时触发器的配置，谁来按天调它：未核实。

### 4.4 关键实体及关系

| 实体 | 表 | 关键字段 | 记录归属与可见范围 | 谁写 |
|---|---|---|---|---|
| 用户 | `users`、`user_identities` | `id`、`provider='wx-openid'`、`provider_uid` | 本人 | 首次请求按 openid 自动建 |
| 宠物 | `pets` | `id`(文本)、`owner_id`、`status`(`ready` 或预建态)、`profile`(JSONB)、`image_url`、`idle_webp`、`idle_gif` | 主人读写；家人读白名单；公开接口读脱敏部分 | 主人 |
| 健康记录 | `pets.profile.health` | `vaccines`、`deworming`、`cares`(含 `next`)、`weights` 等 | 主人和家人 | 主人和家人（家人只改自己记的）|
| 牌 | `pet_tags` | `tag_id`、`status`、`pet_id`、`owner_id`、`last_owner_id`、`batch` | 公开解析只回状态 | 制牌方、主人绑定 |
| 家人 | `pet_members`、`pet_member_requests`、`pet_member_invites`、`pet_member_blocks` | `role`、`slot`、`status`、`label` | 主人管理 | 主人同意后写入 |
| 打卡 | `pet_checkins` | `pet_id`、`day`、`kind`、`by_user` | 主人和家人 | 主人和家人 |
| 提醒 | `pet_reminders` | `dedupe_key`、`kind`、`pushed_at`、`push_channel` | 主人 | 定时任务、主人打开提醒页 |
| 日记 | `pet_logs` | `log_date`、`text`、`photos` | 仅主人 | 主人 |
| 交接 | `pet_transfers`、`pet_transfer_audit`、`pet_transfer_assets` | 状态、范围、令牌摘要 | 主人和被邀请方 | 主人发起，对方接下 |
| 照护卡令牌 | `boarding_tokens`、`care_notes` | 限时令牌摘要；照看人记录 | 持令牌者 | 主人发，照看人记 |
| 订单 | `orders`、`payments` | 含收货个人信息 | 『快照中已移除』接口 | 比赛里不要用 |

提示：数据结构以 `lib/db.js` 里的 `ensureSchema()` 为准。库里有一批「首个请求才懒建」的表（提醒、社交、牌商店等），所以空库跑完 `ensureReady` 以后表才会齐。

### 4.5 主要接口（真实路径）

| 方法与路径 | 调用方 | 关键字段 | 失败行为 |
|---|---|---|---|
| `GET /t/:tagId` | 手机相机、浏览器 | 路径里的牌号 | 返回 HTML 提示页，不返回 JSON |
| `GET /api/tag?tag=` | 认领页 | 返回 `state`: `bound`/`unbound`/`inactive` | 400 缺牌号；限流 429 |
| `POST /api/tag {op:'bind'/'unbind'/'release'/'lost', tagId, petId}` | 主人 | 需登录；绑别人的宠物 403；牌已绑 409 | 分档给原因 |
| `GET /api/pet/public?petId=&tag=` | 访客页 | 返回名片字段，持牌时多 `tagContact` | 404 当作不存在；牌凭据无效时静默当没带牌 |
| `POST /api/pet/family {op: invite/request/approve/reject/remove/relabel/leave/prefs…}` | 主人、家人 | 见文件头 | 非成员 404；功能关了 503 |
| `GET/POST /api/pet/checkin` | 主人、家人 | `op: check/remove/undo/kinds`，`kind` | 非成员 404 |
| `POST /api/pet/health {petId, ops}` | 主人、家人 | `ops` 数组，最多 60 条 | 非成员 403/404 |
| `GET/POST /api/pet/reminders` | 主人 | `GET` 结算并返回列表，`POST {action:'read'}` | 非主人 403 |
| `GET /api/cron/send-reminders?key=` | 定时触发器 | 钥匙校验 | 钥匙缺失或错误 403 |
| `POST /api/pet/assistant` | 主人 | `{petId, messages}`，返回 `reply`、`record` | 模型不可用时温柔降级，不报错 |
| `POST /api/pet/transfer {op: create/accept/cancel/complete}` | 主人、接收人 | 开关 `PET_TRANSFER_ENABLED` | 开关没开返回 `{available:false}` |
| `POST /api/pet/claim {code}` | 认领人 | 返回 `petId` | 码错 401；已领 409；锁定 429 |
| `GET /healthz` | 平台探活 | 版本号和各项计数 | 不碰库 |

## 5. 新电脑与新 Session 如何启动和验证

### 5.1 环境

| 项 | 要求 |
|---|---|
| Node | 22（本次实跑 22.19.0）；Dockerfile 用 20。其他版本未验证 |
| 包管理器 | npm，有 `package-lock.json`，用 `npm ci` |
| 数据库 | Postgres 13 以上，只在跑完整后端时需要；跑测试不需要（用内存库 pglite）|
| 微信开发者工具 | 只在看或改小程序界面时需要；要被加为开发者，真机预览要自己的 appid |
| Python | 只在碰抠图和视频加工服务时需要，本次没碰 |

### 5.2 起后端（本机）

```
cd code
npm ci
npm i --no-save pg@8.21.0
export DB_DRIVER=pg DATABASE_URL=postgres://localhost/<库名>
export SOURCE_GATE=off PUBLIC_SURFACE=off STORAGE_PROVIDER=local PORT=8080
node server.js
curl -H 'x-wx-openid: dev-user-1' localhost:8080/api/me
```

说明：
- 不要设 `NODE_ENV=production`，否则会拒绝开发用的签名串（`lib/app-secrets.js`），也不会自动种示例宠物。
- `SOURCE_GATE=off` 很关键：默认档位下，没有微信网关标记的请求不能凭空建新账号（`lib/auth.js` 的 `strict-new` 档），本机 curl 会拿不到身份。
- 本次没有装 Postgres，这五步里的建库、连库、`curl /api/me` 没有实跑。最短复验步骤：装 Postgres、建空库、按上面设置环境变量、`node server.js`、`curl /healthz` 再 `curl -H 'x-wx-openid: dev-user-1' /api/me`，第二条返回 200 即建表成功。
- 不用装库就想验证逻辑：直接跑 `node scripts/test-*.mjs`。
- 别用 `npm run dev`、`dev:api`，那是旧的 Vercel 开发入口。
- 小程序本地联调：把 `miniprogram/utils/config.js` 的 `USE_CLOUD` 改成 `false`、`API_BASE` 指向本机后端，开发者工具里关掉合法域名校验（未实跑）。

### 5.3 环境变量（只列名称，值一律自己填，不要找别人要线上的）

| 名称 | 用途 | 必需吗 | 配置位置 |
|---|---|---|---|
| `DB_DRIVER`、`DATABASE_URL`、`PG_SSL` | 数据库驱动和连接 | 跑完整后端必需 | 环境变量，模板 `.env.cloud.example` |
| `SOURCE_GATE`、`PUBLIC_SURFACE` | 来源闸、公网白名单档位 | 本机建议设 `off` | 同上 |
| `STORAGE_PROVIDER` 及 `STORAGE_COS_*` | 对象存储 | 本机用 `local` | 同上 |
| `ARK_API_KEY`、`ARK_BASE_URL`、`ARK_MODEL_TEXT` 等 | 火山方舟 | 做 AI 功能必需，自己申请 | 同上 |
| `JWT_SECRET`、`CLAIM_CODE_SECRET`、`TOKEN_ENCRYPTION_KEY` | 签名和加密 | 非生产有开发默认值 | 同上 |
| `WECHAT_APP_ID`、`WECHAT_APP_SECRET`、`WECHAT_MSG_*` | 微信开放接口 | 要真发订阅消息或生成链接时才需要 | 同上 |
| `CRON_KEY` | 定时接口钥匙 | 要手动调提醒任务时 | 同上 |
| `PET_VOICE_ENABLED`、`PET_TRANSFER_ENABLED`、`PET_FAMILY_ENABLED`、`FAMILY_FREE_LIMIT`、`BOARDING_AI_ENABLED`、`SOCIAL_LAUNCHED` | 功能开关 | 按需 | 同上 |
| `WECHAT_MCH_ID`、`WECHAT_PAY_*`、`PAYMENT_DEV_MODE` | 支付 | 比赛不需要 | 支付接口『快照中已移除』|
| `SEED_DEMO`、`BETA_CODES` | 示例宠物种子、内测码 | 非必需 | 同上 |

### 5.4 本次实际执行的检查

所有检查都在 `code/` 的一份拷贝上进行（拷到系统临时目录，在那里 `npm ci`），`code/` 本身没有产生 `node_modules` 或任何改动。没有访问任何线上地址，没有设置任何密钥，没有真实通知或支付。装依赖时访问了 npm 镜像源。

| 命令或操作 | 预期结果 | 实际结果 |
|---|---|---|
| `node --check` 逐个检查后端、脚本、工具的 `.js`、`.mjs` | 语法无误 | 387 个文件，0 个失败 |
| `node --check` 逐个检查 `miniprogram/` 下 `.js` | 语法无误 | 124 个文件，0 个失败 |
| `npm ci`（在拷贝里）| 依赖装完 | 装了 257 个包，有弃用警告，无报错 |
| `node scripts/smoke-boot.mjs` | 路由表里的接口文件都能加载，后端能起，`/healthz` 有响应 | 70 个全部加载；服务起来；`/healthz` 版本 `v143-nfc-scheme-1123`；全过 |
| 逐个跑 `scripts/test-*.mjs`（105 个，每个限时 90 秒，全部用内存库，没配任何密钥）| 全过 | 94 个通过，11 个未通过，见下 |

**通过的、和核心流程直接相关的测试**（这些是本报告里「已运行验证」的依据）

| 测试 | 覆盖 | 结果 |
|---|---|---|
| `test-public-tagged.mjs` | 公开名片：家人那份没有主人电话、微信 | 全部通过 |
| `test-security-pet-contact.mjs` | 联系主人的门控 | 52 过 0 挂 |
| `test-claim-and-tag.mjs` | 制牌、绑定、解绑、认领、废牌自愈 | 全部通过 |
| `test-tag-landing-fastjump-1111.mjs`、`test-tag-landing-wechat-hint-1116.mjs`、`test-tag-scan-track.mjs` | 扫牌落页、微信内提示、扫牌记录 | 通过 |
| `test-family-members.mjs`、`test-family-access.mjs`、`test-family-slots.mjs` | 家人申请、同意、权限、名额 | 通过（85 项一类）|
| `test-pet-checkins.mjs`、`test-checkin-front.mjs` | 打卡 | 通过 |
| `test-health-ops.mjs`、`test-records-health-ops.mjs` | 健康记录按条写 | 通过 |
| `test-family-reminders.mjs`、`test-reminders-moment.mjs`、`test-reminder-lines.mjs` | 到期提醒、去重、无票标记 | 通过 |
| `test-transfer-recipient-gate.mjs` | 转交 | 通过 |
| `test-breed-care.mjs` | 品种养护表 | 580 项通过 0 失败 |

**未通过的 11 个，原因分类**

| 测试 | 原因 | 判断 |
|---|---|---|
| `test-reminders-engine.mjs`（1 项：填了生日就只看生日）| 测试写死「今天」是 2026-09-19，但 `lib/reminders.js` 的年龄计算在有生日时用的是真实当前日期（`daysUntil`），不是传入的 `today`，所以随日期推移用例失效 | 测试过期，同时也是一个值得注意的行为：有生日的宠物算年龄不受传入的 `today` 影响 |
| `test-calendar-moments.mjs`（1 项：2027 春节差一天）| 表里 2027-02-06，本机系统农历算出 02-08 | 与运行环境的日历库有关，不影响提醒主链路 |
| `test-email-auth.mjs`、`test-email-merge.mjs` | 要连本机 5501 端口的已启动服务，没起 | 测试依赖外部进程，没验证 |
| `test-page-paths.mjs` | 引用了已被移除的管理页路径 | 快照裁剪所致 |
| `test-pet-clips.mjs` | 断言路由表里有 `/api/admin/species-stats` | 快照裁剪所致 |
| `test-model-trial-1019.mjs`（1 项）| 断言某注释里写着价格，快照脱敏时删了这类注释 | 快照裁剪所致 |
| `test-skill-job.mjs`、`test-skill-spin-input-1019.mjs`、`test-skill-spin-v2-1019.mjs`、`test-skillset-nocv2-1019.mjs` | 依赖本机的图像或视频处理环境（如 cv2、素材文件），或读不到素材 | 环境缺项，未进一步追查；与扫牌、家人、提醒主链路无关 |

**未验证项汇总**：真实微信跳转和订阅消息送达；真实方舟出图出视频出文本；真实 Postgres 上的建表；对象存储；小程序界面在开发者工具中的表现；两个独立加工服务。

## 6. 开发交接与建议终态

### 6.1 当前开发停在哪里

快照没有提交历史，也没有执行板，所以无法从代码确定「刚做完什么、下一步是什么」。能确认的：

- 后端代码里的版本标记是 `v143-nfc-scheme-1123`，最近一类改动集中在 NFC 牌的一机一码链接生成（`lib/nfc-scheme.js`、`api/nfc/scheme.js`）和扫牌落页提速（`api/tag/landing.js` 里 11 月 11 日、16 日的注释）。
- 小程序里 `FAMILY_UI_ENABLED`、`SOCIAL_UI_ENABLED` 是 `true`，`MERCH_MOCKUP_ENABLED`、`CLOTHING_DEMO_ENABLED` 是 `false`（`miniprogram/utils/build-flags.js`）。
- 未提交的改动、负责人指定的下一步：快照里没有，未核实。比赛期间的下一步，以团队 `docs/` 里已有安排为准。

### 6.2 新人容易改错、容易误认为已上线的地方

| 位置 | 容易出的错 |
|---|---|
| `server.js` 的 `STATIC_ROUTES` | 新增接口不登记就是 404 |
| `lib/public-surface.js` | 在小程序里通过 `callContainer` 调用没问题；但如果从浏览器或独立网页直接访问新接口，会被公网白名单 403，要么本机设 `PUBLIC_SURFACE=off`，要么在这个文件里加白名单 |
| `lib/auth.js` | 本机默认档位不允许凭空建新账号，要设 `SOURCE_GATE=off` |
| 代码注释 | 很多注释记录的是某天的决策，会和现状不一致；以代码和测试为准 |
| `sql/init.sql` | 已过期，建表以 `lib/db.js` 的 `ensureSchema()` 为准 |
| `miniprogram/utils/build-flags.js`、`pkg-closet/` | 衣橱演示里的衣服是示意，不是在售功能，别当成已上线 |
| `lib/seed.js` | 非生产环境首个请求自动种示例宠物，别把它当真实用户数据 |
| `api/pet/reminders.js` | 站内提醒列表按宠物记已读，不要给家人放开，否则家人点了主人的未读就没了 |
| `lib/pet-transfer.js` | 开关是 `PET_TRANSFER_ENABLED`，不是白名单；`PET_TRANSFER_ALLOWLIST` 已不再被读取，虽然 `.env.cloud.example` 里还留着 |
| 订单支付相关页面 | 页面在、接口无，别以为能下单 |
| `/api/pet/public` 里的 `tagContact.phone` | 页面显示打码，但接口响应里是真号，只对核过牌的人返回；日志、转发、截图时别把这段响应原样泄露 |
| 年龄计算 | 有生日的宠物，年龄按真实日期算，改 `today` 参数不影响它（见 5.4）|

### 6.3 建议的完整交付版本

以下是作者建议，不是已约定需求；依赖顺序和用户价值排列。

| 目标能力 | 当前差距 | 建议的最小改动 | 完成后如何验收 |
|---|---|---|---|
| 一个能演示的端到端环境 | 快照没有测试环境，没有 Postgres，没有示例牌 | 起本机 Postgres，写一个脚本调 `mintTags`、示例宠物绑牌 | `curl /api/pet/public?petId=…&tag=…` 能拿到名片和 `tagContact` |
| 比赛新能力的数据入口 | 没有读外部数据的模块 | 新增 `lib/public-data.js`（拉取、字段映射、内存缓存）和对应路由 | 新接口返回带来源标注的结构化数据；数据源超时时返回降级结果而不是 500 |
| 把外部数据和宠物档案对上 | `pets.profile.health` 和 `pets.breed` 没有和外部数据对照 | 在 `lib/pet-facts.js` 的 `buildFactBlock` 追加一段「外部事实」 | 助手回答里带出处，且来源能点开核对 |
| Agent 调用 | `arkChat` 是普通对话，没有工具调用和流式；方舟接口是否支持 tools 未核实 | 新建 `api/agent/index.js`，让模型输出 JSON 动作，服务端按白名单执行，限 3 轮 | 一个固定问题能稳定走完「读档案、读外部数据、给答案」三步，失败时返回可读提示 |
| 提醒加天气或外部事件 | `weatherReminder` 有，没接线 | 把外部事件作为 `ctx.weatherEvent` 传给 `pendingReminders` | 写一个带 `weatherEvent` 的单测，站内列表能出现新提醒 |
| 微信送达的实证 | 没有真实送达的证据 | 需要真实 openid 和订阅额度，比赛里不建议做 | 比赛只展示站内提醒 |

### 6.4 下一次开发最值得先做的一项

建议先做「新增一个返回外部数据的接口，并让助手读到它」。

- 第一个要打开的文件：`server.js`（在 `STATIC_ROUTES` 里加一行），然后新建 `lib/public-data.js`。
- 验证用例：不依赖 AI，先写一个 `scripts/test-public-data.mjs` 模仿 `scripts/test-family-reminders.mjs` 的写法（用内存库），断言接口对固定输入返回固定结构；再 `curl` 本机接口。
- 明确完成条件：新接口在本机返回 200 和结构化数据，包含来源字段；数据源不可用时返回 200 加降级说明；`node scripts/smoke-boot.mjs` 仍全过。
- 若负责人已指定别的第一件事，以负责人为准。

## 7. 给新 Session 的启动指令

```
你在宠小传（Moodmold）黑客松队友的仓库里工作。
先读：docs/PROJECT_HANDOFF.md（本报告）；再按需读 docs/01-产品现状.md、docs/02-技术架构.md、docs/03-大赛信息梳理.md。
先确认报告还适用：code/ 是不带历史的快照，看 code/server.js 里的 APP_VERSION 是不是 v143-nfc-scheme-1123，用 ls code/api code/lib 对照报告第 3 节的模块表；如果有出入，先以代码为准并更新报告。
不要改 code/ 下的文件，除非任务明确要求；不要连线上数据库、对象存储、云托管；用示例宠物，不用真实用户数据；不要碰支付、订单、管理后台相关代码。
第一条可执行检查：在拷贝或本机 code/ 下 npm ci 后运行 node scripts/smoke-boot.mjs，期望 70 个接口文件加载成功、/healthz 有响应。
然后做：<填入用户当次给出的任务>。新增接口要在 server.js 的 STATIC_ROUTES 登记；从浏览器直接访问的话要处理 lib/public-surface.js 的白名单。
本仓库没有专用的技能或工作流可调用。
```

## 8. 比赛三天最值得复用的五个入口

下面是新增「公共数据接口」和「Agent 接口」要碰的文件和函数。

| 序号 | 入口 | 文件与符号 | 怎么用 |
|---|---|---|---|
| 1 | 登记新路由 | `server.js` 的 `STATIC_ROUTES` | 加一行 `'/api/xxx': 'api/xxx/index.js'`，不登记就是 404。如果从浏览器直接访问，另要在 `lib/public-surface.js` 加白名单或本机设 `PUBLIC_SURFACE=off` |
| 2 | 接口写法模板 | `api/pet/breed-care.js`（纯查表、不碰库，最简单）；`api/pet/health.js`（要登录、要角色判断）| 照着写 handler：`corsPreflight`、`ensureReady`、`requireAuth`、`json`、`error`（都在 `lib/http.js`、`lib/init.js`、`lib/auth.js`）；公开接口可参考 `api/pet/public.js` 的 `optionalAuth` |
| 3 | 读宠物与权限 | `lib/pets.js` 的 `getPetById`；`lib/pet-access.js` 的 `requirePetAccess`、`familyPetView`；健康档案在 `pet.profile.health`（疫苗到期日在 `vaccines[].next`）| 取档案先走这些函数，别自己拼 SQL；公共数据和档案对照时从这里取品种、年龄、疫苗日期 |
| 4 | 把外部事实交给模型 | `lib/pet-facts.js` 的 `buildFactBlock`；`lib/ark-text.js` 的 `arkChat`（参数 `messages`、`maxTokens`、`deadlineMs`、`tag`，失败返回 `null`）；提示词和解析可参考 `api/pet/assistant.js`，输出清洗用 `lib/ai-reply.js` | 在事实块里追加外部数据；`arkChat` 失败返回 `null`，调用方要自己降级 |
| 5 | Agent 的动作白名单 | `lib/assistant-goto.js` 的 `GOTO`、`GOTO_PROMPT`、`resolveGoto`（模型只能从白名单里选目标页面）；写回档案用 `lib/pet-health-ops.js` 的 `applyHealthOps` | 新建 `api/agent/index.js`：模型输出 JSON 动作，服务端按白名单执行，限 3 轮内；要写回健康记录就走 `applyHealthOps`，别绕开它 |

补充：
- 读公共数据必须经后端转一道，小程序不能直连外站；要小程序直连的外部域名需要配合法域名并备案（来自团队文档，我没有核实）。
- 做 Agent 请自己申请方舟 key，设 `ARK_API_KEY`；没有 key 时 `arkChat` 返回 `null`。
- 示例宠物由 `lib/seed.js` 在非生产环境自动种，演示用它，不用真实用户数据。

## 对 01、02 号文档的更正

下面是我回代码核出的不一致，没有改动 01、02 文件本身。

| 文档 | 原说法 | 代码实际 | 依据 |
|---|---|---|---|
| 02 第 1 节 | `STATIC_ROUTES` 登记了 88 个接口文件，`smoke-boot` 全部能加载 | 本快照里是 71 条路由、70 个接口文件，全部能加载。88 是未裁剪前的数；管理后台和订单接口已移除 | `server.js`；`node scripts/smoke-boot.mjs` 输出「70 个全部加载成功」|
| 02 第 3.2 节、第 4 节 | 新增接口要在 `STATIC_ROUTES` 登记一行就够 | 从小程序走 `callContainer` 调用，登记一行就够；但如果从浏览器或独立网页直接访问，还会被 `lib/public-surface.js` 的公网白名单 403 | `server.js` 头部注释，`lib/public-surface.js` 的 `guardPublicSurface` |
| 02 第 3.2 节 | 本机调试自己带 `x-wx-openid` 头 | 只带头不够，默认档位对没有微信网关标记的请求不允许建新账号，必须设 `SOURCE_GATE=off`（02 的命令里其实有，但文字没强调是必须）| `lib/auth.js` 的 `resolveUser` |
| 01 第二节 | 宠物转交「自 2026-09-28 对所有登录用户开放」| 代码里还有总闸：`PET_TRANSFER_ENABLED` 不为 `true` 时接口返回 `available:false`；是否开着线上未核实 | `lib/pet-transfer.js` 的 `transferFeature` |
| 01 第一节、第三节、02 第 5 节 | 录入台、订单支付、运营后台作为已有功能或相关代码 | 在这份快照里这几块已移除，对应接口不存在 | `ls api/admin api/orders` 均不存在；`code/README.md` |
| 01 开头 | 代码取自 `feature/mp-china`（版本号 v143），线上后台是 v145 | 快照里的 `APP_VERSION` 是 `v143-nfc-scheme-1123`，与 01 的 v143 一致；v145 在本快照里无法核实，快照也不含分支信息 | `server.js` |
| 02 第 4 节「天气或环境触发提醒」 | 唯一调用方是 `api/pet/reminders.js` 且不传 `weatherEvent` | 核实正确；补充一点：定时任务里也没有调用 `weatherReminder`，`lib/reminders.js` 之外没有任何地方传 `weatherEvent` | `grep weatherEvent` 只出现在 `api/pet/reminders.js` 和 `lib/reminders.js` |
| 02 第 3.2 节 | 在 Node 22 上跑自检 | 属实，本次也是 Node 22.19.0；但 Dockerfile 是 Node 20，两者都未在 `package.json` 里声明 | `Dockerfile`；`package.json` 无 `engines` |
| 02 第 5 节 | 代码「去掉了管理员、订单支付」| 属实，补充：`lib/` 里支付和订单的代码仍在，`api/cron/send-reminders.js` 里还调用它们，且 `api/cron/expire-deposits.js` 整个是订单预约金逻辑 | `api/cron/send-reminders.js`、`api/cron/expire-deposits.js` |
| 02 第 3.2 节「`scripts/test-*.mjs` 用内存库跑，未实跑」| 已实跑：105 个里 94 个通过，11 个未通过，原因分类见 5.4；失败的与主链路无关，但其中 `test-reminders-engine.mjs` 揭示了年龄计算不受传入的 `today` 影响 | 本次运行记录 | 第 5.4 节 |
| 01 第二节「提醒」| 「按年龄推成长里程碑，到期提醒」| 核实属实，另外家人也会收到期提醒（默认收，可自己关）| `lib/family-reminders.js`、`api/cron/send-reminders.js` |

## 自检

- 覆盖了哪些子项目：后端 `api/`、`lib/`、`server.js`；小程序 `miniprogram/`（主包和三个分包的页面清单对照了模块表）；测试脚本；部署文件只读了 `Dockerfile`；`deploy/birefnet/`、`tools/pet-video-pipeline/` 只看了目录和说明，没运行。
- 缺口：真实 Postgres 上的完整启动、微信送达、方舟真实调用、小程序界面运行、两个加工服务、`lib/kb/` 词条的逐条内容。
- 「已运行验证」的条目都对应 5.4 里的测试结果。
- 回答三个问题：用户做这件事有什么用，看第 1 节；要改它先打开哪里，看第 3.1 表的「主要代码位置」和第 8 节；怎么证明改动生效，看第 5.4 的测试名和第 6.4 的完成条件。
