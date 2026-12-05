//
// 每个视图 = parse(query, nowMs) 把参数理干净（错的抛 400）+ run(ctx, opts) 只跑 SELECT。
//   ctx = { q, mode, X, ids, adminIds, nowMs, nowTs, today, notes }：
//     q    只读事务里那条连接（lib/db.js withReadOnly），这里只写 SELECT；
//     mode exclude | include | only；X 是拿去过滤的内部号名单（include 时为空）。
// 口径全部写在各视图上方；公共片段（主动动作、建档日、有宠物的人、北京日界）在 ./sql.js。
// 🔒 结果里只有人数 / 次数 / 日期 / 批次名 / 商家名 / 物种码；people 只给代号；只有 internal-candidates 回账号编号。
import {
  addDays, diffDays, dayStartTs, weekStartOf, parseRange, compile, cell, int,
  activeFilter, notCopy, inScope, notTestBatch, cstDate, weekOf, truncTo, actCte, firstPetCte, keepersCte, tableExists,
} from './sql.js';
import { FEATURES } from './features.js';
import { codeMaker } from './privacy.js';

const V120_AT = '2026-10-13T08:57:34Z'; // 服务器开始自己记扫牌（tag_scan_server）的那一刻，同 lib/admin-funnel.js

function bad(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const one = (v) => (v === undefined || v === null || v === '' ? null : String(Array.isArray(v) ? v[0] : v).trim());
function pickEnum(query, key, allowed, def) {
  const v = one(query[key]);
  if (v === null) return def;
  if (!allowed.includes(v)) throw bad(`${key} 只能是 ${allowed.join(' / ')}`);
  return v;
}
function pickInt(query, key, def, min, max) {
  const v = one(query[key]);
  if (v === null) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${key} 要是 ${min}–${max} 之间的整数`);
  return n;
}
function pickName(query, key) {
  const v = one(query[key]);
  if (v === null) return null;
  if (v.length > 64) throw bad(`${key} 太长了（最多 64 个字）`);
  return v;
}

async function run(ctx, text, extra = {}) {
  const named = Object.assign({ x: ctx.X, now_ts: ctx.nowTs, today: ctx.today, today_end: dayStartTs(addDays(ctx.today, 1)) }, extra);
  const c = compile(text, named);
  const { rows } = await ctx.q(c.text, c.params);
  return rows;
}
const ymd = (col) => `to_char(${col}, 'YYYY-MM-DD')`;
// 允许为空的人列（events.user_id、genai_image_log.user_id）：exclude 时「没登录的」照样算，only 时只算名单里的。
function inScopeNullable(mode, col) {
  if (mode === 'include') return 'TRUE';
  if (mode === 'only') return `${col} = ANY(:x::uuid[])`;
  return `(${col} IS NULL OR ${col} <> ALL(:x::uuid[]))`;
}
function rangeParams(r) {
  return { from_ts: r.fromTs, to_ts: r.toTs, from_day: r.from, to_day: r.to };
}

// ═════════════════════════════════════════════════════════════════════
// active：每日 / 每周 / 每月打开的人数；滚动 7 / 28 天；L28 活跃天数分布
//   「打开」＝有任何主动动作（sql.js activeFilter），不只主人。app_open 只记冷启动、不记切回前台，所以偏低，
//   要和微信 We分析 对照看（我们 ≤ 微信、比例大致稳定＝埋点没坏）。
//   不给「日活 ÷ 月活」：日活个位数时一个人多来一天就跳几十个百分点。
// ═════════════════════════════════════════════════════════════════════
async function runActive(ctx, o) {
  const r = o.range;
  const g = o.grain;
  const series = await run(ctx, `
    WITH ${actCte(ctx.mode)}, ${keepersCte()},
    days AS (SELECT gs.d::date AS d FROM generate_series(:from_day::timestamp, :to_day::timestamp, interval '1 day') AS gs(d)),
    b AS (SELECT DISTINCT ${truncTo(g, 'd')} AS bucket FROM days),
    s AS (
      SELECT ${truncTo(g, 'a.d')} AS bucket,
             count(DISTINCT a.uid)::int AS users,
             count(DISTINCT a.uid) FILTER (WHERE k.uid IS NOT NULL)::int AS keepers,
             count(DISTINCT a.uid) FILTER (WHERE ${truncTo(g, cstDate('u.created_at'))} = ${truncTo(g, 'a.d')})::int AS new_users
      FROM act a JOIN users u ON u.id = a.uid LEFT JOIN keepers k ON k.uid = a.uid
      GROUP BY 1
    )
    SELECT ${ymd('b.bucket')} AS bucket, COALESCE(s.users, 0)::int AS users, COALESCE(s.keepers, 0)::int AS keepers,
           COALESCE(s.new_users, 0)::int AS new_users
    FROM b LEFT JOIN s ON s.bucket = b.bucket ORDER BY b.bucket`,
  { a_from: r.fromTs, a_to: r.toTs, ...rangeParams(r) });

  const ext = { a_from: dayStartTs(addDays(r.from, -27)), a_to: r.toTs, ...rangeParams(r) };
  const rolling = await run(ctx, `
    WITH ${actCte(ctx.mode)},
    days AS (SELECT gs.d::date AS d FROM generate_series(:from_day::timestamp, :to_day::timestamp, interval '1 day') AS gs(d))
    SELECT ${ymd('days.d')} AS day,
           count(DISTINCT a.uid) FILTER (WHERE a.d = days.d)::int AS dau,
           count(DISTINCT a.uid) FILTER (WHERE a.d > days.d - 7)::int AS wau7,
           count(DISTINCT a.uid)::int AS mau28
    FROM days LEFT JOIN act a ON a.d > days.d - 28 AND a.d <= days.d
    GROUP BY days.d ORDER BY days.d`, ext);
  const hist = await run(ctx, `
    WITH ${actCte(ctx.mode)}
    SELECT days::int AS days, count(*)::int AS users FROM (
      SELECT uid, count(*) AS days FROM act WHERE d > :to_day::date - 28 AND d <= :to_day::date GROUP BY uid
    ) t GROUP BY days ORDER BY days`, ext);
  const anon = await run(ctx, `
    SELECT count(*)::int AS n FROM events e
    WHERE e.event_name = 'app_open' AND e.user_id IS NULL AND e.created_at >= :from_ts::timestamptz AND e.created_at < :to_ts::timestamptz`,
  rangeParams(r));

  const bucketEnd = (b) => (g === 'day' ? b : g === 'week' ? addDays(b, 6)
    : addDays(new Date(Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)), 1)).toISOString().slice(0, 10), -1));
  return {
    grain: g,
    series: series.map((x) => ({
      bucket: x.bucket, users: int(x.users), keepers: int(x.keepers), newUsers: int(x.new_users),
      ...((x.bucket < r.from || bucketEnd(x.bucket) > r.to || (r.partial && bucketEnd(x.bucket) >= r.to)) ? { partial: true } : {}),
    })),
    rolling: rolling.map((x) => ({ day: x.day, dau: int(x.dau), wau7: int(x.wau7), mau28: int(x.mau28) })),
    l28: { endDay: r.to, hist: hist.map((x) => ({ days: int(x.days), users: int(x.users) })) },
    anonOnly: { note: '只有本机随机号、没有账号的冷启动（不进上面的人数）', events: int(anon[0] && anon[0].n) },
  };
}

// ═════════════════════════════════════════════════════════════════════
// cohorts：建档周分批回访表（by=keeper，默认）/ 第一次打开周分批（by=first_open，拿去和 We分析「新增留存」对照）
//   d8_30＝第 8–30 天任一天；d7plus＝第 7 天或以后任一天（到今天为止）；d7 / d30＝恰好那一天（只给对齐 We分析 用）。
//   🔴 分母只算已经走完那一段的人（今天没过完不算走完），分子也只在这些人里数；走不完的整格 pending:true。
//   为什么主表用区间不用「恰好第 N 天」：一批只有几个到几十个人，恰好第 7 天几乎永远是 0，看不出东西（设计稿 R2）。
// ═════════════════════════════════════════════════════════════════════
async function runCohorts(ctx, o) {
  const r = o.range;
  const base = o.by === 'keeper'
    ? `${firstPetCte()},
       c AS (SELECT f.uid, ${cstDate('f.t0')} AS d0, f.how FROM first_pet f
             WHERE f.t0 >= :from_ts::timestamptz AND f.t0 < :to_ts::timestamptz AND ${inScope(ctx.mode, 'f.uid')})`
    : `c AS (SELECT u.id AS uid, ${cstDate('u.created_at')} AS d0, 'first_open'::text AS how FROM users u
             WHERE u.created_at >= :from_ts::timestamptz AND u.created_at < :to_ts::timestamptz AND ${inScope(ctx.mode, 'u.id')})`;
  const rows = await run(ctx, `
    WITH ${base}, ${actCte(ctx.mode)},
    per AS (
      SELECT c.uid, c.d0, c.how,
             bool_or(a.d - c.d0 = 1) AS r1, bool_or(a.d - c.d0 BETWEEN 2 AND 7) AS r2_7, bool_or(a.d - c.d0 BETWEEN 8 AND 30) AS r8_30,
             bool_or(a.d - c.d0 >= 7) AS r7plus, bool_or(a.d - c.d0 = 7) AS r7, bool_or(a.d - c.d0 = 30) AS r30
      FROM c LEFT JOIN act a ON a.uid = c.uid AND a.d > c.d0
      GROUP BY c.uid, c.d0, c.how
    )
    SELECT ${ymd(truncTo(o.grain, 'd0'))} AS cohort, count(*)::int AS size,
      count(*) FILTER (WHERE how = 'self')::int AS self, count(*) FILTER (WHERE how = 'claim')::int AS claim,
      count(*) FILTER (WHERE how = 'tag')::int AS tag,
      count(*) FILTER (WHERE d0 + 1 < :today::date)::int AS d1_of,
      count(*) FILTER (WHERE d0 + 1 < :today::date AND r1)::int AS d1,
      count(*) FILTER (WHERE d0 + 7 < :today::date)::int AS d2_7_of,
      count(*) FILTER (WHERE d0 + 7 < :today::date AND r2_7)::int AS d2_7,
      count(*) FILTER (WHERE d0 + 30 < :today::date)::int AS d8_30_of,
      count(*) FILTER (WHERE d0 + 30 < :today::date AND r8_30)::int AS d8_30,
      count(*) FILTER (WHERE d0 + 7 <= :today::date)::int AS d7plus_of,
      count(*) FILTER (WHERE d0 + 7 <= :today::date AND r7plus)::int AS d7plus,
      count(*) FILTER (WHERE d0 + 7 < :today::date)::int AS d7_of,
      count(*) FILTER (WHERE d0 + 7 < :today::date AND r7)::int AS d7,
      count(*) FILTER (WHERE d0 + 30 < :today::date)::int AS d30_of,
      count(*) FILTER (WHERE d0 + 30 < :today::date AND r30)::int AS d30
    FROM per GROUP BY 1 ORDER BY 1`,
  { ...rangeParams(r), a_from: r.fromTs, a_to: dayStartTs(addDays(ctx.today, 1)) });
  const c2 = (n, of) => (int(of) ? cell(n, of) : { n: 0, of: 0, pct: null, small: true, pending: true });
  if (o.by === 'keeper') ctx.notes.push('建档日＝第一次有了自己的宠物（自己建 / 拿牌建档 / 领走录入台的）；宠物删掉后这个人就不在表里了，转让来的宠物按宠物原本的建档时间算');
  return {
    by: o.by, grain: o.grain, today: ctx.today,
    labels: { d1: '次日', d2_7: '第 2–7 天', d8_30: '第 8–30 天', d7plus: '第 7 天及以后', d7: '恰好第 7 天', d30: '恰好第 30 天' },
    rows: rows.map((x) => ({
      cohort: x.cohort, size: int(x.size),
      ...(o.by === 'keeper' ? { how: { self: int(x.self), claim: int(x.claim), tag: int(x.tag) } } : {}),
      d1: c2(x.d1, x.d1_of), d2_7: c2(x.d2_7, x.d2_7_of), d8_30: c2(x.d8_30, x.d8_30_of),
      d7plus: c2(x.d7plus, x.d7plus_of), d7: c2(x.d7, x.d7_of), d30: c2(x.d30, x.d30_of),
    })),
  };
}

// ═════════════════════════════════════════════════════════════════════
// funnel（preset=new，按第一次打开周分批）：第一次打开 → 点生成 → 拿到形象 → 建档 → 换一天又回来
//   🔴 按顺序算：每一步必须不早于上一步、且不超过 window 天（老的 /api/admin/stats 漏斗用 bool_or 不看先后，这里改掉）。
//   拿到形象＝genai_image_log 成功（不算 mock、不算管理员试模型 trial；v95 起才有）或 generation_result 成功埋点（之前的）。
//   回来＝建档后第 1–7 天有主动动作；分母只算 7 天已经走完的。
//   firstOpenAsVisitor＝第一次打开当天就在看别人家宠物 / 扫牌的（多半是路人，不是来建档的；真正的入口场景要等埋点 A1）。
//   keeperAnyPath＝30 天内用任何方式（含领走录入台的、拿牌建档的）有了宠物的人——不走「点生成」那条路的人在顺序漏斗里会掉在第 2 步。
// ═════════════════════════════════════════════════════════════════════
async function runFunnel(ctx, o) {
  const r = o.range;
  const rows = await run(ctx, `
    WITH ${firstPetCte()},
    s1 AS (SELECT u.id AS uid, u.created_at AS t1 FROM users u
           WHERE u.created_at >= :from_ts::timestamptz AND u.created_at < :to_ts::timestamptz AND ${inScope(ctx.mode, 'u.id')}),
    s2 AS (SELECT s1.uid, min(e.created_at) AS t2 FROM s1 JOIN events e ON e.user_id = s1.uid
           AND e.event_name = 'click_generate' AND e.created_at >= s1.t1 AND e.created_at < s1.t1 + make_interval(days => :win::int)
           GROUP BY s1.uid),
    img AS (
      SELECT g.user_id AS uid, g.created_at AS t FROM genai_image_log g
      WHERE g.ok AND NOT g.mock AND COALESCE(g.mode, '') <> 'trial' AND g.user_id IS NOT NULL
      UNION ALL
      SELECT e.user_id, e.created_at FROM events e
      WHERE e.event_name = 'generation_result' AND e.payload->>'ok' = 'true' AND e.user_id IS NOT NULL
    ),
    s3 AS (SELECT s2.uid, min(i.t) AS t3 FROM s2 JOIN img i ON i.uid = s2.uid
           AND i.t >= s2.t2 AND i.t < s2.t2 + make_interval(days => :win::int) GROUP BY s2.uid),
    s4 AS (SELECT s3.uid, f.t0 AS t4 FROM s3 JOIN first_pet f ON f.uid = s3.uid
           AND f.t0 >= s3.t3 AND f.t0 < s3.t3 + make_interval(days => :win::int)),
    ${actCte(ctx.mode)},
    s5 AS (SELECT s4.uid, (${cstDate('s4.t4')} + 7 < :today::date) AS done,
                  bool_or(a.d BETWEEN ${cstDate('s4.t4')} + 1 AND ${cstDate('s4.t4')} + 7) AS back
           FROM s4 LEFT JOIN act a ON a.uid = s4.uid GROUP BY s4.uid, s4.t4),
    vis AS (SELECT DISTINCT s1.uid FROM s1 JOIN events e ON e.user_id = s1.uid
            AND e.event_name IN ('visitor_load', 'tag_scan_server', 'tag_scan') AND ${cstDate('e.created_at')} = ${cstDate('s1.t1')}),
    anyk AS (SELECT DISTINCT s1.uid FROM s1 JOIN first_pet f ON f.uid = s1.uid AND f.t0 >= s1.t1 AND f.t0 < s1.t1 + interval '30 days')
    SELECT ${ymd(weekOf(cstDate('s1.t1')))} AS cohort,
           count(*)::int AS n1, count(s2.uid)::int AS n2, count(s3.uid)::int AS n3, count(s4.uid)::int AS n4,
           count(*) FILTER (WHERE s5.done)::int AS n5_of,
           count(*) FILTER (WHERE s5.done AND s5.back)::int AS n5,
           count(*) FILTER (WHERE s5.uid IS NOT NULL AND NOT s5.done)::int AS n5_pending,
           count(vis.uid)::int AS as_visitor, count(anyk.uid)::int AS any_keeper,
           max(s1.t1) AS last_t1
    FROM s1 LEFT JOIN s2 ON s2.uid = s1.uid LEFT JOIN s3 ON s3.uid = s1.uid LEFT JOIN s4 ON s4.uid = s1.uid
         LEFT JOIN s5 ON s5.uid = s1.uid LEFT JOIN vis ON vis.uid = s1.uid LEFT JOIN anyk ON anyk.uid = s1.uid
    GROUP BY 1 ORDER BY 1`,
  { ...rangeParams(r), win: o.window, a_from: r.fromTs, a_to: dayStartTs(addDays(ctx.today, 1)) });
  // 一批里最晚进来的人，走完四步最多要 3 个 window + 8 天；还没走完的那批标 partial（数还会涨）。
  const openDays = 3 * o.window + 8;
  ctx.notes.push('漏斗按顺序算：每一步不早于上一步、且不超过 ' + o.window + ' 天；第一步里混着看别人家宠物的路人，见 firstOpenAsVisitor');
  return {
    preset: 'new', window: o.window,
    rows: rows.map((x) => ({
      cohort: x.cohort,
      ...(diffDays(ctx.today, addDays(x.cohort, 6)) < openDays ? { partial: true } : {}),
      steps: [
        { key: 'first_open', ...cell(x.n1) },
        { key: 'click_generate', ...cell(x.n2, x.n1) },
        { key: 'got_image', ...cell(x.n3, x.n2) },
        { key: 'keeper', ...cell(x.n4, x.n3) },
        { key: 'came_back', ...cell(x.n5, x.n5_of), pendingPeople: int(x.n5_pending) },
      ],
      firstOpenAsVisitor: int(x.as_visitor),
      keeperAnyPath: int(x.any_keeper),
    })),
  };
}

// ═════════════════════════════════════════════════════════════════════
// features：各功能用过的人 / 用过 2 天以上（主数）/ 核心动作做过 2 次以上 / 平均几天 / 天数分布
//   人数、天数按这个功能的全部信号算（按人 + 北京日去重）；「次数」只按核心动作（见 ./features.js）。
// ═════════════════════════════════════════════════════════════════════
const FEATURE_CONDS = `(m.cond = ''
      OR (m.cond = 'not_owner_role' AND COALESCE(e.payload->>'role', '') <> 'owner')
      OR (m.cond = 'visit_other' AND COALESCE(e.payload->>'ok', 'true') <> 'false'
          AND NOT EXISTS (SELECT 1 FROM pets px WHERE px.id = e.pet_id AND px.owner_id = e.user_id)))`;
const TABLE_SIGNAL_SQL = {
  pet_posts: (mode) => `SELECT f.key, t.owner_id AS uid, ${cstDate('t.created_at')} AS d, f.core FROM pet_posts t, tsig f
      WHERE f.tbl = 'pet_posts' AND t.source = 'user' AND t.owner_id IS NOT NULL
        AND t.created_at >= :from_ts::timestamptz AND t.created_at < :to_ts::timestamptz AND ${inScope(mode, 't.owner_id')}`,
  pet_logs: (mode) => `SELECT f.key, t.owner_id, ${cstDate('t.created_at')}, f.core FROM pet_logs t, tsig f
      WHERE f.tbl = 'pet_logs' AND t.owner_id IS NOT NULL
        AND t.created_at >= :from_ts::timestamptz AND t.created_at < :to_ts::timestamptz AND ${inScope(mode, 't.owner_id')}`,
  boarding_tokens: (mode) => `SELECT f.key, t.owner_id, ${cstDate('t.created_at')}, f.core FROM boarding_tokens t, tsig f
      WHERE f.tbl = 'boarding_tokens' AND t.owner_id IS NOT NULL
        AND t.created_at >= :from_ts::timestamptz AND t.created_at < :to_ts::timestamptz AND ${inScope(mode, 't.owner_id')}`,
  pet_members: (mode) => `SELECT f.key, t.user_id, ${cstDate('t.created_at')}, f.core FROM pet_members t, tsig f
      WHERE f.tbl = 'pet_members'
        AND t.created_at >= :from_ts::timestamptz AND t.created_at < :to_ts::timestamptz AND ${inScope(mode, 't.user_id')}`,
  pet_reminders: (mode) => `SELECT f.key, t.owner_id, ${cstDate('t.read_at')}, f.core FROM pet_reminders t, tsig f
      WHERE f.tbl = 'pet_reminders' AND t.read_at IS NOT NULL
        AND t.read_at >= :from_ts::timestamptz AND t.read_at < :to_ts::timestamptz AND ${inScope(mode, 't.owner_id')}`,
};
// 功能明细的 fe(key, uid, d, core)。uidsParam：只看这几个人（people 视图用）。
async function featureEventsSql(ctx, { uidsParam = null } = {}) {
  const sig = [];
  const want = [];
  for (const f of FEATURES) {
    for (const s of f.signals) sig.push(`('${f.key}', '${s.ev}', ${s.core ? 'true' : 'false'}, '${s.src || ''}', '${s.cond || ''}')`);
    for (const t of f.tables || []) {
      if (!TABLE_SIGNAL_SQL[t.table]) throw new Error('功能表里的表没有对应查询：' + t.table);
      want.push({ key: f.key, table: t.table, core: !!t.core });
    }
  }
  // 几张表在不在一起问（2026-11-17 提速：原来一张一张排队问）；顺序照功能表，结果和原来一样
  const have = await Promise.all(want.map((t) => tableExists(ctx.q, t.table)));
  const tsig = want.filter((t, i) => have[i]);
  const uidCond = (col) => (uidsParam ? ` AND ${col} = ANY(:${uidsParam}::uuid[])` : '');
  const parts = [`SELECT m.key, e.user_id AS uid, ${cstDate('e.created_at')} AS d, m.core
      FROM events e JOIN m ON m.ev = e.event_name
      WHERE e.user_id IS NOT NULL AND e.created_at >= :from_ts::timestamptz AND e.created_at < :to_ts::timestamptz
        AND ${inScope(ctx.mode, 'e.user_id')}${uidCond('e.user_id')}
        AND (m.src = '' OR COALESCE(e.source, '') = m.src) AND ${FEATURE_CONDS}`];
  const seenTables = new Set();
  for (const t of tsig) {
    if (seenTables.has(t.table)) continue;
    seenTables.add(t.table);
    const col = t.table === 'pet_members' ? 't.user_id' : 't.owner_id';
    parts.push(TABLE_SIGNAL_SQL[t.table](ctx.mode) + uidCond(col));
  }
  const tsigValues = tsig.length
    ? tsig.map((t) => `('${t.key}', '${t.table}', ${t.core ? 'true' : 'false'})`).join(', ')
    : `(''::text, ''::text, false)`;
  return `m(key, ev, core, src, cond) AS (VALUES ${sig.join(', ')}),
    tsig(key, tbl, core) AS (VALUES ${tsigValues}),
    fe AS (${parts.join('\n      UNION ALL\n      ')})`;
}

async function runFeatures(ctx, o) {
  const r = o.range;
  const fe = await featureEventsSql(ctx);
  const keepJoin = o.scope === 'keepers' ? 'JOIN keepers k ON k.uid = fe.uid' : '';
  const [rows, base] = await Promise.all([run(ctx, `
    WITH ${fe}, ${keepersCte()},
    per AS (SELECT fe.key, fe.uid, count(DISTINCT fe.d) AS days, count(*) FILTER (WHERE fe.core) AS acts
            FROM fe ${keepJoin} GROUP BY fe.key, fe.uid)
    SELECT key, count(*)::int AS users, count(*) FILTER (WHERE days >= 2)::int AS users2d,
           count(*) FILTER (WHERE acts >= 2)::int AS users2x, COALESCE(sum(acts), 0)::int AS actions,
           round(avg(days)::numeric, 1)::float8 AS avg_days,
           count(*) FILTER (WHERE days = 1)::int AS h1, count(*) FILTER (WHERE days = 2)::int AS h2,
           count(*) FILTER (WHERE days >= 3)::int AS h3
    FROM per GROUP BY key`, rangeParams(r)), run(ctx, `
    WITH ${actCte(ctx.mode)}, ${keepersCte()}
    SELECT count(DISTINCT a.uid)::int AS active, count(DISTINCT a.uid) FILTER (WHERE k.uid IS NOT NULL)::int AS keepers
    FROM act a LEFT JOIN keepers k ON k.uid = a.uid`, { a_from: r.fromTs, a_to: r.toTs })]);
  const by = Object.fromEntries(rows.map((x) => [x.key, x]));
  ctx.notes.push('「用过 2 天以上」是主数；「2 次以上」只数核心动作（一次打开页面会连发几条看过的埋点，按它数次会虚高）');
  return {
    scope: o.scope,
    base: { activeUsers: int(base[0] && base[0].active), keepers: int(base[0] && base[0].keepers) },
    rows: FEATURES.map((f) => {
      const x = by[f.key] || {};
      return {
        key: f.key, name: f.name, users: int(x.users), users2d: int(x.users2d), users2x: int(x.users2x),
        actions: int(x.actions), avgDays: x.avg_days == null ? null : Number(x.avg_days),
        daysHist: { 1: int(x.h1), 2: int(x.h2), '3+': int(x.h3) },
      };
    }),
  };
}

// ═════════════════════════════════════════════════════════════════════
// people：最活跃 N 人的匿名摘要和 28 天轨迹
//   🔒 只给白名单字段：代号（HMAC，见 ./privacy.js）、第一次打开周、建档周、怎么建的、宠物只数和物种码、
//      是不是一家人、绑没绑牌、活跃天数 / 次数、几天前来过、28 格轨迹、各功能天数、里程碑（建档后第几天）。
//   🔒 不接受任何渠道 / 批次 / 店 / 宠物筛选（一家店只有一个客人时，叠加就等于点名）；internal 只能是 exclude。
// ═════════════════════════════════════════════════════════════════════
const SPECIES_CODES = new Set(['cat', 'dog', 'rabbit', 'hamster', 'guineapig', 'chinchilla', 'bird', 'turtle', 'reptile', 'fish', 'ferret', 'other']);
async function runPeople(ctx, o) {
  const make = codeMaker();
  if (!make) throw bad('people 视图要服务器密钥（JWT_SECRET）才能出代号，现在没配，不给（绝不退回用账号编号）', 503);
  const r = o.range;
  const stripFrom = addDays(r.to, -27);
  const actFrom = stripFrom < r.from ? stripFrom : r.from;
  const order = o.sort === 'actions' ? 'cnt.acts DESC, per.days DESC' : 'per.days DESC, cnt.acts DESC';
  const top = await run(ctx, `
    WITH ${actCte(ctx.mode)},
    per AS (SELECT uid, count(*)::int AS days, max(d) AS last_d FROM act GROUP BY uid),
    cnt AS (SELECT e.user_id AS uid, count(*)::int AS acts FROM events e
            WHERE ${activeFilter('e')} AND e.created_at >= :a_from::timestamptz AND e.created_at < :a_to::timestamptz
              AND ${inScope(ctx.mode, 'e.user_id')} GROUP BY e.user_id)
    SELECT per.uid::text AS uid, per.days, cnt.acts, ${ymd('per.last_d')} AS last_d, (SELECT count(*) FROM per)::int AS total
    FROM per JOIN cnt ON cnt.uid = per.uid ORDER BY ${order}, per.uid LIMIT :n`,
  { a_from: r.fromTs, a_to: r.toTs, n: o.n });
  const total = top.length ? int(top[0].total) : 0;
  const uids = top.map((x) => x.uid);
  if (!uids.length) return { n: o.n, sort: o.sort, totalActive: 0, small: true, rows: [] };

  const strip = await run(ctx, `
    WITH ${actCte(ctx.mode)}
    SELECT uid::text AS uid, ${ymd('d')} AS d FROM act WHERE uid = ANY(:uids::uuid[]) AND d >= :strip_from::date AND d <= :to_day::date`,
  { a_from: dayStartTs(actFrom), a_to: r.toTs, uids, strip_from: stripFrom, to_day: r.to });
  const fe = await featureEventsSql(ctx, { uidsParam: 'uids' });
  const feat = await run(ctx, `
    WITH ${fe}
    SELECT uid::text AS uid, key, count(DISTINCT d)::int AS days FROM fe GROUP BY uid, key`,
  { ...rangeParams(r), uids });
  const info = await run(ctx, `
    WITH ${firstPetCte()}
    SELECT u.id::text AS uid,
      ${ymd(weekOf(cstDate('u.created_at')))} AS since,
      ${ymd(weekOf(cstDate('f.t0')))} AS keeper_week, f.how,
      ${ymd(cstDate('f.t0'))} AS keeper_day,
      (SELECT count(*) FROM pets p WHERE p.owner_id = u.id AND ${notCopy('p')})::int AS pets,
      (SELECT array_agg(DISTINCT lower(COALESCE(p.species, ''))) FROM pets p WHERE p.owner_id = u.id AND ${notCopy('p')}) AS species,
      EXISTS (SELECT 1 FROM pet_members m WHERE m.user_id = u.id AND m.status = 'active') AS family,
      EXISTS (SELECT 1 FROM pet_tags g JOIN pets p ON p.id = g.pet_id WHERE p.owner_id = u.id AND g.status = 'bound') AS tag_bound,
      (SELECT ${cstDate('min(t)')} - ${cstDate('f.t0')} FROM (
          SELECT e.created_at AS t FROM events e WHERE e.event_name = 'tag_bound' AND e.source = 'pet_tag' AND e.user_id = u.id
          UNION ALL SELECT g.bound_at FROM pet_tags g JOIN pets p ON p.id = g.pet_id WHERE p.owner_id = u.id AND g.bound_at IS NOT NULL
        ) tb) AS m_tag,
      (SELECT ${cstDate('min(e.created_at)')} - ${cstDate('f.t0')} FROM events e JOIN pets p ON p.id = e.pet_id
        WHERE e.event_name = 'tag_scan_server' AND p.owner_id = u.id AND e.user_id IS DISTINCT FROM u.id
          AND ${inScopeNullable(ctx.mode, 'e.user_id')}) AS m_scanned
    FROM users u LEFT JOIN first_pet f ON f.uid = u.id
    WHERE u.id = ANY(:uids::uuid[])`, { uids });

  const stripBy = new Map();
  for (const x of strip) { if (!stripBy.has(x.uid)) stripBy.set(x.uid, new Set()); stripBy.get(x.uid).add(x.d); }
  const featBy = new Map();
  for (const x of feat) { if (!featBy.has(x.uid)) featBy.set(x.uid, []); featBy.get(x.uid).push({ key: x.key, days: int(x.days) }); }
  const infoBy = new Map(info.map((x) => [x.uid, x]));
  const rows = top.map((t) => {
    const i = infoBy.get(t.uid) || {};
    const set = stripBy.get(t.uid) || new Set();
    let s = '';
    for (let k = 0; k < 28; k++) s += set.has(addDays(stripFrom, k)) ? '■' : '□';
    const milestones = [];
    if (i.keeper_day) {
      milestones.push({ what: 'keeper', day: 0 });
      if (i.m_tag !== null && i.m_tag !== undefined) milestones.push({ what: 'tag_bound', day: int(i.m_tag) });
      if (i.m_scanned !== null && i.m_scanned !== undefined) milestones.push({ what: 'first_scanned_by_other', day: int(i.m_scanned) });
      milestones.sort((a, b) => a.day - b.day);
    }
    const species = Array.from(new Set((i.species || []).map((sp) => (SPECIES_CODES.has(sp) ? sp : 'other')))).filter(Boolean).sort();
    return {
      code: make(t.uid),
      since: i.since || null,
      keeperWeek: i.keeper_week || null,
      how: i.how || 'none',
      pets: int(i.pets), species: int(i.pets) ? species : [],
      family: !!i.family, tagBound: !!i.tag_bound,
      activeDays: int(t.days), actions: int(t.acts),
      lastActiveDaysAgo: t.last_d ? diffDays(ctx.today, t.last_d) : null,
      strip: s,
      features: (featBy.get(t.uid) || []).sort((a, b) => b.days - a.days || (a.key < b.key ? -1 : 1)),
      milestones,
    };
  });
  ctx.notes.push('代号由服务器密钥算出，同一个人每次都一样；密钥换了代号全变。轨迹 28 格左旧右新，■＝那天来过');
  return { n: o.n, sort: o.sort, totalActive: total, small: total < 3, stripEnds: r.to, rows };
}

// ═════════════════════════════════════════════════════════════════════
// reach：被主人以外的人用过的档案
//   「别人」＝不是这只的主人、不是它现在的一家人（一家人这条渠道本身除外）、不是内部号（exclude 时）。
//   宠物排掉内部号名下的（exclude）和复制样品。照护卡被打开 / 照护记录不带人，按宠物算。
//   扫牌：2026-10-13 起服务器自己记（tag_scan_server）才准；之前只有手机埋点，不在这里相加。
// ═════════════════════════════════════════════════════════════════════
async function reachBaseSql(ctx) {
  const care = await tableExists(ctx.q, 'care_notes');
  const whoInternal = ctx.mode === 'exclude' ? 'AND o.who <> ALL(:x::uuid[])' : '';
  return `o AS (
      SELECT e.pet_id, e.user_id AS who, e.created_at AS t, 'tag_scan'::text AS ch FROM events e
      WHERE e.event_name = 'tag_scan_server' AND e.pet_id IS NOT NULL
      UNION ALL
      SELECT e.pet_id, e.user_id, e.created_at, 'visit' FROM events e
      WHERE e.event_name = 'visitor_load' AND COALESCE(e.payload->>'ok', 'true') <> 'false' AND e.pet_id IS NOT NULL
      UNION ALL
      SELECT e.pet_id, NULL::uuid, e.created_at, 'boarding_open' FROM events e
      WHERE e.event_name = 'boarding_card_opened' AND e.pet_id IS NOT NULL
      ${care ? `UNION ALL
      SELECT n.pet_id, NULL::uuid, n.created_at, 'care_note' FROM care_notes n WHERE n.author_kind = 'sitter' AND n.hidden_at IS NULL` : ''}
      UNION ALL
      SELECT m.pet_id, m.user_id, m.created_at, 'family' FROM pet_members m
      UNION ALL
      SELECT f.pet_id, f.follower_id, f.created_at, 'follow' FROM pet_follows f
      UNION ALL
      SELECT c.pet_id, c.viewer_id, c.created_at, 'collect' FROM card_collections c
    ),
    ok AS (
      SELECT o.pet_id, o.who, o.t, o.ch FROM o JOIN pets p ON p.id = o.pet_id
      WHERE p.owner_id IS NOT NULL AND ${notCopy('p')} AND ${inScope(ctx.mode, 'p.owner_id')}
        AND (o.who IS NULL OR (o.who <> p.owner_id ${whoInternal}
             AND (o.ch = 'family' OR NOT EXISTS (
               SELECT 1 FROM pet_members m WHERE m.pet_id = p.id AND m.user_id = o.who AND m.status = 'active'))))
    ),
    firsts AS (SELECT pet_id, min(t) AS t FROM ok GROUP BY pet_id)`;
}
async function runReach(ctx, o) {
  const r = o.range;
  const base = await reachBaseSql(ctx);
  // 三句互不依赖，一起发（2026-11-17 提速）
  const [tot, byCh, byWeek] = await Promise.all([run(ctx, `
    WITH ${base}
    SELECT (SELECT count(*) FROM firsts)::int AS total,
           (SELECT count(*) FROM firsts WHERE t >= :from_ts::timestamptz AND t < :to_ts::timestamptz)::int AS new_in_range`, rangeParams(r)), run(ctx, `
    WITH ${base}
    SELECT ch, count(DISTINCT pet_id) FILTER (WHERE t >= :from_ts::timestamptz AND t < :to_ts::timestamptz)::int AS pets,
           count(DISTINCT who) FILTER (WHERE t >= :from_ts::timestamptz AND t < :to_ts::timestamptz)::int AS people,
           count(*) FILTER (WHERE t >= :from_ts::timestamptz AND t < :to_ts::timestamptz)::int AS times,
           count(DISTINCT pet_id)::int AS pets_all
    FROM ok GROUP BY ch ORDER BY ch`, rangeParams(r)), run(ctx, `
    WITH ${base}
    SELECT ${ymd(weekOf(cstDate('t')))} AS week, count(*)::int AS n FROM firsts
    WHERE t >= :from_ts::timestamptz AND t < :to_ts::timestamptz GROUP BY 1 ORDER BY 1`, rangeParams(r))]);
  ctx.notes.push('扫牌从 2026-10-13 起服务器自己记才准，之前只有手机埋点、不在这里相加；照护卡被打开 / 照护记录不带人，只按宠物算');
  const CH = ['tag_scan', 'visit', 'boarding_open', 'care_note', 'family', 'follow', 'collect'];
  const m = Object.fromEntries(byCh.map((x) => [x.ch, x]));
  return {
    pets: { total: int(tot[0] && tot[0].total), newInRange: int(tot[0] && tot[0].new_in_range) },
    byChannel: CH.map((k) => ({ key: k, pets: int(m[k] && m[k].pets), people: int(m[k] && m[k].people), times: int(m[k] && m[k].times), petsAllTime: int(m[k] && m[k].pets_all) })),
    byWeek: byWeek.map((x) => ({ week: x.week, newPets: int(x.n) })),
    tagScanServerSince: V120_AT,
  };
}

// ═════════════════════════════════════════════════════════════════════
//   牌：出了几块 → 现在绑着 / 绑过 / 挂失 → 因牌建档 → 绑满 7 天后主人还回来 → 被别人扫过
//   录入台：录入几只 → 发了领取码 → 领走 → 领满 7 天后主人还回来 → 领走后发过日常 → 后来又绑了牌
//   测试批次（test- 开头）exclude / only 都排掉，include 才带上。
// ═════════════════════════════════════════════════════════════════════
async function runChannels(ctx, o) {
  const out = { kind: o.kind, gaps: ['给出去几块、给了哪家、卖还是送、付没付钱：库里没有（缺渠道台账，要先定字段），handedOut 一律为 null'] };
  const ownerOk = (col) => `(${col} IS NULL OR ${inScope(ctx.mode, col)})`;
  const back = (ownerCol, sinceCol) => `EXISTS (SELECT 1 FROM events e WHERE e.user_id = ${ownerCol}
      AND e.created_at >= ${sinceCol} + interval '7 days' AND ${activeFilter('e')})`;
  if (o.kind !== 'provision') {
    const shops = await tableExists(ctx.q, 'tag_shops');
    const shopCol = shops ? `COALESCE(s.shop_name, '(未标店)')` : `'(未标店)'::text`;
    const where = [notTestBatch(ctx.mode, 'g.batch')];
    if (o.batch) where.push('g.batch = :batch');
    if (o.shop) where.push(`${shopCol} = :shop`);
    const scannedWho = ctx.mode === 'exclude' ? 'AND (e.user_id IS NULL OR e.user_id <> ALL(:x::uuid[]))' : '';
    const rows = await run(ctx, `
      WITH t AS (
        SELECT g.tag_id, ${shopCol} AS shop, COALESCE(g.batch, '(无批次)') AS batch, g.status, g.pet_id,
               g.bound_at, g.unbound_at, g.entry_used_at, p.owner_id, p.created_at AS pet_at
        FROM pet_tags g ${shops ? 'LEFT JOIN tag_shops s ON s.tag_id = g.tag_id' : ''} LEFT JOIN pets p ON p.id = g.pet_id
        WHERE ${where.join(' AND ')}
      )
      SELECT shop, batch, GROUPING(shop, batch)::int AS lvl,
        count(*)::int AS minted,
        count(*) FILTER (WHERE status = 'bound' AND pet_id IS NOT NULL AND ${ownerOk('owner_id')})::int AS bound,
        count(*) FILTER (WHERE (bound_at IS NOT NULL OR unbound_at IS NOT NULL) AND ${ownerOk('owner_id')})::int AS ever_bound,
        count(*) FILTER (WHERE status = 'lost')::int AS lost,
        count(*) FILTER (WHERE status = 'bound' AND owner_id IS NOT NULL AND ${ownerOk('owner_id')} AND (entry_used_at IS NOT NULL
                         OR abs(extract(epoch FROM pet_at - bound_at)) <= 86400))::int AS new_keepers,
        count(*) FILTER (WHERE status = 'bound' AND owner_id IS NOT NULL AND ${ownerOk('owner_id')}
                         AND bound_at <= :now_ts::timestamptz - interval '7 days')::int AS back7_of,
        count(*) FILTER (WHERE status = 'bound' AND owner_id IS NOT NULL AND ${ownerOk('owner_id')}
                         AND bound_at <= :now_ts::timestamptz - interval '7 days' AND ${back('t.owner_id', 't.bound_at')})::int AS back7,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM events e WHERE e.event_name = 'tag_scan_server'
                         AND e.payload->>'tagId' = t.tag_id AND e.user_id IS DISTINCT FROM t.owner_id ${scannedWho}))::int AS scanned
      FROM t GROUP BY ROLLUP(shop, batch) ORDER BY lvl, shop, batch`,
    { batch: o.batch, shop: o.shop });
    const fmt = (x) => ({
      shop: x.shop, batch: x.batch, minted: int(x.minted), handedOut: null, bound: int(x.bound), everBound: int(x.ever_bound),
      lost: int(x.lost), newKeepers: int(x.new_keepers), cameBack7: cell(x.back7, x.back7_of), scannedByOther: int(x.scanned),
    });
    out.tags = {
      shopTable: shops,
      rows: rows.filter((x) => int(x.lvl) === 0).map(fmt),
      byShop: rows.filter((x) => int(x.lvl) === 1).map((x) => { const f = fmt(x); delete f.batch; return f; }),
      total: (() => { const t = rows.find((x) => int(x.lvl) === 3); if (!t) return null; const f = fmt(t); delete f.shop; delete f.batch; return f; })(),
    };
  }
  if (o.kind !== 'tag') {
    const posts = await tableExists(ctx.q, 'pet_posts');
    const merchant = `COALESCE(NULLIF(btrim(p.provision->'merchant'->>'name'), ''), NULLIF(btrim(p.provision->'fromHidden'->>'name'), ''), '(未填商家)')`;
    const where = [`COALESCE(p.provision->>'batch', '') <> ''`, notTestBatch(ctx.mode, "p.provision->>'batch'")];
    if (o.batch) where.push(`p.provision->>'batch' = :batch`);
    if (o.shop) where.push(`${merchant} = :shop`);
    const rows = await run(ctx, `
      WITH pv AS (
        SELECT p.id, p.owner_id, ${merchant} AS merchant, p.provision->>'batch' AS batch,
               (SELECT min(c.claimed_at) FROM claim_codes c WHERE c.pet_id = p.id AND c.status = 'claimed') AS claimed_at,
               EXISTS (SELECT 1 FROM claim_codes c WHERE c.pet_id = p.id) AS carded
        FROM pets p WHERE ${where.join(' AND ')}
      )
      SELECT merchant, batch, GROUPING(merchant, batch)::int AS lvl,
        count(*)::int AS provisioned,
        count(*) FILTER (WHERE carded)::int AS carded,
        count(*) FILTER (WHERE claimed_at IS NOT NULL AND ${ownerOk('owner_id')})::int AS claimed,
        count(*) FILTER (WHERE claimed_at IS NOT NULL AND owner_id IS NOT NULL AND ${ownerOk('owner_id')}
                         AND claimed_at <= :now_ts::timestamptz - interval '7 days')::int AS back7_of,
        count(*) FILTER (WHERE claimed_at IS NOT NULL AND owner_id IS NOT NULL AND ${ownerOk('owner_id')}
                         AND claimed_at <= :now_ts::timestamptz - interval '7 days' AND ${back('pv.owner_id', 'pv.claimed_at')})::int AS back7,
        ${posts ? `count(*) FILTER (WHERE claimed_at IS NOT NULL AND ${ownerOk('owner_id')} AND EXISTS (
            SELECT 1 FROM pet_posts pp WHERE pp.pet_id = pv.id AND pp.owner_id = pv.owner_id AND pp.source = 'user'
              AND pp.created_at >= pv.claimed_at))::int` : 'NULL::int'} AS posted,
        count(*) FILTER (WHERE claimed_at IS NOT NULL AND ${ownerOk('owner_id')} AND EXISTS (
            SELECT 1 FROM pet_tags g WHERE g.pet_id = pv.id AND g.bound_at IS NOT NULL AND g.bound_at >= pv.claimed_at))::int AS later_tagged
      FROM pv GROUP BY ROLLUP(merchant, batch) ORDER BY lvl, merchant, batch`,
    { batch: o.batch, shop: o.shop });
    const fmt = (x) => ({
      merchant: x.merchant, batch: x.batch, provisioned: int(x.provisioned), carded: int(x.carded), claimed: int(x.claimed),
      cameBack7: cell(x.back7, x.back7_of), posted: x.posted === null ? null : int(x.posted), laterTagged: int(x.later_tagged),
    });
    out.provision = {
      rows: rows.filter((x) => int(x.lvl) === 0).map(fmt),
      total: (() => { const t = rows.find((x) => int(x.lvl) === 3); if (!t) return null; const f = fmt(t); delete f.merchant; delete f.batch; return f; })(),
    };
  }
  return out;
}

// ═════════════════════════════════════════════════════════════════════
// reminders：到点 / 发出 / 没许可 / 被顶掉 / 还在排队 / 站内看过（按种类拆）
//   到点＝范围内落库的提醒（created_at）；sent＝push_channel 'wechat'；noSub＝'no_sub'（微信回 43101：没给订阅许可或额度用完）；
//   superseded＝同一只更新的那条顶掉了；pending＝pushed_at 为空（还在排队，或今晚让给了同一个人的另一条）。
//   noSubPeople＝有过 no_sub 的主人人数——这才是「浅层同意订阅」要去够的人。
//   家人那份：pet_reminder_pushes 只记发出去的；没许可的只在定时任务回执里有个总数（famNoSub），按回执加总。
// ═════════════════════════════════════════════════════════════════════
async function runReminders(ctx, o) {
  const r = o.range;
  // 回执、家人那份、表在不在：三样互不依赖，一起发（2026-11-17 提速）
  const [cron, fam, hasTable] = await Promise.all([run(ctx, `
    SELECT count(*)::int AS runs, max(created_at) AS last_at,
           COALESCE(sum(CASE WHEN (payload->>'family') ~ '^[0-9]+$' THEN (payload->>'family')::int ELSE 0 END), 0)::int AS fam_sent_receipt,
           COALESCE(sum(CASE WHEN (payload->>'famNoSub') ~ '^[0-9]+$' THEN (payload->>'famNoSub')::int ELSE 0 END), 0)::int AS fam_nosub
    FROM events WHERE event_name = 'cron_send_reminders'
      AND created_at >= :from_ts::timestamptz AND created_at < :to_ts::timestamptz`, rangeParams(r)), run(ctx, `
    SELECT count(*) FILTER (WHERE channel = 'wechat')::int AS sent, count(DISTINCT user_id) FILTER (WHERE channel = 'wechat')::int AS people
    FROM pet_reminder_pushes WHERE pushed_at >= :from_ts::timestamptz AND pushed_at < :to_ts::timestamptz AND ${inScope(ctx.mode, 'user_id')}`,
  rangeParams(r)), tableExists(ctx.q, 'pet_reminders')]);
  const c = cron[0] || {};
  const common = {
    family: { sent: int(fam[0] && fam[0].sent), sentPeople: int(fam[0] && fam[0].people), noSubFromReceipt: int(c.fam_nosub), sentFromReceipt: int(c.fam_sent_receipt) },
    cron: { runs: int(c.runs), lastRunAt: c.last_at ? new Date(c.last_at).toISOString() : null },
  };
  if (!hasTable) return { table: false, byKind: [], total: null, ...common };
  const rows = await run(ctx, `
    SELECT kind, GROUPING(kind)::int AS lvl,
      count(*)::int AS due,
      count(*) FILTER (WHERE push_channel = 'wechat')::int AS sent,
      count(*) FILTER (WHERE push_channel = 'no_sub')::int AS no_sub,
      count(*) FILTER (WHERE push_channel = 'superseded')::int AS superseded,
      count(*) FILTER (WHERE pushed_at IS NULL)::int AS pending,
      count(*) FILTER (WHERE read_at IS NOT NULL)::int AS read_in_app,
      count(DISTINCT owner_id) FILTER (WHERE push_channel = 'no_sub')::int AS no_sub_people,
      count(DISTINCT owner_id) FILTER (WHERE push_channel = 'wechat')::int AS sent_people
    FROM pet_reminders
    WHERE created_at >= :from_ts::timestamptz AND created_at < :to_ts::timestamptz AND ${inScope(ctx.mode, 'owner_id')}
    GROUP BY ROLLUP(kind) ORDER BY lvl, kind`, rangeParams(r));
  const fmt = (x) => ({
    due: int(x.due), sent: int(x.sent), noSub: int(x.no_sub), superseded: int(x.superseded), pending: int(x.pending),
    readInApp: int(x.read_in_app), noSubPeople: int(x.no_sub_people), sentPeople: int(x.sent_people),
  });
  const totalRow = rows.find((x) => int(x.lvl) === 1);
  return {
    table: true,
    byKind: rows.filter((x) => int(x.lvl) === 0).map((x) => ({ kind: x.kind, ...fmt(x) })),
    total: totalRow ? fmt(totalRow) : fmt({}),
    ...common,
  };
}

// ═════════════════════════════════════════════════════════════════════
// genai：出图按人（体验）和按次（工程）。都排 mock 和 mode='trial'（管理员换模型试）。v95（2026-09-07）起才有。
//   gaveUpAfterFail＝出图真失败过（额度拦下不算）、之后 7 天里没拿到形象的人——最该关心的那个数。
// ═════════════════════════════════════════════════════════════════════
export const ERROR_NAMES = {
  quota_limit: '额度不够被拦下', not_pet: '照片不是宠物', timeout: '火山超时', network: '出网不通', rate_limited: '火山限流',
  upstream_5xx: '火山那边 5xx', upstream_4xx: '请求被拒(4xx)', content_blocked: '内容审核拦截', account_overdue: '火山账户欠费',
  prepare_failed: '备料失败(读口令/缩图)', exception: '程序异常', generate_failed: '生成失败(未归类)', unknown: '未知',
};
async function runGenai(ctx, o) {
  const r = o.range;
  const G = `genai_image_log g WHERE g.created_at >= :from_ts::timestamptz AND g.created_at < :to_ts::timestamptz
    AND NOT g.mock AND COALESCE(g.mode, '') <> 'trial' AND ${inScopeNullable(ctx.mode, 'g.user_id')}`;
  // 五句互不依赖，一起发（2026-11-17 提速）
  const [ppl, att, byMode, errs, front] = await Promise.all([run(ctx, `
    WITH g AS (SELECT g.* FROM ${G}),
    f AS (SELECT user_id, min(created_at) AS t FROM g
          WHERE NOT ok AND COALESCE(error_code, '') <> 'quota_limit' AND user_id IS NOT NULL GROUP BY user_id)
    SELECT (SELECT count(DISTINCT user_id) FROM g)::int AS tried,
           (SELECT count(DISTINCT user_id) FROM g WHERE ok)::int AS got,
           (SELECT count(*) FROM f WHERE NOT EXISTS (
              SELECT 1 FROM genai_image_log g2 WHERE g2.user_id = f.user_id AND g2.ok AND NOT g2.mock
                AND COALESCE(g2.mode, '') <> 'trial' AND g2.created_at > f.t AND g2.created_at < f.t + interval '7 days'))::int AS gave_up`,
  rangeParams(r)), run(ctx, `
    SELECT count(*)::int AS started, count(*) FILTER (WHERE ok)::int AS ok,
           count(*) FILTER (WHERE NOT ok AND COALESCE(error_code, '') <> 'quota_limit')::int AS failed,
           count(*) FILTER (WHERE COALESCE(error_code, '') = 'quota_limit')::int AS limited,
           count(*) FILTER (WHERE ok AND COALESCE(rung, 'primary') <> 'primary')::int AS fallback,
           round(avg(ms) FILTER (WHERE ok))::int AS avg_ms_ok
    FROM ${G}`, rangeParams(r)), run(ctx, `
    SELECT COALESCE(mode, '(空)') AS mode, count(*)::int AS started, count(*) FILTER (WHERE ok)::int AS ok
    FROM ${G} GROUP BY 1 ORDER BY 2 DESC, 1`, rangeParams(r)), run(ctx, `
    SELECT COALESCE(error_code, 'unknown') AS code, count(*)::int AS n FROM ${G} AND NOT g.ok GROUP BY 1 ORDER BY 2 DESC, 1`, rangeParams(r)), run(ctx, `
    SELECT e.event_name AS key, count(DISTINCT e.user_id)::int AS people, count(*)::int AS times FROM events e
    WHERE e.event_name IN ('card_photo_upload_fail', 'photo_blocked', 'candidate_img_error', 'pet_save_fail')
      AND e.created_at >= :from_ts::timestamptz AND e.created_at < :to_ts::timestamptz AND ${inScopeNullable(ctx.mode, 'e.user_id')}
    GROUP BY e.event_name`, rangeParams(r))]);
  const a = att[0] || {};
  const fm = Object.fromEntries(front.map((x) => [x.key, x]));
  ctx.notes.push('出图日志从 v95（2026-09-07）起才有；按人看体验、按次看工程；不算 mock 和管理员试模型');
  return {
    people: { tried: int(ppl[0] && ppl[0].tried), got: int(ppl[0] && ppl[0].got), gaveUpAfterFail: int(ppl[0] && ppl[0].gave_up) },
    attempts: {
      started: int(a.started), ran: int(a.started) - int(a.limited), ok: int(a.ok), failed: int(a.failed),
      quotaLimited: int(a.limited), fallback: int(a.fallback), avgMsOk: a.avg_ms_ok == null ? null : int(a.avg_ms_ok),
    },
    byMode: byMode.map((x) => ({ mode: x.mode, started: int(x.started), ok: int(x.ok) })),
    errors: errs.map((x) => ({ code: x.code, name: ERROR_NAMES[x.code] || x.code, n: int(x.n) })),
    frontSteps: ['card_photo_upload_fail', 'photo_blocked', 'candidate_img_error', 'pet_save_fail']
      .map((k) => ({ key: k, people: int(fm[k] && fm[k].people), times: int(fm[k] && fm[k].times) })),
  };
}

// ═════════════════════════════════════════════════════════════════════
//   沿用 funnel 的四条（名下 ≥4 只 / 有测试单 / 有复制的官方宠物 / 宠物名像测试），新增三条：
//   和内部号同一部手机（events.anonymous_id 是本机随机串）/ 绑过测试批次的牌或领过测试批次的宠物 / 用过管理员才有的路径。
//   不回宠物名（funnel 现在回宠物名前 8 个字，这里不跟）。
// ═════════════════════════════════════════════════════════════════════
async function runInternalCandidates(ctx) {
  const rows = await run(ctx, `
    WITH cand AS (SELECT u.id, u.created_at FROM users u WHERE u.id <> ALL(:x::uuid[])),
    dev AS (SELECT DISTINCT e.user_id AS id FROM events e
            WHERE e.user_id IS NOT NULL AND e.user_id <> ALL(:x::uuid[]) AND e.anonymous_id IN (
              SELECT DISTINCT e1.anonymous_id FROM events e1
              WHERE e1.user_id = ANY(:x::uuid[]) AND e1.anonymous_id IS NOT NULL AND e1.anonymous_id <> '')),
    ttag AS (SELECT p.owner_id AS id FROM pet_tags g JOIN pets p ON p.id = g.pet_id WHERE g.batch LIKE 'test-%' AND p.owner_id IS NOT NULL
             UNION SELECT g.owner_id FROM pet_tags g WHERE g.batch LIKE 'test-%' AND g.owner_id IS NOT NULL
             UNION SELECT g.last_owner_id FROM pet_tags g WHERE g.batch LIKE 'test-%' AND g.last_owner_id IS NOT NULL),
    tclaim AS (SELECT c.claimed_by AS id FROM claim_codes c WHERE c.batch LIKE 'test-%' AND c.claimed_by IS NOT NULL
               UNION SELECT p.owner_id FROM pets p WHERE COALESCE(p.provision->>'batch', '') LIKE 'test-%' AND p.owner_id IS NOT NULL),
    apath AS (SELECT DISTINCT e.user_id AS id FROM events e WHERE e.source IN ('admin_provision', 'admin') AND e.user_id IS NOT NULL),
    flags AS (
      SELECT c.id, c.created_at,
        (SELECT count(*) FROM pets p WHERE p.owner_id = c.id)::int AS pets,
        (c.id IN (SELECT id FROM dev)) AS same_device,
        (c.id IN (SELECT id FROM ttag)) AS test_tag,
        (c.id IN (SELECT id FROM tclaim)) AS test_claim,
        (c.id IN (SELECT id FROM apath)) AS admin_path,
        EXISTS (SELECT 1 FROM orders o WHERE o.user_id = c.id AND COALESCE(o.shipping_info->'special'->>'type', '') = 'test') AS test_order,
        EXISTS (SELECT 1 FROM pets p WHERE p.owner_id = c.id AND NOT (${notCopy('p')})) AS official_copy,
        EXISTS (SELECT 1 FROM pets p WHERE p.owner_id = c.id AND p.name ~* '(测试|test|demo|示例|样例)') AS test_name
      FROM cand c
    )
    SELECT id::text AS id, ${ymd(weekOf(cstDate('created_at')))} AS first_week, pets, same_device, test_tag, test_claim, admin_path,
           test_order, official_copy, test_name,
           (same_device::int + test_tag::int + test_claim::int + admin_path::int + test_order::int + official_copy::int
            + test_name::int + (pets >= 4)::int) AS score
    FROM flags
    WHERE same_device OR test_tag OR test_claim OR admin_path OR test_order OR official_copy OR test_name OR pets >= 4
    ORDER BY score DESC, created_at`);
  const list = rows.map((x) => {
    const why = [];
    if (x.same_device) why.push('和内部号同一部手机');
    if (x.test_tag) why.push('绑过 test- 批次的牌');
    if (x.test_claim) why.push('领过 test- 批次的宠物');
    if (x.admin_path) why.push('用过管理员才有的路径');
    if (int(x.pets) >= 4) why.push('宠物 ' + int(x.pets) + ' 只');
    if (x.test_order) why.push('有测试单');
    if (x.official_copy) why.push('有复制的官方宠物');
    if (x.test_name) why.push('宠物名像测试');
    return { id: x.id, firstWeek: x.first_week, pets: int(x.pets), why };
  });
  ctx.notes.push('只是嫌疑名单，不会自动排；管理员认了一个，就把那一行的 id 加进云托管环境变量 INTERNAL_USER_IDS（逗号分隔）');
  return { total: list.length, rows: list.slice(0, 30) };
}

// ═════════════════════════════════════════════════════════════════════
// overview：设计稿 §0.2 那 11 个数，本周 vs 上周（北京时间周一开头）。各块直接调上面各视图的同一个函数，不另写一套口径。
// ═════════════════════════════════════════════════════════════════════
function sub(ctx, patch) { return Object.assign({}, ctx, patch); }
function fixedRange(ctx, from, to) {
  return { from, to, days: diffDays(to, from) + 1, today: ctx.today, partial: to >= ctx.today, fromTs: dayStartTs(from), toTs: dayStartTs(addDays(to, 1)) };
}
async function northStarAndNew(ctx, thisWeek, lastWeek) {
  // 三句互不依赖，一起发（2026-11-17 提速）
  const [ns, kp, nk] = await Promise.all([run(ctx, `
    WITH ${actCte(ctx.mode)}, ${keepersCte()}
    SELECT count(DISTINCT a.uid) FILTER (WHERE a.d >= :this_week::date)::int AS this_week,
           count(DISTINCT a.uid) FILTER (WHERE a.d < :this_week::date)::int AS last_week
    FROM act a JOIN keepers k ON k.uid = a.uid`,
  { a_from: dayStartTs(lastWeek), a_to: dayStartTs(addDays(ctx.today, 1)), this_week: thisWeek }), run(ctx, `
    WITH ${keepersCte()} SELECT count(*)::int AS n FROM keepers WHERE ${inScope(ctx.mode, 'uid')}`), run(ctx, `
    WITH ${firstPetCte()}
    SELECT CASE WHEN t0 >= :tw_ts::timestamptz THEN 'this' ELSE 'last' END AS wk, how, count(*)::int AS n
    FROM first_pet WHERE t0 >= :lw_ts::timestamptz AND t0 < :today_end::timestamptz AND ${inScope(ctx.mode, 'uid')}
    GROUP BY 1, 2`, { tw_ts: dayStartTs(thisWeek), lw_ts: dayStartTs(lastWeek) })]);
  const sum = (wk) => {
    const o = { n: 0, self: 0, claim: 0, tag: 0 };
    for (const x of nk) if (x.wk === wk) { o[x.how] = int(x.n); o.n += int(x.n); }
    return o;
  };
  return { ns: ns[0] || {}, keepers: int(kp[0] && kp[0].n), newThis: sum('this'), newLast: sum('last') };
}
async function runOverview(ctx) {
  const thisWeek = weekStartOf(ctx.today);
  const lastWeek = addDays(thisWeek, -7);
  const cohortWeek = addDays(thisWeek, -14);
  const yesterday = addDays(ctx.today, -1);
  const lastWeekRange = fixedRange(ctx, lastWeek, addDays(lastWeek, 6));
  const last7 = fixedRange(ctx, addDays(ctx.today, -7), yesterday);

  // 2026-11-17 提速：下面十块互不依赖，一起发。原来一块等一块、30 多句排一队（库在境外，每句来回约 0.3 秒，11 秒多）；
  //   现在 q 若是 withReadOnlyLanes 的几条连接，就几条同时跑；若是一条连接（别的视图 / 测试），照样一句一句排，结果一样。
  //   每块各记自己的 notes，最后按固定顺序拼回去（不随谁先算完变）；各块用时记进 timings，上线后量慢在哪就看它。
  const timings = {};
  const blockNotes = {};
  const block = async (name, fn) => {
    const t0 = Date.now();
    const bctx = sub(ctx, { notes: [] });
    blockNotes[name] = bctx.notes;
    try { return await fn(bctx); } finally { timings[name] = Date.now() - t0; }
  };
  const ORDER = ['northStar', 'activation', 'active', 'funnel', 'reach', 'tags', 'reminders', 'genai', 'features', 'include'];
  const [a, act, actv, funnel, reach, tags, rem, gen, feats, incRaw] = await Promise.all([
    block('northStar', (c) => northStarAndNew(c, thisWeek, lastWeek)),
    block('activation', (c) => run(c, `
    WITH ${firstPetCte()}, ${actCte(c.mode)},
    cw AS (SELECT f.uid, ${cstDate('f.t0')} AS d0 FROM first_pet f
          WHERE f.t0 >= :cw_ts::timestamptz AND f.t0 < :cw_end::timestamptz AND ${inScope(c.mode, 'f.uid')})
    SELECT count(*)::int AS size,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM act x WHERE x.uid = cw.uid AND x.d - cw.d0 BETWEEN 1 AND 7))::int AS n
    FROM cw`,
    { cw_ts: dayStartTs(cohortWeek), cw_end: dayStartTs(thisWeek), a_from: dayStartTs(cohortWeek), a_to: dayStartTs(addDays(c.today, 1)) })),
    block('active', (c) => run(c, `
    WITH ${actCte(c.mode)}
    SELECT count(DISTINCT uid) FILTER (WHERE d > :y::date - 7)::int AS wau,
           count(DISTINCT uid)::int AS mau28,
           (count(*) FILTER (WHERE d > :y::date - 7))::float8 / 7 AS dau7avg
    FROM act`, { a_from: dayStartTs(addDays(yesterday, -27)), a_to: dayStartTs(c.today), y: yesterday })),
    block('funnel', (c) => runFunnel(c, { range: lastWeekRange, window: 7 })),
    block('reach', (c) => runReach(c, { range: fixedRange(c, thisWeek, c.today) })),
    block('tags', (c) => run(c, `
    SELECT count(*)::int AS minted,
           count(*) FILTER (WHERE g.status = 'bound' AND p.owner_id IS NOT NULL AND ${inScope(c.mode, 'p.owner_id')})::int AS bound,
           count(*) FILTER (WHERE g.status = 'bound' AND p.owner_id IS NOT NULL AND ${inScope(c.mode, 'p.owner_id')}
                            AND g.bound_at >= :tw_ts::timestamptz)::int AS bound_this_week
    FROM pet_tags g LEFT JOIN pets p ON p.id = g.pet_id WHERE ${notTestBatch(c.mode, 'g.batch')}`, { tw_ts: dayStartTs(thisWeek) })),
    block('reminders', (c) => runReminders(c, { range: last7 })),
    block('genai', (c) => runGenai(c, { range: last7 })),
    block('features', (c) => runFeatures(c, { range: fixedRange(c, addDays(yesterday, -27), yesterday), scope: 'all' })),
    ctx.mode === 'include' ? Promise.resolve(null) : block('include', (c) => northStarAndNew(sub(c, { mode: 'include', X: [] }), thisWeek, lastWeek)),
  ]);
  for (const name of ORDER) if (blockNotes[name]) ctx.notes.push(...blockNotes[name]);
  ctx.timings = { blocks: timings };
  const inc = incRaw || a;

  const t = tags[0] || {};
  const ns = a.ns;
  const av = actv[0] || {};
  const fr = funnel.rows[0];
  return {
    week: thisWeek, lastWeek, today: ctx.today,
    northStar: { label: '每周回来看 TA 的主人数', thisWeek: cell(ns.this_week, a.keepers), lastWeek: cell(ns.last_week, a.keepers), ofKeepers: a.keepers, thisWeekPartial: true },
    newKeepers: { thisWeek: a.newThis, lastWeek: a.newLast },
    activation: { label: '建档后 7 天内换一天又回来', cohortWeek, ...cell(act[0] && act[0].n, act[0] && act[0].size) },
    active: { dau7avg: Math.round((Number(av.dau7avg) || 0) * 10) / 10, wau: int(av.wau), mau28: int(av.mau28), endDay: yesterday },
    newFunnel: { week: lastWeek, steps: fr ? fr.steps.map((s) => s.n) : [0, 0, 0, 0, 0], keys: ['first_open', 'click_generate', 'got_image', 'keeper', 'came_back'] },
    reachPets: { total: reach.pets.total, newThisWeek: reach.pets.newInRange },
    tags: { minted: int(t.minted), bound: int(t.bound), boundThisWeek: int(t.bound_this_week) },
    reminders7d: rem.table
      ? { due: rem.total.due, sent: rem.total.sent, noSub: rem.total.noSub, noSubPeople: rem.total.noSubPeople }
      : { table: false },
    genai7d: { triedPeople: gen.people.tried, gotPeople: gen.people.got, gaveUpAfterFail: gen.people.gaveUpAfterFail, started: gen.attempts.started, ok: gen.attempts.ok },
    featureDepth: feats.rows.map((f) => ({ key: f.key, users: f.users, users2d: f.users2d })),
    both: { include: { northStarThisWeek: int(inc.ns.this_week), northStarLastWeek: int(inc.ns.last_week), newKeepersThisWeek: inc.newThis.n, newKeepersLastWeek: inc.newLast.n } },
  };
}

// ═════════════════════════════════════════════════════════════════════
// 视图表：parse（理参数，错的 400）+ run（只读）+ 缓存秒数 + 日期上限
// ═════════════════════════════════════════════════════════════════════
const PEOPLE_FORBIDDEN = ['batch', 'shop', 'merchant', 'channel', 'kind', 'pet', 'petId', 'pet_id', 'species', 'tag', 'tagId', 'tag_id', 'user', 'userId', 'uid', 'code'];
export const VIEWS = {
  overview: { ttl: 600, parse: () => ({}), run: runOverview },
  active: {
    parse: (q, nowMs) => ({ range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 28 }), grain: pickEnum(q, 'grain', ['day', 'week', 'month'], 'day') }),
    run: runActive,
  },
  cohorts: {
    parse: (q, nowMs) => ({
      range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 84 }),
      by: pickEnum(q, 'by', ['keeper', 'first_open'], 'keeper'), grain: pickEnum(q, 'grain', ['week', 'month'], 'week'),
    }),
    run: runCohorts,
  },
  funnel: {
    parse: (q, nowMs) => {
      if (one(q.preset) && one(q.preset) !== 'new') throw bad('第一期只有 preset=new（按第一次打开周分批）；按牌分批（tag）等第二期');
      if (one(q.grain) && one(q.grain) !== 'week') throw bad('漏斗只按周分批（grain=week）');
      return { range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 56 }), window: pickInt(q, 'window', 7, 1, 30) };
    },
    run: runFunnel,
  },
  features: {
    parse: (q, nowMs) => ({ range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 28 }), scope: pickEnum(q, 'scope', ['all', 'keepers'], 'all') }),
    run: runFeatures,
  },
  people: {
    parse: (q, nowMs) => {
      for (const k of PEOPLE_FORBIDDEN) if (one(q[k]) !== null) throw bad(`people 视图不接受 ${k} 筛选（个体视图和渠道 / 宠物筛选叠加就等于点名）`);
      if (one(q.internal) !== null && one(q.internal) !== 'exclude') throw bad('people 视图只能看 internal=exclude');
      return { range: parseRange(q, { nowMs, maxDays: 90, defaultDays: 28 }), n: pickInt(q, 'n', 12, 1, 20), sort: pickEnum(q, 'sort', ['days', 'actions'], 'days') };
    },
    run: runPeople,
  },
  reach: { parse: (q, nowMs) => ({ range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 28 }) }), run: runReach },
  channels: {
    parse: (q) => ({ kind: pickEnum(q, 'kind', ['tag', 'provision', 'all'], 'all'), batch: pickName(q, 'batch'), shop: pickName(q, 'shop') }),
    run: runChannels,
  },
  reminders: { parse: (q, nowMs) => ({ range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 28 }) }), run: runReminders },
  genai: { parse: (q, nowMs) => ({ range: parseRange(q, { nowMs, maxDays: 400, defaultDays: 28 }) }), run: runGenai },
  'internal-candidates': { allowUuidKey: 'id', parse: () => ({}), run: runInternalCandidates },
};
export const VIEW_NAMES = Object.keys(VIEWS);

// 给测试 / 脚本直接调（不经过 HTTP）：ctx 由调用方备好（见 api/admin/insights.js makeCtx）。
export async function runView(name, ctx, opts) {
  const v = VIEWS[name];
  if (!v) throw bad('没有这个视图：' + name);
  return v.run(ctx, opts);
}

export default { VIEWS, VIEW_NAMES, runView, ERROR_NAMES };
