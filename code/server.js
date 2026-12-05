// server.js — 容器入口：零依赖 node:http 服务器，把 api/ 下 Vercel 风格的 handler 按「文件路由」挂起来，
// 并给原生 req/res 补 Vercel 兼容垫片（req.query / res.status().json() 等），api/ 下 handler 无需改动。
// 约定：
//   1) server.js 放仓库根，api/、lib/ 目录结构原样保留（handler 里的相对 import 按文件位置解析）。
//   2) /healthz 同步返回 200，不碰 DB。
//   3) DB schema 引导（ensureReady）保持「首个请求懒加载」，不在启动时跑。
//   4) 路由层不做 method 拦截——每个 handler 自己分流方法并处理 OPTIONS 预检。
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { gateStats } from './lib/source-gate.js';
import { profileGuardStats } from './lib/profile-guard.js';
import { petCheckStats } from './lib/pet-photo-gate.js';
import { guardPublicSurface, surfaceStats } from './lib/public-surface.js';
import { imageGenStats } from './lib/genai/index.js';
import { arrearsStats } from './lib/ark-arrears.js';
import { skillStats } from './lib/skill-stats.js';
import { cronStats } from './lib/cron-stats.js';
import { callbackStats } from './lib/callback-stats.js';
import { payStats } from './lib/pay-stats.js';
import { videoGenStats } from './lib/video-stats.js';
import { careAiStats } from './lib/care-ai-stats.js';
import { secTimeoutCount, lastSecCheck } from './lib/wechat-sec.js';
import { entryStatus } from './lib/entry-ticket.js';
import { petReplyOn } from './lib/pet-reply.js';
import { schemaBootStats } from './lib/schema-boot-stats.js';
import { tagShopStats } from './lib/tag-shop-stats.js';
import { aiTextStats } from './lib/ai-stats.js';

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 80;
const APP_VERSION = 'v143-nfc-scheme-1123'; // 部署核对标记：GET /healthz 可见

// ── 静态素材 /media/*（首页透明宠物等大图，脱离小程序 2MB 包体，<image>/<video> 按 https URL 加载）──
const MEDIA_DIR = path.join(APP_ROOT, 'media');
const MEDIA_MIME = { '.gif': 'image/gif', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime' };
function serveMedia(pathname, req, res) {
  const rel = decodeURIComponent(pathname.slice('/media/'.length));
  if (!rel || rel.includes('..') || rel.includes('\0')) { res.statusCode = 400; return res.end('bad request'); }
  const fp = path.join(MEDIA_DIR, rel);
  if (!fp.startsWith(MEDIA_DIR + path.sep)) { res.statusCode = 403; return res.end('forbidden'); }
  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) { res.statusCode = 404; res.setHeader('Content-Type', 'application/json'); return res.end('{"error":"Not Found"}'); }
    const total = st.size;
    res.setHeader('Content-Type', MEDIA_MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream');
    // 缓存策略：带版本号(?v=)的请求 = 内容随版本号变，可安全长缓存(30天)+immutable —— 首页宠物大图(?v=4)
    //   命中后 30 天内秒开，换图只需把 ?v 加 1 即得新 URL。无版本号的媒体(视频/未版本化图)仍保 1 小时，
    //   避免直接换同名文件后客户端长期读旧缓存。
    const versioned = req && req.url && /[?&]v=/.test(req.url);
    res.setHeader('Cache-Control', versioned ? 'public, max-age=2592000, immutable' : 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    // ⚠️ iOS/微信播放网络视频强制要求服务器支持 Range（分段读取/拖动进度）：
    //    必须声明 Accept-Ranges，并对带 Range 的请求回 206 + Content-Range；
    //    无 Range 时也要给 Content-Length（不能 chunked，否则 iOS 不认 → 视频加载失败、纹理为空）。
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req && req.headers && req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      if (m && (m[1] !== '' || m[2] !== '')) {
        let start, end;
        if (m[1] === '') { // 后缀范围 bytes=-N：最后 N 字节
          const suffix = parseInt(m[2], 10);
          start = Math.max(0, total - suffix); end = total - 1;
        } else {
          start = parseInt(m[1], 10);
          end = m[2] === '' ? total - 1 : Math.min(parseInt(m[2], 10), total - 1);
        }
        if (!(start >= 0) || start > end || start >= total) {
          res.statusCode = 416; // Range Not Satisfiable
          res.setHeader('Content-Range', `bytes */${total}`);
          return res.end();
        }
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        if (req.method === 'HEAD') return res.end();
        const stream = fs.createReadStream(fp, { start, end });
        stream.on('error', () => { try { res.destroy(); } catch (e) {} });
        return stream.pipe(res);
      }
    }
    // 无 Range：整文件返回，但带上 Content-Length（iOS 才认）。
    res.statusCode = 200;
    res.setHeader('Content-Length', String(total));
    if (req && req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(fp);
    stream.on('error', () => { try { res.destroy(); } catch (e) {} });
    stream.pipe(res);
  });
}

