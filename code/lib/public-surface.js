// lib/public-surface.js — 公网面白名单：从公网（非微信网关）能打到的路径，只留必须留的那几条。
//
// 🎯 这是 P0-2 的终局。审计原方案是「把公网端点拆到第二个云托管服务，然后关掉主服务的公网访问」；
//   实测评估后改成本方案——**同一个服务里用一张路径白名单达到同样效果**：
//     · 安全效果一样：不在名单上的路径，从公网打过来一律 403，等于对公网不存在。
//     · 但不用开第二个服务（省一份钱）、不用重绑 m.example.com、不用动控制台一个开关。
//   代价：网络层仍可达（还是同一个容器），所以这是**应用层隔离**不是网络层隔离。真要网络层
//   隔离，仍得走「拆服务 + 关公网访问」那条路——本文件不妨碍将来那么做。
//
// ⚠️ 分错一条 = 静默弄坏一个功能，所以名单上每条都要写清「谁在打它」。下面这份是 2026-08-27
//   逐条查证过的（查法见文件末尾），别凭印象加减。
//
// 📐 三档（env `PUBLIC_SURFACE`，默认 `enforce`）：
//   · off      —— 不管（排障后路）
//   · observe  —— 不拦，只记「哪些不在名单上的路径被公网打了」，用来验名单有没有漏
//   · enforce  —— 不在名单上 + 没有微信网关标记 → 403

import { hasGatewayMarker, looksLikeGatewayTraffic } from './source-gate.js';

// ── 必须对公网开放的路径（每条都注明谁在打）────────────────────────────────────
const EXACT = new Map([
  ['/',                            '云托管健康探活（平台内部发起，不带网关标记）'],
  ['/healthz',                     '云托管健康探活 + 我们自己的观察口'],
  ['/api/media/upload',            '私密照片代理：小程序 <image> 用 https 直接加载（走 HMAC 短时 token，不认身份）'],
  ['/api/orders/webhook-wechat',   '微信支付/退款异步回调（微信服务器发起，V3 签名校验）'],
  ['/api/orders/webhook-alipay',   '支付宝异步通知（支付宝服务器发起，验签）'],
  ['/api/wechat/sec-callback',     '内容安全 media_check_async 异步回调（微信服务器发起）'],
  ['/api/cron/send-reminders',     '云托管定时触发器按天调用（CRON_KEY 门禁）'],
  ['/api/cron/expire-deposits',    '云托管定时触发器按天调用（CRON_KEY 门禁）'],
  ['/api/cron/settle-skills',      '定时结账「做成动作」在飞的单（CRON_KEY 门禁；2026-10-19，目前没有定时器调它，留着手动 / 以后用）'],
  ['/api/skill/ping',              '加工厂（另一个云托管服务，走公网）做完一单敲一下：只收单号、后台自己去查再结账、限频、永远 204（2026-10-19）'],
  ['/__tcb_probe__',               '腾讯云平台自己的探测路径。仓里没有这条路由，所以放行后仍是 404——\n'
                                 + '                                    这正是改造前的行为。放它进来不是因为它需要什么，而是**不要\n'
                                 + '                                    悄悄改变平台看到的响应**（403 有可能被读成「配置错了」，404 不会），\n'
                                 + '                                    顺带让观察口的 topBlocked 只剩真信号。2026-08-27 由观察口抓到。'],
]);

const PREFIX = [
  ['/media/', '静态素材：首页透明宠物图、商品图，小程序 <image> 用 https 直接加载'],
  ['/t/',     '金属身份牌落地页：路人用系统相机扫牌上的方码（服务端渲染 HTML，无浏览器侧接口调用）'],
  ['/n/',     'NFC 落地页：路人用手机碰一碰（同上）'],
];

const VALID_MODES = new Set(['off', 'observe', 'enforce']);

export function surfaceMode() {
  const raw = String(process.env.PUBLIC_SURFACE || '').trim().toLowerCase();
  return VALID_MODES.has(raw) ? raw : 'enforce';
}

export function isPublicPath(pathname) {
  const p = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  if (EXACT.has(p)) return true;
  return PREFIX.some(([prefix]) => pathname.startsWith(prefix));
}

const tally = { publicHits: 0, gatewayHits: 0, blocked: 0, blockedPaths: {}, blockedLooksGateway: 0, blockedLooksGatewayPaths: {} };

