# 宠小传 / Moodmold 微信小程序

微信开发者工具导入本目录 `miniprogram/`。

- `project.config.json` 里的 appid 是 `touristappid` 占位，用游客模式即可预览界面；真机调试需要换成自己的小程序 appid（并被加为开发者）。
- 网络层只走 `utils/request.js` / `utils/config.js`：`USE_CLOUD=true` 走微信云托管 `callContainer`，`false` 走 `API_BASE` 的 HTTP 直连。本地联调请把 `USE_CLOUD` 改成 `false`，`API_BASE` 指向本机后端，并在开发者工具里关掉「校验合法域名」。
- 页面清单见 `app.json`。管理后台、订单管理页已从这份快照里移除。
