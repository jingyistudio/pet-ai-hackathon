# 接口约定（遛狗路线 Agent · 比赛演示版）

一共 4 个业务接口，另有一个高德配置接口（第六节，工单 10 做）。前端先照 `mock/` 做页面，后端接好后只换请求地址，返回的样子不变。

| 接口 | 做什么 | 先用哪个 mock |
|---|---|---|
| `POST /api/agent/say` | 小号说话：出门前、出发时、遛后三个时刻 | `mock/agent-say/<时刻>.json` |
| `POST /api/asr` | 录音转文字 | `mock/asr.json` |
| `GET /api/routes/:id` | 一条路线的坐标点和提醒 | `mock/routes/<路线编号>.json` |
| `GET /api/trips` | 周末远行卡片 | `mock/trips.json` |

mock 的路径和接口一一对应：`/api/routes/route_bailu` 对应 `/mock/routes/route_bailu.json`。本机后端起来后（`cd backend && npm start`），同一个地址 `http://localhost:8787` 下既能打开原型，也能取 `/mock/...` 和 `/api/...`。

## 一、通用约定

- **地址**：页面和接口同源，写相对路径 `/api/...`，不写主机名。
- **格式**：请求和返回都是 JSON。字段名一律小写加下划线，和 `docs/小号档案字段.md` 一致。
- **成功**：直接返回对象，不包 `data` 外壳（沿用 `code/api` 的写法）。列表放在 `items` 里。
- **出错**：返回 `{ "error": "给人看的一句话", "code": "给程序判断的代码" }`，加 HTTP 状态码。代码表见第七节。
- **超时**：前端统一 10 秒（`shared/api/client.js`）。小号说话由后端控制总时长：从收到请求起 8 秒内一定返回，包括退回普通对话和兜底文案在内，不会撞上前端的 10 秒超时。
- **时间**：ISO 8601，带北京时区，例：`2026-12-06T18:50:00+08:00`。
- **坐标**：团队步道与 OSM 快照使用 WGS84 的 `[经度, 纬度]`。高德地图及其步行规划使用 GCJ-02。旧静态演示包沿用原示意坐标。
- **请求体**：不超过 1 MB。
- **演示用户**：可选请求头 `x-demo-user`（字母数字、下划线、横线，1–32 位），不带就是 `demo`。后端不存数据，档案和遛狗记录都存在浏览器本地，每次请求带上。

### 1. 出处对象 `sources`

红线是「所有建议带出处，没有出处的不展示」。凡是建议、事实、路线、事件卡，都带一个 `sources` 数组。

| 字段 | 必有 | 说明 |
|---|---|---|
| `type` | 是 | `public_data` 公共数据、`amap` 高德、`walk_record` 遛狗记录、`regulation` 规定、`route_post` 路线帖、`web` 网页资料 |
| `name` | 是 | 表名、规定条款名、帖子标题或记录名。没有名称的出处，页面不展示 |
| `provider` | 否 | 提供方，例：杭州市卫生健康委员会 |
| `date` | 否 | 取数日期或发布日期 |
| `url` | 否 | 原始链接 |
| `record_id` | 否 | 引用遛狗记录时填 `walk_` 编号 |

页面显示用 `shared/format/sources.js` 的 `formatSource()`，显示成「公共数据：表名（提供方，日期）」，有链接就能点。

### 2. 标签字段

三个布尔字段，出现在哪一层就给哪一层打标签。页面用 `shared/format/labels.js` 的 `labelsFor()` 转成文字。

| 字段 | 标签 | 什么时候带 |
|---|---|---|
| `simulated: true` | 模拟 | 写死的内容：同路、偶遇、气味留言，演示用的历史遛狗记录，mock 里还没接真数据的数值 |
| `sample: true` | 示例 | `mock/` 里每个文件的顶层（公开版直接用 mock）；周末远行的每张卡 |
| `historical: true` | 历史统计 | 存量统计，例：良渚遗址公园 2023 年出入园记录 |

后端真实返回不带 `sample`。接上真数据的值，去掉 `simulated`。