// 返回 { allow, reason }。调用方在 allow=false 时回 403。
export function guardPublicSurface(req, pathname) {
  const mode = surfaceMode();

  // CORS 预检永远放行——它不带业务语义，拦了反而让正常请求报奇怪的错。
  if (req.method === 'OPTIONS') return { allow: true, reason: 'preflight' };

  if (hasGatewayMarker(req)) {
    tally.gatewayHits += 1;
    return { allow: true, reason: 'gateway' };
  }
  if (isPublicPath(pathname)) {
    tally.publicHits += 1;
    return { allow: true, reason: 'public-allowlist' };
  }

  // 到这里 = 公网打了一条不该对公网开放的路径。
  tally.blocked += 1;
  // 只记路径，不记 query、不记头、不记身份。截断防止有人拿超长 path 撑爆内存。
  const key = pathname.slice(0, 80);
  if (Object.keys(tally.blockedPaths).length < 200) {
    tally.blockedPaths[key] = (tally.blockedPaths[key] || 0) + 1;
  }
  // 🔎 误伤探针（2026-09-13 补）：原来那个 gate.openidNoSource 只在 lib/auth.js getWxOpenid 里数，
  //   而本闸挡在它**前面**——一个「真用户但丢了 x-wx-source」的请求在这里就被 403，根本走不到那边，
  //   只会混进 topBlocked，和外面的扫描从路径上分不出来，openidNoSource 却永远显示 0（看着照样安心）。
  //   区分点：平台注入身份时会一并注入 x-wx-openid / x-wx-appid 等一串头，扫描器一个都不带。
  //   所以「被挡 + 带着这些头」单独数：真实流量下应恒为 0；涨了且不是有人拿伪造头在测 → 按
  //   只记路径，不记任何头的值。线上一键核：npm run check:security-live。
  if (looksLikeGatewayTraffic(req)) {
    tally.blockedLooksGateway += 1;
    if (Object.keys(tally.blockedLooksGatewayPaths).length < 50) {
      tally.blockedLooksGatewayPaths[key] = (tally.blockedLooksGatewayPaths[key] || 0) + 1;
    }
  }
  if (mode === 'enforce') return { allow: false, reason: 'not-public' };
  return { allow: true, reason: mode === 'off' ? 'off' : 'observe-only' };
}

export function surfaceStats() {
  // blockedPaths 按次数排序取前 10，够看出「名单漏了谁」，又不会把 /healthz 撑爆。
  const top = Object.entries(tally.blockedPaths).sort((a, b) => b[1] - a[1]).slice(0, 10);
  return {
    mode: surfaceMode(),
    publicHits: tally.publicHits,
    gatewayHits: tally.gatewayHits,
    blocked: tally.blocked,
    topBlocked: Object.fromEntries(top),
    blockedLooksGateway: tally.blockedLooksGateway, // 误伤探针：真实流量下应恒为 0（见 guardPublicSurface 里的注释）
    topBlockedLooksGateway: Object.fromEntries(
      Object.entries(tally.blockedLooksGatewayPaths).sort((a, b) => b[1] - a[1]).slice(0, 10)),
  };
}

// ── 这份名单是怎么查出来的（2026-08-27，下次改名单照这个查一遍）────────────────
//   1. 全部路由：server.js 的 STATIC_ROUTES（69 条）+ DYNAMIC_ROUTES（4 条）+ /media/* + /healthz。
//   2. 谁会被浏览器直接打：`grep -rl "text/html" api/` → 只有 api/tag/landing.js（/t/）
//      与 api/nfc/resolve.js（/n/）；两者都是服务端渲染，**浏览器侧不再打我们任何接口**
//      （landing.js:53 那个 fetch 是服务端发给微信的，不是浏览器发的）。
//   3. 小程序有没有 web-view：`grep -rn "web-view" miniprogram/` → 没有。
//   4. 谁在拼「公网域名+路径」：`grep -rhoE "(your-service-.*|m\.moodmold\.cn)(/...)?"`
//      → 只有 /media/* 与 /api/orders/webhook-wechat（私图代理走 PUBLIC_BASE + /api/media/upload）。
//   5. 微信/支付宝服务器发起的：lib/order-handlers.js 的 ORDER_ACTIONS 里 webhook-wechat /
//      webhook-alipay 两条；内容安全回调 /api/wechat/sec-callback。
//   6. 平台定时触发器：api/cron/ 下三个（settle-skills 2026-10-19 加）。
