// lib/insights/sql.js —— 只读统计接口的公共零件（2026-11-17）：日期换算、按名字传参、公共 SQL 片段、人数格子。
//
// 三条铁律（每个视图都靠这里守住）：
//   ① 日界一律北京时间：日期在 JS 里换成 UTC 时刻进 SQL；SQL 里按天分组一律 (created_at AT TIME ZONE 'Asia/Shanghai')::date。
//      不许用 CURRENT_DATE / now()::date —— 它们跟着数据库会话时区走（线上 Neon 是 UTC），会整体错开 8 小时。
//   ② 「今天」「现在」也由 JS 传进来（:today / :now_ts），SQL 里不调 now()：同一次请求里口径一致，测试能把时间钉死。
//   ③ 周从周一开始：date_trunc('week', <date>::timestamp)。先转成不带时区的 timestamp，免得又被会话时区带偏。

export const TZ = 'Asia/Shanghai';
const DAY_MS = 86400000;
const CST_MS = 8 * 3600 * 1000;

// ── 日期（北京时间的日历日，字符串 YYYY-MM-DD）────────────────────────────
export function cstDayOf(ms) {
  return new Date(ms + CST_MS).toISOString().slice(0, 10);
}
export function addDays(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
}
export function diffDays(a, b) { // a - b，单位天
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / DAY_MS);
}
// 北京时间这一天 0 点，对应的 UTC 时刻（ISO 串）
export function dayStartTs(day) {
  return new Date(Date.parse(day + 'T00:00:00+08:00')).toISOString();
}
export function weekStartOf(day) { // 周一
  const dow = new Date(day + 'T00:00:00Z').getUTCDay(); // 0=周日
  return addDays(day, -((dow + 6) % 7));
}
export function isDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

function bad(msg) { const e = new Error(msg); e.status = 400; return e; }

// from / to：北京时间日期，含两头。不传＝最近 defaultDays 天（到昨天为止；今天没过完不算）。
//   to＝今天 → partial:true；to 晚于今天 / from 晚于 to / 超过上限 → 400 + 一句人话。
export function parseRange(query, { nowMs, maxDays = 400, defaultDays = 28 } = {}) {
  const today = cstDayOf(nowMs);
  const pick = (k) => { const v = query && query[k]; return v === undefined || v === null || v === '' ? null : String(Array.isArray(v) ? v[0] : v).trim(); };
  const rawTo = pick('to');
  const rawFrom = pick('from');
  if (rawTo && !isDay(rawTo)) throw bad('to 要写成 YYYY-MM-DD（北京时间日期）');
  if (rawFrom && !isDay(rawFrom)) throw bad('from 要写成 YYYY-MM-DD（北京时间日期）');
  const to = rawTo || addDays(today, -1);
  const from = rawFrom || addDays(to, -(defaultDays - 1));
  if (to > today) throw bad(`结束日期不能晚于今天（今天是北京时间 ${today}）`);
  if (from > to) throw bad('开始日期晚于结束日期了');
  const days = diffDays(to, from) + 1;
  if (days > maxDays) throw bad(`一次最多看 ${maxDays} 天（现在是 ${days} 天），把范围缩小一点`);
  return {
    from, to, days, today,
    partial: to === today,
    fromTs: dayStartTs(from),
    toTs: dayStartTs(addDays(to, 1)), // 不含
  };
}

// ── 按名字传参 ────────────────────────────────────────────────────────
// SQL 里写 :name（小写字母、数字、下划线），这里换成 $1 $2 …，并且【只带用到的参数】——
//   没用到还硬带，库会拒（bind message supplies N parameters…，lib/admin-funnel.js 吃过这个亏）。
//   ::type 这种类型转换不受影响（前面是字母 / 冒号的冒号不算参数）。
const NAMED = /(?<![:\w]):([a-z_][a-z0-9_]*)/g;
export function compile(text, named) {
  const order = [];
  const pos = new Map();
  const out = text.replace(NAMED, (m, name) => {
    if (!Object.prototype.hasOwnProperty.call(named, name)) throw new Error('SQL 用到了没给的参数 :' + name);
    if (!pos.has(name)) { order.push(name); pos.set(name, order.length); }
    return '$' + pos.get(name);
  });
  return { text: out, params: order.map((n) => named[n]) };
}

