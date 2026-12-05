// 本机启动：在 backend/ 下运行 `npm start`（会自动读取 backend/.env，没有也能启动）。
//
// backend/.env 自己建（已在 .gitignore 里，密钥只放这里，不进仓库、不进前端）。用到的变量：
//   PORT=8787                      固定端口：演示数据存在 localStorage，换端口就看不到
//   ARK_API_KEY=                   火山方舟（工单 06）
//   AMAP_WEB_KEY=                  高德 Web 服务 key（工单 10）
//   AMAP_JS_KEY=                   高德 JS API key（工单 10）
//   AMAP_JS_SECURITY_CODE=         高德 JS API 安全密钥，只由后端代理附加（工单 10）
//   DOUBAO_ASR_APP_KEY=            豆包语音，字段以火山引擎控制台为准（工单 13、14）
//   DOUBAO_ASR_ACCESS_KEY=
import { startServer, DEFAULT_PORT } from './app.js';

const port = Number(process.env.PORT) || DEFAULT_PORT;

try {
  await startServer({ port });
  // 统一用 localhost 打开：localStorage 按「协议 + 主机名 + 端口」隔开，127.0.0.1 和 localhost 是两份数据。
  console.log(`[backend] 已启动：http://localhost:${port}`);
  console.log(`[backend] 开发自测页：http://localhost:${port}/dev/health.html`);
} catch (err) {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[backend] 端口 ${port} 被占用。演示要固定端口（localStorage 跟着网址走），请先关掉占用的程序。`);
  } else {
    console.error('[backend] 启动失败：', err);
  }
  process.exitCode = 1;
}
