// lib/insights/index.js —— 只读统计接口的「理参数 + 在只读事务里算」两步（2026-11-17）。HTTP、缓存、留痕在 api/admin/insights.js。
//
//   prepare(view, query, nowMs) → 参数理干净、算出缓存键；错的抛 400（这一步不碰库）。
//   compute(q, prep, { nowMs }) → 必须在 lib/db.js withReadOnly 里调：
//     ① 第一句 SET LOCAL statement_timeout（只管这一个事务，事务一结束就失效，不会漏到连接池里别人的查询上）；
//     ② 读一遍内部号名单（lib/internal-accounts.js，四个统计接口同一份）；
//     ③ 跑视图（只有 SELECT）；④ 结果整个过一遍输出闸（lib/insights/privacy.js），扫到不该给的整次不给。
import { VIEWS, VIEW_NAMES } from './views.js';
import { cstDayOf } from './sql.js';
import { parseInternalMode, internalAccounts, filterIdsFor, internalMeta } from '../internal-accounts.js';
import { assertCleanOutput } from './privacy.js';

export const STATEMENT_TIMEOUT_MS = 8000;
const DEFAULT_TTL = 300; // 秒；overview 600（见 views.js）

export function prepare(view, query, nowMs) {
  const q = query || {};
  const v = VIEWS[view];
  if (!v) {
    const e = new Error(`view 要填一个：${VIEW_NAMES.join(' / ')}`);
    e.status = 400;
    throw e;
  }
  const mode = view === 'internal-candidates' ? 'exclude' : parseInternalMode(q.internal);
  const opts = v.parse(q, nowMs);
  const today = cstDayOf(nowMs);
  const key = JSON.stringify([view, mode, today, opts]);
  return { view, mode, opts, key, today, ttl: v.ttl || DEFAULT_TTL, allowUuidKey: v.allowUuidKey || null };
}

// 数据库会话时区：库不换就不会变，本进程问过一次就记住（省一趟来回）。
let DB_TZ = null;
export function _resetDbTzCache() { DB_TZ = null; }
async function dbTimeZone(q) {
  if (DB_TZ) return DB_TZ;
  const row = (await q("SELECT current_setting('TimeZone') AS tz")).rows[0] || {};
  if (row.tz) DB_TZ = row.tz;
  return row.tz || null;
}

// 内部号名单：本进程记 5 分钟（省一趟来回）。环境变量 ADMIN_OPENIDS / INTERNAL_USER_IDS 一变就重查；
//   管理员微信号对应哪个账号（user_identities）几乎不变，最多晚 5 分钟反映。只在 insights 里记，老接口照旧每次现查。
const ACC_TTL_MS = 5 * 60 * 1000;
let ACC_CACHE = null;
export function _resetInternalAccountsCache() { ACC_CACHE = null; }
async function internalAccountsCached(q) {
  const key = String(process.env.ADMIN_OPENIDS || '') + '|' + String(process.env.INTERNAL_USER_IDS || '');
  if (ACC_CACHE && ACC_CACHE.key === key && Date.now() - ACC_CACHE.at < ACC_TTL_MS) return ACC_CACHE.acc;
  const acc = await internalAccounts(q);
  ACC_CACHE = { key, at: Date.now(), acc };
  return acc;
}

// q 可以是 withReadOnly 的一条连接，也可以是 withReadOnlyLanes 的几条（带 q.broadcast / q.stats）。
export async function compute(q, prep, { nowMs, timeoutMs = STATEMENT_TIMEOUT_MS } = {}) {
  const ms = Math.max(1000, Math.min(60000, Math.floor(Number(timeoutMs) || STATEMENT_TIMEOUT_MS)));
  const setTimeoutSql = `SET LOCAL statement_timeout = ${ms}`;
  if (q.statementTimeoutMs === ms) { /* 几条连接那一版：每条 BEGIN 时已经一起设好了（省一趟来回） */ }
  else if (typeof q.broadcast === 'function') await q.broadcast(setTimeoutSql); // 几条连接每条都要设（后加的那条开工前补设）
  else await q(setTimeoutSql);
  const [tz, acc] = await Promise.all([dbTimeZone(q), internalAccountsCached(q)]);
  const tzRow = { tz };
  const ctx = {
    q,
    mode: prep.mode,
    // internal-candidates 要拿全名单去「排掉已经在名单里的」和「找同一部手机」，不随 internal= 变。
    X: prep.view === 'internal-candidates' ? acc.ids : filterIdsFor(prep.mode, acc.ids),
    ids: acc.ids,
    adminIds: acc.adminIds,
    nowMs,
    nowTs: new Date(nowMs).toISOString(),
    today: cstDayOf(nowMs),
    notes: [],
  };
  const data = await VIEWS[prep.view].run(ctx, prep.opts);
  const r = prep.opts && prep.opts.range;
  const notes = ['日界按北京时间、周从周一开始'];
  if (prep.mode === 'exclude') notes.push(acc.accounts <= 1 ? '内部号名单里现在只有 ' + acc.accounts + ' 个号（多半就是你自己）；同事 / 测试号要先认出来加进 INTERNAL_USER_IDS，见 internal-candidates' : '已排掉内部号 ' + acc.accounts + ' 个');
  if (r && r.partial) notes.push('范围包含今天，今天还没过完，数还会涨');
  const body = {
    view: prep.view,
    generatedAt: new Date(nowMs).toISOString(),
    tz: 'Asia/Shanghai',
    weekStartsOn: 'monday',
    range: r ? { from: r.from, to: r.to, days: r.days, partial: r.partial } : null,
    internal: internalMeta(prep.mode, acc),
    dbTimeZone: tzRow.tz || null, // 只拿来核「数据库会话时区是不是 UTC」；本接口的口径不依赖它
    notes: notes.concat(ctx.notes),
    ...data,
  };
  // overview 带「各块各用了多少毫秒 + 几条连接 / 几句 / 最多同时几句」，上线后量慢在哪就看这里（只有数字）。
  if (ctx.timings) body.timings = { ...ctx.timings, ...(typeof q.stats === 'function' ? { db: q.stats() } : {}) };
  return assertCleanOutput(body, { allowUuidKey: prep.allowUuidKey });
}

export { VIEW_NAMES };
export default { prepare, compute, VIEW_NAMES, STATEMENT_TIMEOUT_MS };