// ── 人数格子：{ n, of, pct, small } ────────────────────────────────────
//   small＝分母 < 20 或 n < 3（样本太小，别看百分比）；分母 0 时 pct 为 null、pending 由调用方决定。
export function cell(n, of) {
  const nn = Number(n) || 0;
  if (of === undefined || of === null) return { n: nn, small: nn < 3 };
  const oo = Number(of) || 0;
  return { n: nn, of: oo, pct: oo > 0 ? Math.round((nn / oo) * 1000) / 10 : null, small: oo < 20 || nn < 3 };
}
export const int = (v) => (v === null || v === undefined ? 0 : Number(v) || 0);

// ── 「主动动作」口径（所有活跃类数共用 · 设计稿 §2.2，实现时按代码核过一遍）──────────
//   算：events 里 user_id 不为空的行。
//   不算：系统 / 后台替人记的——按 source 排：cron（定时任务回执）、admin / admin_provision / admin_tag_shop
//         （管理员操作，含 tag_admin_reset、anim_admin_clear 这两条名字不带 admin_ 前缀的）、skill_anim（加工厂替主人记的出片）、
//         admin_insights（本接口自己的留痕）；按名字排：admin_*、skill_clip_*、anim_admin_*、cron_send_reminders、
//         tag_landing_route（牌网址落地，不带人）、client_error（闪退脚印）。
//   tag_scan_server 要算（user_id 是扫牌的人，是他自己的动作）；claim_success、tag_bound、family_* 都算。
export const EXCLUDED_SOURCES = ['cron', 'admin', 'admin_provision', 'admin_tag_shop', 'skill_anim', 'admin_insights'];
export const EXCLUDED_EVENTS = ['skill_clip_made', 'skill_clip_failed', 'anim_admin_provision', 'anim_admin_clear',
  'cron_send_reminders', 'tag_landing_route', 'client_error'];
const lit = (arr) => arr.map((s) => {
  if (!/^[a-z0-9_]+$/.test(s)) throw new Error('口径常量里混进了不该有的字符：' + s);
  return `'${s}'`;
}).join(', ');
export function activeFilter(alias = 'e') {
  return `${alias}.user_id IS NOT NULL
    AND COALESCE(${alias}.source, '') NOT IN (${lit(EXCLUDED_SOURCES)})
    AND ${alias}.event_name NOT LIKE 'admin\\_%'
    AND ${alias}.event_name NOT IN (${lit(EXCLUDED_EVENTS)})`;
}
export { lit as sqlList };

// 「复制出来的官方宠物 / 样品」不算用户建的宠物（沿用 lib/admin-funnel.js NOT_COPY）
export const notCopy = (p = 'p') => `COALESCE(${p}.provision->>'lookFrom', '') = '' AND COALESCE(${p}.provision->>'sample', '') = ''`;

// 内部号过滤：exclude → 不在名单；include → 不过滤；only → 只在名单。
//   col 允许为空的（events.user_id 之类）由调用方自己决定 NULL 怎么算——这里只处理非空的值。
export function inScope(mode, col) {
  if (mode === 'include') return 'TRUE';
  if (mode === 'only') return `${col} = ANY(:x::uuid[])`;
  return `${col} <> ALL(:x::uuid[])`;
}
// 测试批次（录入台 / 制牌批次名以 test- 开头）：exclude / only 都排掉，include 才带上。
export function notTestBatch(mode, expr) {
  return mode === 'include' ? 'TRUE' : `COALESCE(${expr}, '') NOT LIKE 'test-%'`;
}

