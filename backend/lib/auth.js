/**
 * 比赛版身份：固定的演示用户，从请求头 x-demo-user 读。
 * 比赛后并进 code/ 时整个换成微信注入的 x-wx-openid（code/lib/auth.js），调用方只认 userId。
 */

export const DEMO_USER = 'demo';
const VALID = /^[a-z0-9_-]{1,32}$/i;

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {string}
 */
export function demoUserId(req) {
  const raw = req.headers['x-demo-user'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && VALID.test(value) ? value : DEMO_USER;
}