// ── 1:1 静态路由表（精确路径 → handler 文件，相对仓库根）──
// 加新路由必须在此登记；若该路由会被「非小程序」直接访问（回调 / 定时器 / 落地页），还要加进 lib/public-surface.js 白名单。
const STATIC_ROUTES = {
  '/api/account': 'api/account/index.js',
  '/api/config': 'api/config/index.js',
  '/api/cron/send-reminders': 'api/cron/send-reminders.js',
  '/api/cron/settle-skills': 'api/cron/settle-skills.js',
  '/api/skill/ping': 'api/skill/ping.js',
  '/api/cron/expire-deposits': 'api/cron/expire-deposits.js',

  // 已移除的老 H5 登录入口（/api/auth/anonymous、wechat-login、email）不要补回本表。
  '/api/beta/redeem': 'api/beta/redeem.js',
  '/api/circle': 'api/circle/index.js',
  '/api/collections': 'api/collections/index.js',
  '/api/events': 'api/events/index.js',
  '/api/feedback': 'api/feedback/index.js',
  '/api/feedback/admin': 'api/feedback/admin.js',
  '/api/genai/image': 'api/genai/image.js',
  '/api/genai/task': 'api/genai/task.js',
  '/api/genai/validate': 'api/genai/validate.js',
  '/api/genai/video': 'api/genai/video.js',
  '/api/invite': 'api/invite/index.js',
  '/api/leads': 'api/leads/index.js',
  '/api/logs': 'api/logs.js',
  '/api/logs/summary': 'api/logs-summary.js',
  '/api/logs/publish': 'api/logs/publish.js',
  '/api/me': 'api/me/index.js',
  '/api/me/callback-phone': 'api/me/callback-phone.js',
  '/api/media/upload': 'api/media/upload.js',
  '/api/media/catalog': 'api/media/upload.js',
  '/api/media/check': 'api/media/check.js',
  '/api/media/sign': 'api/media/sign.js',
  // /api/media/source 已摘除，不要补回（无鉴权写公有读桶）。
  '/api/merch/interest': 'api/merch/interest.js',
  '/api/nfc/resolve': 'api/nfc/resolve.js',
  '/api/nfc/scheme': 'api/nfc/scheme.js',
  '/api/nfc/admin': 'api/nfc/admin.js',
  '/api/owner': 'api/owner/index.js',
  '/api/pet/breed-care': 'api/pet/breed-care.js',
  '/api/pet/assistant': 'api/pet/assistant.js',
  '/api/pet/reminders': 'api/pet/reminders.js',
  '/api/pet/voice': 'api/pet/voice.js',
  '/api/pet/voice-chat': 'api/pet/voice-chat.js',
  '/api/pet/memories': 'api/pet/memories.js',
  '/api/pet/transfer': 'api/pet/transfer.js',
  '/api/pet/public': 'api/pet/public.js',
  '/api/pet/sighting': 'api/pet/sighting.js',
  '/api/pet/collect': 'api/pet/collect.js',
  '/api/pet/claim': 'api/pet/claim.js',
  '/api/tag': 'api/tag/index.js',
  // 以下路由补登记（未登记会 404）：
  '/api/pet/bio': 'api/pet/bio.js',
  '/api/pet/boarding': 'api/pet/boarding.js',
  '/api/pet/boarding-assistant': 'api/pet/boarding-assistant.js',
  '/api/pet/boarding-token': 'api/pet/boarding-token.js',
  '/api/pet/care-note': 'api/pet/care-note.js',
  '/api/pet/health': 'api/pet/health.js',
  '/api/pet/family': 'api/pet/family.js',
  '/api/genai/skill': 'api/genai/skill.js',
  '/api/pet/checkin': 'api/pet/checkin.js',
  '/api/pet/family-assistant': 'api/pet/family-assistant.js',
  '/api/pet/follow': 'api/pet/follow.js',
  '/api/follows': 'api/follows/index.js',
  '/api/nearby': 'api/nearby/index.js',
  '/api/pet/qrcode': 'api/pet/qrcode.js',
  '/api/pet/watch': 'api/pet/watch.js',
  '/api/pets': 'api/pets/index.js',
  // 真实照片公开社交（执行端 A）：广场 feed / 发帖 / 详情 / 评论 / 宫格 / 赞·藏 / 举报 / 举报后台
  '/api/posts': 'api/posts/index.js',
  '/api/posts/detail': 'api/posts/detail.js',
  '/api/posts/comments': 'api/posts/comments.js',
  '/api/posts/like': 'api/posts/like.js',
  '/api/posts/fav': 'api/posts/fav.js',
  '/api/posts/report': 'api/posts/report.js',
  '/api/posts/admin': 'api/posts/admin.js',
  '/api/posts/likers': 'api/posts/likers.js',
  '/api/social/inbox': 'api/social/inbox.js',
  '/api/quiz': 'api/quiz.js',
  '/api/wechat/sec-callback': 'api/wechat/sec-callback.js',
};