// 某一天（北京）——SQL 表达式
export const cstDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
export const weekOf = (dateExpr) => `date_trunc('week', (${dateExpr})::timestamp)::date`;
export const truncTo = (grain, dateExpr) => `date_trunc('${grain}', (${dateExpr})::timestamp)::date`;

// 主动动作，按人按天去重。范围用 :a_from / :a_to（UTC 时刻），调用方按需要往前多取几天。
export function actCte(mode, { name = 'act', fromParam = 'a_from', toParam = 'a_to' } = {}) {
  return `${name} AS (
    SELECT DISTINCT e.user_id AS uid, ${cstDate('e.created_at')} AS d
    FROM events e
    WHERE ${activeFilter('e')}
      AND e.created_at >= :${fromParam}::timestamptz AND e.created_at < :${toParam}::timestamptz
      AND ${inScope(mode, 'e.user_id')}
  )`;
}

// 每个人「第一次有了自己的宠物」的时刻和方式（self 自己建 / tag 拿牌建档 / claim 领走录入台的）。
//   自己建：pets 有主人、不是录入台批次、不是复制的样品；拿牌建档＝这只身上有一块 entry_used_at 不为空的牌。
//   领走：claim_codes 被这个人领走的那一刻。
//   ⚠️ 宠物被删掉后这里就没有这个人了（建档周人数会比当时少一点）；转让来的宠物按宠物本来的建档时间算——都写进 notes。
export function firstPetCte(name = 'first_pet') {
  return `${name} AS (
    SELECT uid, min(t) AS t0, (array_agg(how ORDER BY t))[1] AS how FROM (
      SELECT p.owner_id AS uid, p.created_at AS t,
             CASE WHEN EXISTS (SELECT 1 FROM pet_tags g WHERE g.pet_id = p.id AND g.entry_used_at IS NOT NULL)
                  THEN 'tag' ELSE 'self' END AS how
      FROM pets p
      WHERE p.owner_id IS NOT NULL AND COALESCE(p.provision->>'batch', '') = '' AND ${notCopy('p')}
      UNION ALL
      SELECT c.claimed_by, c.claimed_at, 'claim' FROM claim_codes c
      WHERE c.status = 'claimed' AND c.claimed_by IS NOT NULL AND c.claimed_at IS NOT NULL
    ) x GROUP BY uid
  )`;
}

// 「有宠物的人」＝现在名下有宠物（不算复制样品）或现在是某只的一家人（pet_members active）。
export function keepersCte(name = 'keepers') {
  return `${name} AS (
    SELECT p.owner_id AS uid FROM pets p WHERE p.owner_id IS NOT NULL AND ${notCopy('p')}
    UNION
    SELECT m.user_id FROM pet_members m WHERE m.status = 'active'
  )`;
}

// 懒建表在不在（pet_posts / pet_reminders / care_notes / tag_shops …）。不在就别查，返回 table:false，别 500。
//   2026-11-17 提速：「在」记在本进程里，以后不再问库（懒建表只建不删；库在境外，每问一次要来回 0.3 秒左右）。
//   「不在」不记——懒建表随时可能被别的请求建出来，下次照样现问。
const TABLE_SEEN = new Set();
export function _resetTableExistsCache() { TABLE_SEEN.clear(); }
export async function tableExists(q, name) {
  if (!/^[a-z_]+$/.test(name)) throw new Error('表名不对：' + name);
  if (TABLE_SEEN.has(name)) return true;
  const { rows } = await q(`SELECT to_regclass('public.${name}') IS NOT NULL AS ok`);
  const ok = !!(rows[0] && rows[0].ok);
  if (ok) TABLE_SEEN.add(name);
  return ok;
}

export default {
  TZ, cstDayOf, addDays, diffDays, dayStartTs, weekStartOf, isDay, parseRange, compile, cell, int,
  EXCLUDED_SOURCES, EXCLUDED_EVENTS, activeFilter, notCopy, inScope, notTestBatch, cstDate, weekOf, truncTo,
  actCte, firstPetCte, keepersCte, tableExists,
};
