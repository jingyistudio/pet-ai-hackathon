# 路线解释实测

2026 年 12 月 7 日，在本机使用 Qwen2.5-0.5B-Instruct 分别验证了早期演示和接入真实地图后的回答。下表三次调用均为 HTTP 200，首次生成均返回 `cached: false`。系统提示读取团队 14 条规则，规则引擎先选路，模型解释选择。天气、第三方位置和私人身份信息均不作为模型输入。[规则表](../docs/23-性格到路线规则表.md) · [模型版本](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/tree/7ae557604adf67be50417f59c2c2f167def9a775)

| 杭州时间 | 实际入口 | 模型收到什么 | 返回结果 |
|---|---|---|---|
| 13:38:05 | 团队验收问题，早期插画地图 | 示例狗奶盖、20 分钟、想安静、避开大型犬，规则选中当时的白鹭公园周边短线 | 「选择白鹭公园周边短遛，预计20分钟，注意安全。」[历史响应](route-explanation-sketch-1338.json) |
| 13:39:21 | 390 × 844 手机尺寸的 Chrome，今天页点「请小号解释这条路线」 | 白鹭短线、短距离、社交电量低、希望避开大狗与多狗聚集 | 页面显示模型生成的 20 分钟、1,200 米示意路段说明。浏览器确认返回的路线编号与请求一致。[浏览器请求及完整回答](current-route-browser.json) |
| 13:55:37 | 团队验收问题，切换真实地图后复测 | 同一示例，使用 OSM 白鹭步道版本 `044698244010`，实图线长 1,175 米，按 60 米/分钟估时 | 回答使用新的步道和约数「1.2 公里」，并注明现场人流待确认。[当前接口响应](route-explanation.json) |

在运行后端的机器从前端工作树根目录执行以下命令。首次运行需准备本机权重，见[运行条件](../docs/45-比赛前端设计与真实数据验收.md)。这条命令会更新天气、发布数据及固定问题的 JSON 证据。

```powershell
node backend/scripts/capture-walk-apis.mjs http://127.0.0.1:8792
```

要重放手机选中的偏好，运行下面的命令。15 分钟内相同输入可命中缓存，返回的生成时间保持原值。模型对人流的描述依据团队示意标签，当天人流需另行核实。

```powershell
$sample = Get-Content -Raw -Encoding utf8 agent-evidence/current-route-browser.json | ConvertFrom-Json
Invoke-RestMethod -Method Post -Uri 'http://localhost:8792/api/route-explanation' -ContentType 'application/json' -Body ($sample.request | ConvertTo-Json -Compress)
```