// ── 动态 / 改写路由（复刻 vercel.json 的 rewrites + [petId] 动态段）──────────────
// 每条把捕获段塞进 params，dispatch 再合并进 req.query（handler 读 req.query.xxx）。
const DYNAMIC_ROUTES = [
  // /api/auth/email/:action 已摘除，不要补回。
  { re: /^\/api\/pets\/([^/]+)$/, file: 'api/pets/[petId].js', key: 'petId' },
  { re: /^\/n\/([^/]+)$/, file: 'api/nfc/resolve.js', key: 'token' },
  { re: /^\/t\/([^/]+)$/, file: 'api/tag/landing.js', key: 'tagId' },
];

// 解析后的 handler 模块缓存（懒 import + memoize）。
const handlerCache = new Map();

function normalizePath(pathname) {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1);
  return pathname;
}

// pathname → { file, params } 或 null。精确表优先，再动态/改写。
function resolveRoute(pathname) {
  const p = normalizePath(pathname);
  if (Object.prototype.hasOwnProperty.call(STATIC_ROUTES, p)) {
    return { file: STATIC_ROUTES[p], params: {} };
  }
  for (const r of DYNAMIC_ROUTES) {
    const m = p.match(r.re);
    if (m) {
      let val = m[1];
      try { val = decodeURIComponent(val); } catch (e) { /* keep raw */ }
      return { file: r.file, params: { [r.key]: val } };
    }
  }
  return null;
}

async function loadHandler(file) {
  if (handlerCache.has(file)) return handlerCache.get(file);
  const href = pathToFileURL(path.resolve(APP_ROOT, file)).href;
  const mod = await import(href);
  const fn = mod.default;
  if (typeof fn !== 'function') throw new Error(`handler ${file} 无 default 导出`);
  handlerCache.set(file, fn);
  return fn;
}

