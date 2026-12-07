import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ROUTES } from './routes.js';
import { decorateRes, error } from './lib/http.js';
import { httpError } from './lib/errors.js';
import { createStaticHandler } from './lib/static.js';

/** 固定端口：演示数据存在 localStorage，它跟着网址（含端口）走，换端口就看不到。 */
export const DEFAULT_PORT = 8787;

const BACKEND_DIR = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = join(BACKEND_DIR, '..');

/**
 * 同源托管：页面、共享模块、模拟数据都从本机后端出，前端不用处理跨域。
 * `/` 是 backend/public（开发自测页），不托管 backend/ 本身，避免暴露 .env。
 * @type {Record<string, string>}
 */
export const DEFAULT_MOUNTS = {
  '/prototype/': join(REPO_ROOT, 'prototype'),
  '/shared/': join(REPO_ROOT, 'shared'),
  '/mock/': join(REPO_ROOT, 'mock'),
  '/app/': join(REPO_ROOT, 'frontend', 'dist'),
  '/': join(BACKEND_DIR, 'public'),
};

/**
 * @typedef {(req: import('node:http').IncomingMessage, res: any) => unknown} Handler
 * @typedef {Record<string, string | Handler>} RouteTable  值是模块路径（懒加载）或处理函数（测试注入用）。
 */

/** @type {Map<string, Promise<Handler>>} */
const handlerCache = new Map();

/** @param {string | Handler} target */
function loadHandler(target) {
  if (typeof target === 'function') return Promise.resolve(target);
  if (!handlerCache.has(target)) {
    handlerCache.set(target, import(new URL(target, import.meta.url).href).then((m) => m.default));
  }
  return /** @type {Promise<Handler>} */ (handlerCache.get(target));
}

/**
 * @param {{ routes?: RouteTable, mounts?: Record<string, string> }} [options]
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createApp({ routes = ROUTES, mounts = DEFAULT_MOUNTS } = {}) {
  const serveStatic = createStaticHandler(mounts);
  return async function app(req, res) {
    decorateRes(res);
    try {
      const { pathname } = new URL(req.url || '/', 'http://localhost');
      if (!pathname.startsWith('/api/') && !pathname.startsWith('/_AMapService/')) {
        if (await serveStatic(req, res, pathname)) return;
        throw httpError(404, 'not_found', '没有这个文件');
      }
      const prefix = Object.keys(routes).find((k) => k.endsWith('/') && pathname.startsWith(k) && pathname.length > k.length);
      const target = Object.prototype.hasOwnProperty.call(routes, pathname) ? routes[pathname] : prefix ? routes[prefix] : null;
      if (!target) throw httpError(404, 'not_found', `没有这个接口：${pathname}`);
      const handler = await loadHandler(target);
      await handler(req, res);
    } catch (err) {
      if (res.headersSent) {
        console.error('[backend] 响应已发出后出错：', err);
        return;
      }
      if (!err?.exposeCode) console.error('[backend] 未处理的错误：', err);
      error(res, err, req);
    }
  };
}

/**
 * @param {{ port?: number, host?: string, routes?: RouteTable, mounts?: Record<string, string> }} [options]
 *   host 默认只监听本机 127.0.0.1：比赛只在笔记本 localhost 演示。
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export function startServer({ port = DEFAULT_PORT, host = '127.0.0.1', ...appOptions } = {}) {
  const server = createServer(createApp(appOptions));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolve({
        url: `http://${host}:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