### 3. 小号档案 `profile`

字段名、取值照抄 `docs/小号档案字段.md`，一个字不改：`name`、`size`、`age_stage`、`energy`、`social_battery`、`avoid_tags`、`mbti_type`、`voice`。要加字段，先在群里说。

### 4. 遛狗记录 `walk`

浏览器本地存（工单 05 的记忆仓库），请求时带最近 20 条。

| 字段 | 说明 |
|---|---|
| `id` | `walk_` 开头，浏览器生成，同一浏览器内不重复 |
| `route_id` / `route_name` | 走的哪条路线 |
| `started_at` | 出发时间 |
| `duration_min` / `distance_m` | 时长（分钟）、距离（米） |
| `rating` | `good` / `bad` / `null`（还没评） |
| `note` | 可选，主人的一句话，例：「狗太多」 |
| `simulated` | 演示数据为 `true` |

### 5. 偏好 `preferences`

浏览器按遛狗记录算出来，请求时带上。

| 字段 | 说明 |
|---|---|
| `usual_time_slot` | 常走时段，例：`19:00-20:00` |
| `liked_route_ids` | 评过「好」的路线 |
| `avoid_route_ids` | 评过「不好」的路线 |

## 二、小号说话 `POST /api/agent/say`

一个接口，`moment` 区分三个时刻。整场演示调 3 次：出门前 1 次、出发时 1 次、遛后 1 次。

方舟大模型失败时不报错：先退回普通对话接口，再失败给写好的兜底文案，返回里 `fallback: true`。页面照常显示。

所有时刻的返回都有：

| 字段 | 说明 |
|---|---|
| `moment` | 和请求一样 |
| `sources` | 本次回答用到的全部出处（去重），给页面底部的「出处」列表 |
| `fallback` | `true` 表示这次是兜底文案 |
| `writer` | 可选。`rules` 表示回话由后端规则模板拼出，没有调大模型；页面标「规则生成」。12-07 起本机后端都返回 `rules` |
| `tool_calls` | 可选。Agent 这次实际调了哪些工具：`[{ name, label, ok, ms }]`。`name` 取 `query_public_data`（查公共数据）或 `query_routes`（查路线），`label` 是给人看的中文名，`ok` 是否成功，`ms` 耗时毫秒。兜底时为空数组。页面「幕后面板」读它；没有这个字段时显示「示例数据，这一步没有真调用 Agent」 |

### 1. 出门前 `outbound`：今天怎么遛

请求：

