// lib/wx-cloudcall.js — 取微信 OpenAPI access_token（优先免 AppSecret）。
// 微信云托管【云调用】：平台周期性把 token 推到容器文件，直接读、用 ?cloudbase_access_token= 调接口，
//   无需 WECHAT_APP_SECRET（符合项目「不用 AppSecret」原则）。须在控制台「云调用-微信令牌配置」放行对应路径。
// 回退：本地/非云托管用 WECHAT_APP_ID+WECHAT_APP_SECRET 取 cgi-bin/token，用 ?access_token=。
import fs from 'node:fs';
import { fetchWithTimeout } from './fetch-timeout.js';

const CLOUDRUN_TOKEN_FILE = '/.tencentcloudbase/wx/cloudbase_access_token';
const APPID = () => (process.env.WECHAT_APP_ID || '').trim();
const SECRET = () => (process.env.WECHAT_APP_SECRET || '').trim();

export function cloudrunToken() {
  try {
    const t = fs.readFileSync(CLOUDRUN_TOKEN_FILE, 'utf8').trim();
    return t || null;
  } catch (e) { return null; }
}

// 小程序通过 callContainer 访问云托管时，平台可能把云调用令牌随本次
// 请求注入。它只在这一次请求内有效，不能缓存，也不能写入日志。
export function cloudrunRequestToken(req) {
  const headers = req && req.headers;
  if (!headers) return null;
  const value = headers['x-wx-cloudbase-access-token'] || headers['x-wx-cloudbase-accesstoken'];
  if (Array.isArray(value)) return String(value[0] || '').trim() || null;
  return typeof value === 'string' ? (value.trim() || null) : null;
}

/** 是否有任一可用取 token 路径（云调用 或 AppSecret）。 */
export function hasWxApiAuth(req) {
  return Boolean(cloudrunRequestToken(req) || cloudrunToken() || (APPID() && SECRET()));
}

let _secretToken = null; // { value, exp(ms) }

async function tokenViaSecret() {
  const now = Date.now();
  if (_secretToken && _secretToken.exp > now + 60_000) return _secretToken.value;
  const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(APPID())}&secret=${encodeURIComponent(SECRET())}`;
  const r = await fetchWithTimeout(url, {}, 3000);   // 2026-09-30：换令牌也设超时（它排在内容审核的第二、三条路前面）
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error(`cgi-bin/token 失败: ${j.errcode || ''} ${j.errmsg || 'no token'}`);
  _secretToken = { value: j.access_token, exp: now + (j.expires_in || 7200) * 1000 };
  return _secretToken.value;
}

/**
 * 返回 { token, param, source } —— param 决定查询参数名：
 *   云调用 → 'cloudbase_access_token'（免 AppSecret）； AppSecret 回退 → 'access_token'。
 * 两条路都拿不到 → null。
 */
export async function wxApiToken(req) {
  const requestToken = cloudrunRequestToken(req);
  if (requestToken) return { token: requestToken, param: 'cloudbase_access_token', source: 'request_header' };
  const ct = cloudrunToken();
  if (ct) return { token: ct, param: 'cloudbase_access_token', source: 'token_file' };
  if (APPID() && SECRET()) {
    try { return { token: await tokenViaSecret(), param: 'access_token', source: 'app_secret' }; } catch (e) { return null; }
  }
  return null;
}

export default { cloudrunToken, cloudrunRequestToken, hasWxApiAuth, wxApiToken };