// 给原生 ServerResponse 补 Vercel 风格方法（status 链式 / json / send）。
function decorateRes(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    if (!res.headersSent && !res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(obj === undefined ? '' : JSON.stringify(obj));
    return res;
  };
  res.send = (body) => {
    if (typeof body === 'string' && !res.headersSent && !res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    res.end(body == null ? '' : body);
    return res;
  };
  // res.setHeader / res.writeHead / res.end 原生即可（nfc/resolve 用 writeHead(302)+end）。
  return res;
}

async function dispatch(req, res) {
  decorateRes(res);

  // URL 解析：req.url 保持「原样」（含 querystring），handler 的正则兜底要用它；
  // 仅基于副本解析 pathname / query，绝不改写 req.url。
  const parsed = new URL(req.url, 'http://localhost');
  const pathname = parsed.pathname;

  // 🔒 公网面白名单（lib/public-surface.js）：不在名单上的路径，从公网打过来一律 403。
  //   放在这里＝所有路由的唯一咽喉，新增路由默认「对公网不存在」，不必记得去加闸。
  //   /healthz 在名单上，所以下面的探活与观察口不受影响。
  const surface = guardPublicSurface(req, pathname);
  if (!surface.allow) {
    return res.status(403).json({ error: 'Forbidden', code: 'NOT_PUBLIC' });
  }

  // 健康检查：同步 200，不碰 DB（云托管探活路径 = /healthz）。
  if (pathname === '/' || pathname === '/healthz') {
    // gate：来源闸在哪档 + 真实流量到底带不带微信网关标记（只有计数和头的**名字**，
    //   没有 openid、没有任何头的值）。上 enforce 满档前就看它：withMarkers 在涨 = 真实
    //   小程序流量确实带标记，可以上；一直是 0 = 上了会把所有人踢下线。
    return res.status(200).json({ status: 'ok', service: 'moodmold-api', version: APP_VERSION, ts: Date.now(), gate: gateStats(), surface: surfaceStats(), img: imageGenStats(), cron: cronStats(), skill: skillStats(), arrears: arrearsStats(), pay: payStats(), callback: callbackStats(), petCheck: petCheckStats(), profileGuard: profileGuardStats(), video: videoGenStats(), ai: aiTextStats(), careAi: careAiStats(), entryTicket: entryStatus(), petReply: { on: petReplyOn() }, tagShop: tagShopStats(), schema: schemaBootStats(), sec:{ timeouts: secTimeoutCount(), last: lastSecCheck() } });
  }

  // 静态素材：/media/* 直接读文件返回（首页透明宠物大图等）。支持 Range（iOS 视频必需）。
  if (pathname.startsWith('/media/')) return serveMedia(pathname, req, res);

  // req.query：search 参数 + 动态/改写捕获段。
  req.query = Object.fromEntries(parsed.searchParams);

  const route = resolveRoute(pathname);
  if (!route) {
    return res.status(404).json({ error: 'Not Found', path: pathname });
  }
  Object.assign(req.query, route.params); // petId / action / token 合并进 query

  const handler = await loadHandler(route.file);
  await handler(req, res);
}

const server = createServer((req, res) => {
  Promise.resolve()
    .then(() => dispatch(req, res))
    .catch((err) => {
      // 顶层兜底：headers 已发出（如 nfc 302）则只记录，避免「headers already sent」二次抛错。
      console.error('[server] unhandled error:', err && err.stack ? err.stack : err);
      if (!res.headersSent) {
        try {
          res.statusCode = err && err.status ? err.status : 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'Internal Server Error' }));
        } catch (e) { /* socket 已断，忽略 */ }
      }
    });
});

// 进程级兜底：只记录不退出（云托管不希望因单次异常重启整个实例）。
process.on('unhandledRejection', (r) => console.error('[server] unhandledRejection:', r));
process.on('uncaughtException', (e) => console.error('[server] uncaughtException:', e && e.stack ? e.stack : e));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] moodmold-api listening on 0.0.0.0:${PORT}`);
});