```json
{
  "moment": "outbound",
  "profile": {
    "name": "团子",
    "size": "small",
    "age_stage": "adult",
    "energy": "high",
    "social_battery": "low",
    "avoid_tags": ["large_dogs", "crowds"],
    "mbti_type": "INFP",
    "voice": "我闻东西慢，你别催我哦。"
  },
  "walk_distance": "short",
  "prefer_water": false,
  "save_effort": false,
  "question": "今天怎么遛？",
  "recent_walks": [
    { "id": "walk_006", "route_id": "route_bailu", "route_name": "白鹭公园周边短线", "started_at": "2026-12-05T19:08:00+08:00", "duration_min": 21, "distance_m": 1200, "rating": "good", "simulated": true }
  ],
  "preferences": { "usual_time_slot": "19:00-20:00", "liked_route_ids": ["route_bailu"], "avoid_route_ids": ["route_yuhu_shore"] },
  "now": "2026-12-06T18:30:00+08:00"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `profile` | 是 | 见第一节第 3 条 |
| `walk_distance` | 是 | 想走多远：`short` / `mid` / `long`，口径见下表 |
| `prefer_water` | 否 | 想去水边，默认 `false` |
| `save_effort` | 否 | 「省力」筛选，默认 `false`，含义见下面 |
| `question` | 否 | 主人说的话（语音转出来的或打的字），不带就当「今天怎么遛」 |
| `recent_walks` | 否 | 最近 20 条遛狗记录 |
| `preferences` | 否 | 偏好 |
| `now` | 否 | 演示时固定时间用，不带就按后端当前时间 |

**想走多远的口径**（我们定的，可改）：

| `walk_distance` | 距离 | 大约时长 |
|---|---|---|
| `short` | 1.5 公里以内 | 20 分钟以内 |
| `mid` | 1.5–3 公里 | 20–40 分钟 |
| `long` | 3 公里以上 | 40 分钟以上 |

幼犬、老年犬自动降一档（`docs/23` 第 10、11 条）。

**「省力」= `save_effort: true`**：主人今天不想多走。路线优先平路、少台阶长坡、离家近、有地方坐。和 `prefer_water` 一起选时，推荐「狗在近岸草坪跑、主人在岸边歇」的水边点。这是 `DECISIONS.md` 12-05 晚「近交远交」那条的落地，字段约定里原来没有，这里新加。

返回（完整示例：`mock/agent-say/outbound.json`；选了水边和省力：`mock/agent-say/outbound-water.json`）：

| 字段 | 说明 |
|---|---|
| `reply` | 小号口吻的一段话，用「建议」「猜」，不下判断 |
| `facts` | 公共数据简报，每条 `{ kind, text, sources }`，可带标签字段。`kind`：`weather` 天气、`crowd` 人流、`clinic` 犬伤门诊、`rule` 规定、`safety` 安全提示（如下水）、`memory` 上次遛狗 |
| `routes` | 推荐路线 1–2 条，每条 `{ id, name, walk_distance, distance_m, duration_min, water, save_effort, alternate, why, notices, sources }`。`alternate: true` 是备选，可能不在所选距离档里，`why` 说明原因。坐标点用 `GET /api/routes/:id` 取 |
| `notices` | 必须显示的提醒。选了水边一定有「是否允许下水以现场告示为准」 |
| `trace` | 选路过程，每步 `{ input, field, rule, effect }`：哪个输入 → 哪个字段 → 命中哪条规则（docs/23 编号）→ 路线怎么变。页面「为什么推荐这条」读它 |
| `evidence` | 取证用：`now`、门诊提醒用了哪条记录（`clinic.used`、`clinic.matched`）、出户时段规则（`leash_hours`）。页面不显示 |

实现（12-07）：`backend/api/agent-say.js`，选路 `backend/lib/walk-agent/recommend.js`，提醒 `backend/lib/walk-agent/reminders.js`，路线属性 `data/route-traits.json`。门诊来自 `data/yuhang-dog-bite-clinics.json`（杭州本地宝 2026-03-09 余杭名单页，作者栏杭州疾控），出户时段来自《杭州市限制养犬规定》第十一条。

### 2. 出发时 `departure`：路上的事件卡

请求：

```json
{
  "moment": "departure",
  "profile": { "name": "团子", "size": "small", "age_stage": "adult", "energy": "high", "social_battery": "low", "avoid_tags": ["large_dogs", "crowds"], "mbti_type": "INFP", "voice": "我闻东西慢，你别催我哦。" },
  "route_id": "route_bailu",
  "now": "2026-12-06T18:50:00+08:00"
}
```

返回（完整示例：`mock/agent-say/departure.json`）：一次给齐路上全部事件卡，`cards` 按 `trigger_at_m` 从小到大排。模拟遛狗走到这个米数就弹这张卡。

| 字段 | 说明 |
|---|---|
| `route_id` | 和请求一样 |
| `cards[].id` | 卡片编号 |
| `cards[].kind` | 卡片类型，见下表 |
| `cards[].title` | 卡片标题 |
| `cards[].text` | 小号口吻的话 |
| `cards[].trigger_at_m` | 沿路线走到第几米弹出 |
| `cards[].simulated` | 模拟事件为 `true` |
| `cards[].sources` | 出处；模拟的社交事件可以为空数组 |

| `kind` | 卡片 | 数据 |
|---|---|---|
| `same_route` | 同路缘分 | 模拟 |
| `avoid_alert` | 避雷预警 | 模拟（提示语的依据带出处） |
| `scent_note` | 气味留言 | 模拟 |
| `clinic_nearby` | 犬伤门诊或动物医院就在前面 | 真实，带出处 |
| `time_reminder` | 现在还没到 19:00 | 按体型和时间判断，只提醒不拦，带规定出处 |

### 3. 遛后 `after`：战报

请求带本次遛狗记录（还没评分）：

```json
{
  "moment": "after",
  "profile": { "name": "团子", "size": "small", "age_stage": "adult", "energy": "high", "social_battery": "low", "avoid_tags": ["large_dogs", "crowds"], "mbti_type": "INFP", "voice": "我闻东西慢，你别催我哦。" },
  "walk": { "id": "walk_007", "route_id": "route_bailu", "route_name": "白鹭公园周边短线", "started_at": "2026-12-06T19:02:00+08:00", "duration_min": 24, "distance_m": 1250, "rating": null, "simulated": true },
  "seen_card_ids": ["card_2", "card_3", "card_4", "card_5"]
}
```

返回（完整示例：`mock/agent-say/after.json`）：

| 字段 | 说明 |
|---|---|
| `report.title` | 战报标题 |
| `report.text` | 小号口吻的一段话 |
| `report.highlights` | 2–3 条要点 |
| `sources` | 一定有本次记录：`{ "type": "walk_record", "record_id": "walk_007", ... }` |

战报里不出现分数、等级、连续天数（`code/DESIGN_TOKENS.md` 第 7 节）。页面显示战报后让主人评「好 / 不好」，再存进浏览器本地。

## 三、录音转文字 `POST /api/asr`

浏览器录 16 kHz 单声道 PCM16 WAV，转成 base64 上传。比赛后端使用本机 faster-whisper。

```json
{ "format": "wav", "sample_rate": 16000, "audio_base64": "UklGR..." }
```

返回（示例：`mock/asr.json`）：

```json
{ "text": "今天怎么遛？", "duration_ms": 1800 }
```

- 录音不超过 20 秒。16kHz 单声道 WAV 转 base64 约每秒 43 KB，20 秒约 0.85 MB，再长会超过后端请求体上限（`backend/lib/http.js` 的 `MAX_BODY_BYTES`，1 MB），返回 413。
- 本机缺少模型或运行环境时返回 503 `not_configured`，识别失败返回 502 `upstream_failed`，无可识别语音返回 422 `no_speech`。用户可改用文字输入。

## 四、路线 `GET /api/routes/:id`

```
GET /api/routes/route_bailu
```

返回（示例：`mock/routes/route_bailu.json`）：

| 字段 | 说明 |
|---|---|
| `id` / `name` | 路线编号和名称 |
| `walk_distance` | 属于哪一档：`short` / `mid` / `long` |
| `distance_m` / `duration_min` | 距离、大约时长 |
| `water` | 是不是水边路线 |
| `save_effort` | 是否适合主人省力（平路、少台阶） |
| `path` | 在线版沿已映射人行路段依次列出的 WGS84 坐标点 `[[经度, 纬度], ...]` |
| `path_source` / `geometry_version` | 在线版为 `openstreetmap`，内容版本随路线线形变化；历史静态演示为 `sketch` |
| `osm_way_ids` | 可回查到该路线沿用的 OSM 原始道路编号 |
| `waypoints` | 途经点 `{ name, lng, lat }` |
| `notices` | 必须显示的提醒。水边路线一定有「是否允许下水以现场告示为准」；经过公园的写限养规定 |
| `sources` | 出处 |

地点候选来自 `docs/20` 和 `docs/25`。在线版 `GET /api/map-data` 提供地物和有来源的路径，`GET /api/routes` 提供这些线的距离、估时和用途。只有已匹配的几何才有路线详情。仅供查看的路段可以在地图上核对，携犬推荐另行筛选。旧的四条手绘路线保留在独立静态样例里。

不存在的编号返回 404 `not_found`。

## 五、周末远行 `GET /api/trips`

返回（示例：`mock/trips.json`）：

| 字段 | 说明 |
|---|---|
| `items[].id` / `name` | 编号和名称 |
| `items[].kind` | `hotel` 酒店民宿、`food` 餐厅商圈、`hike` 徒步露营、`water` 水边 |
| `items[].area` / `drive_time` | 区域、从良渚出发的车程 |
| `items[].pet_rules` | 对狗的限制：体型、数量、费用，没核到写「需确认」 |
| `items[].facilities` | 狗设施，例：草坪、洗护、推车 |
| `items[].water` | 有水域时为 `true`，`notices` 里一定有「是否允许下水以现场告示为准」 |
| `items[].notices` / `sources` | 提醒、出处 |
| `items[].sample` | 全部为 `true`（人工整理的示例） |
| `notices` | 整页提醒：出发前电话确认宠物政策；景区核心区多数禁止携带宠物 |

内容来自 `docs/24`、`docs/25`。不做预订，卡片里不写任何暗示商家合作的话。

**高德「宠物友好」关键词试搜的返回字段：待补。** 要先有高德 Web 服务 key（工单 12 做）。按 `docs/22`，POI 常用字段是 `name`、`address`、`location`、`typecode`、`tel`、`distance`；试搜后在这里记实际返回，再判断能不能接真实数据。

## 六、高德 H5 地图配置 `GET /api/amap/config`

给前端加载高德 JS API 用。安全密钥不出后端，前端拿到的是代理路径。

```json
{ "enabled": true, "key": "<JS Key>", "serviceHost": "/_AMapService", "mapStyle": "amap://styles/fresh" }
```

- `enabled` 表示服务端配置是否齐全。缺任一凭证返回 HTTP 200 和 `{"enabled":false}`。此时页面显示带署名的 OSM 本地快照。
- `key` 为浏览器使用的 JS Key，`serviceHost` 指向同源代理。安全密钥仅在后端追加，`mapStyle` 可采用已发布的样式 ID。高德实时加载成功以页面实际显示道路、厂商署名为准。
- 可选的 `walkingRoutes` 按路线 ID 返回已核实公共起终点的 `origin` 与 `destination`。坐标顺序为高德经度、纬度。两点齐备时请求 JS SDK 的步行方案，作为单独的规划结果；推荐步道与模拟里程仍按团队路线计算。
- 静态只读演示包使用独立示例。高德地图用于本机在线页面，战报与纪念图沿用团队步道快照。[配置和验收](高德地图接入指南.md)

## 七、错误代码

| HTTP | `code` | 什么时候 | 页面怎么办 |
|---|---|---|---|
| 400 | `invalid_json` | 请求体不是 JSON | 开发时修 |
| 400 | `invalid_request` | 缺必填字段或取值不在范围；`error` 里写是哪个字段 | 开发时修 |
| 404 | `not_found` | 接口或路线编号不存在 | 提示「没找到」 |
| 405 | `method_not_allowed` | 方法不对 | 开发时修 |
| 413 | `body_too_large` | 请求体超过 1 MB | 录音提示「说短一点」 |
| 500 | `internal_error` | 后端出错（不带内部报错内容） | 提示「稍后再试」 |
| 502 | `upstream_failed` | 高德或豆包语音调用失败 | 路线退回预置路线；语音切回文字输入 |
| 503 | `not_configured` | 后端没配对应的 key | 同上 |
| — | `timeout` / `network` | 前端 10 秒没回或连不上（`shared/api/client.js` 生成） | 提示「网络不太好」 |

小号说话不会因为方舟失败返回 5xx，看 `fallback` 字段。

## 八、mock 文件清单

```text
mock/
├── demo-memory.json          # 演示数据：小号档案、6 条遛狗记录（全标模拟）、偏好
├── agent-say/
│   ├── outbound.json         # 出门前，不选筛选
│   ├── outbound-water.json   # 出门前，选了水边和省力
│   ├── departure.json        # 出发时，5 种事件卡各一张
│   └── after.json            # 遛后战报，引用 walk_007
├── asr.json                  # 录音转文字
├── routes/                   # 每条路线一个文件，文件名就是编号
│   ├── route_bailu.json
│   ├── route_yuniaoji.json
│   ├── route_yizhi_outer.json
│   └── route_yuhu_shore.json
└── trips.json                # 周末远行 8 张卡
```

mock 里的天气、人流文字、事件位置是编的，都标了 `simulated: true`；地点、规定、出处链接来自 `docs/15`、`docs/17`、`docs/20`、`docs/23`、`docs/24`、`docs/25`。

## 九、改约定

改字段先在群里说，再同时改这份文件、对应的 mock 和 `shared/`。档案字段以 `docs/小号档案字段.md` 为准。

## 十、12 月 7 日比赛前端实际使用的接口

| 接口 | 当前用途 |
|---|---|
| GET /api/public-data | 返回 datasets 与 route_candidates。每组资料自带来源、日期、实际取得行数与目录量，候选地点另列依据。 |
| GET /api/map-data | OSM GeoJSON 快照。查看 features 的几何、路段与道路编号，source 提供署名、取数信息与许可。 |
| GET /api/routes；GET /api/routes/:id | 真实路网的步行段、长度、估算时长、几何版本和是否纳入推荐。 |
| POST /api/agent/say | 主人档案与当次选择触发规则推荐、出发提醒或战报。writer 标识规则生成。 |
| GET /api/walk-conditions | 良渚固定区域天气，含 provider、kind、observed_at、fetched_at、forecast、advice。当前本机实际使用 Open-Meteo。 |
| GET /api/route-explanation | 当前模型配置状态与最近一次持久化的示例调用证据；录存时间单独显示。 |
| POST /api/route-explanation | 点「请小号解释这条路线」生成当前推荐的说明。空 JSON 对象仍运行团队 43 号的奶盖验收示例。 |
| POST /api/asr | WAV 经本地 faster-whisper 实际转写。静音 422、超长 413、未安装模型 503。 |
| GET /api/trips | 返回有公开出处的周末目的地，包含适用条件。 |

本机版各业务请求失败后显示错误；单独构建的纯静态版本保留为明确标识的 mock 演示。[设计与运行交接](45-比赛前端设计与真实数据验收.md)

### 当前路线的模型解释

用 `Content-Type: application/json` 请求 `POST /api/route-explanation`。首页将规则引擎已选出的主路线 ID 和当次偏好发给后端。下面的请求解释白鹭公园短线。

```json
{
  "route_id": "route_bailu",
  "walk_distance": "short",
  "prefer_water": false,
  "save_effort": false,
  "social_battery": "low",
  "avoid_tags": ["large_dogs", "crowds"],
  "age_stage": "adult"
}
```

当前路线请求只需 `route_id`，可用 ID 从 `GET /api/routes` 取得。其余字段均可省略。距离接受 `short / mid / long`，社交电量接受 `low / mid / high`，年龄段接受 `puppy / adult / senior`。水边、省力接受布尔值。避让标签接受由 `large_dogs / strangers / crowds` 组成的数组，最多三项。未知路线、额外字段和不合法取值返回 HTTP 400。接口只读取目录中的公开路线信息与上述偏好。

HTTP 200 的回答包含 `route_id`、`route_name`、`question`、`text`、`provider`、`model`、`generated_at`、`mode: "live"`、`cached`。后端为同一路线与相同有效偏好保留 15 分钟缓存，命中时返回原生成时间和 `cached: true`。同时到达的相同推理共用一次调用；推理期间若另一条路线或另一组偏好需要新推理，返回 HTTP 429 `model_busy`，稍后可重试。未配置模型返回 503 `model_unconfigured`，模型调用失败返回 502 `model_unavailable`。

团队验收继续使用同一地址 `POST {}`，固定问题是「今天只有 20 分钟，想安静点，走哪？」。`GET /api/route-explanation` 返回 `live_available` 与 `recorded`。后者来自录存的奶盖示例，标识 `mode: "recorded"`，没有录存时为 `null`。
