# 良渚出门前天气实测

2026 年 12 月 7 日 13:35:07（杭州），后端取到良渚区域 13:30 的网格估算值，多云，20.1°C。页面同时显示今明两天预报。当前值和全天预报分别展示。此次按用户选择使用 Open-Meteo，高德配置仍待真实凭证验证。[原始响应](weather-observation.json) · [Open-Meteo 字段说明](https://open-meteo.com/en/docs)

从前端工作树启动后端，在 PowerShell 运行以下命令。每次结果使用提供方的当地数据时间，服务端最多缓存十分钟。

```powershell
Invoke-RestMethod 'http://localhost:8792/api/walk-conditions' | ConvertTo-Json -Depth 5
```

固定查询点为良渚区域（30.38，120.04）。页面入口为「今天」下方的「良渚天气」。气温对应 2 米高度，步道积水、拥挤程度与实际开放情况需要现场确认。
