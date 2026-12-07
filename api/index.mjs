/**
 * Vercel 函数入口：复用本机后端的同一个处理函数（backend/app.js 的 createApp）。
 * vercel.json 把 /api/*、/_AMapService/*（高德安全代理）、/mock/* 改写到这里，并用 __path 带上原始路径；
 * 这里先还原原始路径和查询参数，再交给后端路由。静态页面（frontend/dist）由 Vercel 直接托管。
 * 高德凭证等只放 Vercel 项目的环境变量（AMAP_JS_KEY、AMAP_JS_SECURITY_CODE、AMAP_MAP_STYLE、AMAP_WALK_ENDPOINTS）。
 */
import { createApp } from '../backend/app.js';

const app = createApp();

/** 允许还原的前缀，其他路径一律不接 */
const ALLOWED = ['/api/', '/_AMapService/', '/mock/'];

/**
 * @param {string} url 函数收到的 req.url
 * @returns {string} 后端要看到的原始路径和查询参数
 */
export function originalUrl(url) {
  const parsed = new URL(url || '/', 'http://vercel.local');
  const target = parsed.searchParams.get('__path');
  if (!target) return parsed.pathname + parsed.search;
  parsed.searchParams.delete('__path');
  const path = '/' + target.replace(/^\/+/, '');
  if (!ALLOWED.some((prefix) => path.startsWith(prefix)) || path.includes('..')) return '/api/__invalid__';
  const rest = parsed.searchParams.toString();
  return path + (rest ? '?' + rest : '');
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export default function handler(req, res) {
  req.url = originalUrl(req.url);
  return app(req, res);
}
