// 本机启动：在 backend/ 下运行 `npm start`（会自动读取 backend/.env，没有也能启动）。
//
// backend/.env 自己建，已在 .gitignore 里。浏览器可读地图 JS Key，安全密钥及其他服务端凭据只留在后端。
//   PORT=8787                      固定端口：演示数据存在 localStorage，换端口就看不到
//   ARK_API_KEY=                   火山方舟（工单 06）
//   AMAP_WEB_KEY=                  高德 Web 服务 key（工单 10）
//   AMAP_JS_KEY=                   高德 JS API key（工单 10）
//   AMAP_JS_SECURITY_CODE=         高德 JS API 安全密钥，只由后端代理附加（工单 10）
//   AMAP_MAP_STYLE=                可选，已发布的自定义样式 ID 或 amap://styles/…；默认 fresh
//   AMAP_WALK_ENDPOINTS=           可选，已核实的公共入口 GCJ-02 点对；见高德地图接入指南
//   ASR_PYTHON=                   语音识别的本地 Python 解释器，可自动发现工作区环境
//   ASR_MODEL_DIR=                可选，本地 CTranslate2 模型；详见 ASR.md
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
