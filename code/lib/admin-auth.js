// lib/admin-auth.js — 管理员鉴权（后台/order-admin 共用），套路对齐 api/posts/admin.js：
//   · 管理员 openid 白名单：env ADMIN_OPENIDS（逗号分隔），callContainer 注入的 x-wx-openid 命中即放行。
//   · 管理口令：请求头 X-Admin-Key == env ADMIN_KEY（小程序隐藏管理页 / 网页后台用）。
import { getWxOpenid } from './auth.js';
import { gateMode, hasGatewayMarker } from './source-gate.js';

export function isAdminRequest(req) {
  const allow = (process.env.ADMIN_OPENIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const openid = getWxOpenid(req);
  // 🔴 2026-08-27：openid 这条路必须先过来源闸。原来「白名单里的 openid 命中即放行」＝
  //   任何人从公网 `curl -H 'x-wx-openid: <管理员的>'` 就是管理员——退款 / 发货 / tag-mint /
  //   审核后台 / 邀请名额全在这一个头后面（审计 P0-2）。
  //   管理口令 X-Admin-Key 不受影响：网页后台照旧可用，也是这条路万一误挡时的备用钥匙。
  const openidPathOk = ['off', 'observe'].includes(gateMode()) || hasGatewayMarker(req);
  if (openidPathOk && openid && allow.includes(openid)) return true;
  const key = process.env.ADMIN_KEY || '';
  const hdr = req.headers['x-admin-key'] || req.headers['X-Admin-Key'] || '';
  if (key && hdr && String(hdr) === key) return true;
  return false;
}
