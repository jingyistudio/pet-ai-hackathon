# 宠小传（Moodmold）后端 + 小程序：黑客松代码快照

这是「宠小传」微信小程序和 Node 后端的一份**不带提交历史**的代码快照，给黑客松队友在上面接着做。

宠小传是什么：用户上传一张宠物照片，生成宠物形象和会动的版本；主人可以记录疫苗、体重、日常，生成给寄养人看的照护卡，还能让家人一起养、问 AI 助手。

## 重要：只能用示例数据

- 这份快照里没有任何真实用户数据、密钥或线上地址。所有出现的账号、宠物、电话、域名都是示例或占位。
- 开发和演示一律用示例宠物（后端在非生产环境首个请求会自动种几只，见 `lib/seed.js`）。
- 不要把真实用户的照片、电话、微信号、宠物档案放进任何测试或演示里。宠物档案里的主人联系方式属于私域信息。
- 不要连接任何线上数据库、云托管容器或对象存储。需要的外部服务（火山方舟出图、微信云调用）请自己申请测试用的，不要向别人要线上的 key。

## 这份快照去掉了什么，为什么

| 去掉的 | 原因 |
|---|---|
| `api/admin/`、`miniprogram/pkg-admin/`、`pkg-shop/order-admin/` | 运营后台（数据看板、录入台、审核、出码），只有运营方用，且带管理员权限 |
| `api/orders/`（订单和支付接口）、支付和退款相关测试 | 涉及收款，不在比赛范围；`lib/` 里的支付代码因为互相引用还在，但没有接口入口，下单相关页面会请求失败并提示错误，不影响其他功能 |
| `docs/`、`archive/`、`CLAUDE.md`、`AGENTS.md`、`CHANGELOG.md` | 内部文档、决策记录和历史，不适合外传 |
| `media/`、`assets/`、`vap-assets/`、`outputs/` | 大体积图片视频素材，仓库里不带；后端的 `/media/` 路径因此会返回 404，小程序里部分官方宠物动图会缺失 |
| `.env*`、`project.private.config.json`、`.github/`、`.vscode/`、`vercel.json` | 密钥、私有配置和旧的部署配置 |
| 约 40 个依赖已删除内容的测试脚本、一次性运维脚本 | 它们引用了上面被移除的接口、文档或线上数据，留着只会报错 |

另外做了脱敏：源码注释里与内部决策、人名、商家名、价格成本相关的叙述已删除；小程序 appid 换成 `touristappid`；示例域名、云环境 ID、内测码都换成了占位值（内测码现在是 `DEMO2026`、`DEMOVIP` 这类，见 `lib/quota.js`）；隐私政策页里的公司名、邮箱、备案号换成了占位文字。

## 本机起后端（5 步）

前提：Node 22（自检时用的版本）；Postgres 13 以上（建表用了 `gen_random_uuid`）。

```
npm ci
npm i --no-save pg@8.21.0            # 本机标准 Postgres 要用 pg 驱动，package.json 里没有它
createdb moodmold_dev
export DB_DRIVER=pg DATABASE_URL=postgres://localhost/moodmold_dev
export SOURCE_GATE=off PUBLIC_SURFACE=off STORAGE_PROVIDER=local PORT=8080
node server.js
curl -H 'x-wx-openid: dev-user-1' localhost:8080/api/me
```

核实情况：

- 已实跑：`node scripts/smoke-boot.mjs`（不连库，只检查路由表里的接口文件都能加载、后端能起来、`/healthz` 有响应）在这份快照上通过。
- 已实跑：`npm ci` 能装完依赖；几份不依赖数据库的测试（`node scripts/test-security-secrets.mjs` 等）通过。
- 已实跑：`npm i --no-save pg@8.21.0` 能装；用 `DB_DRIVER=pg` 和上面的环境变量执行 `node server.js` 能起来，`/healthz` 正常返回。
- **未实跑**：`createdb`、真正连上本机 Postgres 建表、`curl /api/me` 拿到数据。整理快照的机器上没有 Postgres，没有库时 `/api/me` 返回 500 是预期的。这几步是按代码推断的，第一次跑如果报错请以 `lib/db.js` 为准。

注意：

- 默认数据库驱动是 Neon 专用的，连不上普通 Postgres，所以必须设 `DB_DRIVER=pg`。
- 不要设 `NODE_ENV=production`，否则会拒绝使用开发用的签名串（`lib/app-secrets.js`）。
- 没有火山方舟 key 时：出图走占位，文本接口返回空并降级（`lib/genai/provider.js`、`lib/ark-text.js`）。做 AI 功能请自己申请方舟 key。
- 本地存储的图片不会被 `server.js` 对外提供（它只服务 `/media/`），本机看不到生成图，这是已知局限。
- 不想装 Postgres 也能验逻辑：`scripts/test-*.mjs` 多数用内存库 pglite 跑（`scripts/_pglite-loader.mjs`），例如 `node scripts/test-feedback.mjs`。
- 环境变量名清单见 `.env.cloud.example`（只有名字和占位值）。
- 别用 `npm run dev`，那是旧的 Vercel 开发入口，现在的后端是 `node server.js`。
- 小程序前端要用微信开发者工具；真机调试要有自己的小程序 appid 并被加为开发者。不改前端的话，可以写独立网页调同一批接口。小程序里 `miniprogram/utils/config.js` 把 `USE_CLOUD` 改成 `false`、`API_BASE` 指向本机后端，可以本地联调（开发者工具里关掉「校验合法域名」）。

## 仓库地图

```
server.js            后端入口：node:http 服务器，STATIC_ROUTES 路由表（路径 → api/ 下的文件）
                     新增接口必须在 STATIC_ROUTES 里登记一行，否则 404
api/                 接口 handler，按功能分目录（pet、pets、posts、genai、me、social、tag、nfc ...）
lib/                 业务逻辑：db.js 数据库与建表、genai/ 出图与视频、quota.js 额度、
                     reminders.js 提醒引擎、pet-facts.js 宠物事实、kb/ 与 breed-care/ 养护知识库、
                     wechat-sec.js 内容安全、storage/ 对象存储抽象
miniprogram/         微信小程序前端：pages/ 主包页面，pkg-shop、pkg-social、pkg-closet 分包，
                     utils/api.js 是所有接口调用的出口
scripts/             test-*.mjs 测试、smoke-boot.mjs 自检、_pglite-loader.mjs 内存库加载器
tools/               出图和视频的离线工具（pet-image-studio、pet-video-pipeline 等）
deploy/              抠图服务（birefnet）与云托管服务配置示例
sql/init.sql         初始建表参考
DESIGN_TOKENS.md     小程序视觉规范
```

## 做新功能时的几条边界

- 只能用国内模型；海外模型不能接到小程序用户侧（`lib/genai/provider.js`）。
- 每次出图、出视频都花真钱，有额度闸（`lib/quota.js`），不要写循环批量调。
- 用户内容要过微信内容安全，审核没通过一律不展示（`lib/wechat-sec.js`）。
- 小程序请求别挂太久，出图是异步加轮询（`miniprogram/utils/img-upload.js`、`api/genai/image.js`）。
- 小程序不能直连外站，需要外部数据就加一个后端接口转一手。
