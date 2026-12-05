//
// 场景：门店整批买断我们的牌卖给客人。客人把牌绑到【自己建的】宝贝上以后，朋友打开 TA 的主页，
//   也能看到「来自 店名」——跟录入台建档的宠物（provision.merchant.name）同一行、同一个字段 fromName。
//
// 做法：新开一张小表 tag_shops，按牌号逐张记店名（懒建表，不动 lib/init.js / lib/db.js，也不改 pet_tags 或别的表）。
//   访客页只在「宝贝自己没有店名、也没被隐藏过店名」时才来这里查（规则在 api/pet/public.js 取 fromName 那段）。
//   查法：这只现在绑着的牌（pet_tags.status='bound' 且 pet_id=它）里，标了店的那几块按 bound_at 取最早的一块。
//   解绑之后自然查不到。
//
// 缓存：单容器内存，两层——
//   ① 总判断「tag_shops 里有没有任何一行」，60 秒查一次（2026-11-17 补：还没标过任何一块牌时访客页零开销，
//      空表就直接回空，不按宝贝查牌）。mark / unmark 会把它清掉（本容器），别的容器最多晚 60 秒。
//   ② 按 petId 存 60 秒（查不到的也存，大多数宝贝都没有，省得每次打开都查）。
//   mark / unmark 会把【本容器】两层缓存都清掉；别的容器、以及绑牌 / 解牌，最多晚 60 秒生效。
//
// 建表失败：歇 5 分钟再试（2026-11-17 补：以前失败后下一个请求又跑三条建表语句，错误还被访客页吞掉）。
//   歇着的时候访客页直接回空；管理接口（mark / unmark / 查）不等，当场再试一次（人在操作，要马上知道成没成）。
//   状态在 /healthz 的 tagShop 块（lib/tag-shop-stats.js：on / tableOk / any）。
//
// 总开关：环境变量 TAG_SHOP_FROM。不配＝开；配成 0 / false / off 就整条停掉——访客页不查牌；
//   管理接口 /api/admin/tag-shop 照常能标、能撤、能查（先标好、再开）。
//
// 店名：进库前去掉首尾空格、压掉换行；超过 20 个字直接拒绝（不截断）；不做别的改写，原样显示、不加任何宣传字。
// 日志：mark / unmark 每次一条 events（admin_tag_shop_mark / admin_tag_shop_unmark），payload 只有店名、块数、操作人尾号。
//
// ⚠️ 本仓没有事务：改表 + 记日志放在同一条 CTE 里。
import { sql } from './db.js';
import { tagShopFromOn, noteTagShopTable, noteTagShopAny } from './tag-shop-stats.js';

export { tagShopFromOn };
export const SHOP_NAME_MAX = 20;
export const MAX_TAGS_PER_CALL = 500;
const CACHE_TTL_MS = 60 * 1000;
const CACHE_MAX = 5000;
export const TABLE_RETRY_MS = 5 * 60 * 1000;

let tableReady = null;
let tableFailAt = 0;
let tableFailErr = null;
// force＝管理接口用：不管歇没歇够，当场再试。访客页不带 force。
export async function ensureTagShopTable({ force = false } = {}) {
  if (tableReady) return tableReady;
  if (!force && tableFailAt && Date.now() - tableFailAt < TABLE_RETRY_MS) throw tableFailErr;
  tableReady = (async () => {
    await sql.query(`
      CREATE TABLE IF NOT EXISTS tag_shops (
        tag_id TEXT PRIMARY KEY,
        shop_name TEXT NOT NULL,
        batch TEXT,
        marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        marked_by TEXT
      )
    `);
    await sql.query('CREATE INDEX IF NOT EXISTS idx_tag_shops_shop ON tag_shops(shop_name)');
    await sql.query('CREATE INDEX IF NOT EXISTS idx_tag_shops_batch ON tag_shops(batch)');
    tableFailAt = 0; tableFailErr = null;
    noteTagShopTable(true);
  })().catch((err) => {
    tableReady = null;
    tableFailAt = Date.now();
    tableFailErr = err;
    noteTagShopTable(false);
    console.warn('[tag-shop] 建表失败，歇 5 分钟再试：', String((err && err.message) || err).slice(0, 200));
    throw err;
  });
  return tableReady;
}

// 店名清洗：去首尾空格 + 压掉换行（连同换行两边的空白一起压掉）。超长 / 空 → 返回 { error }，调用方回 400。
//   字数按「字」算（Array.from，一个汉字 / 一个表情都算 1）。
export function cleanShopName(raw) {
  const s = String(raw ?? '').replace(/\s*[\r\n]+\s*/g, '').trim();
  if (!s) return { error: '请填店名' };
  const n = Array.from(s).length;
  if (n > SHOP_NAME_MAX) return { error: `店名最多 ${SHOP_NAME_MAX} 个字，现在是 ${n} 个字，请改短一点再标` };
  return { name: s };
}

// ── 内存缓存 ──
const cache = new Map();   // petId → { v, exp }
let anyCache = null;       // { v, exp }：tag_shops 里有没有任何一行
let anyInflight = null;
let anyGen = 0;            // 清缓存时 +1：清之前就发出去的那次查询，回来不许再写进缓存（免得 mark 后又被旧的「空」盖 60 秒）
export function clearTagShopCache() { cache.clear(); anyCache = null; anyInflight = null; anyGen += 1; }

// 总判断：表里有没有任何一行。60 秒查一次；建表失败歇着的时候当「没有」（不写缓存，歇够了再查）。
export async function anyTagShop() {
  const now = Date.now();
  if (anyCache && anyCache.exp > now) return anyCache.v;
  if (anyInflight) return anyInflight;
  const gen = anyGen;
  const p = (async () => {
    try { await ensureTagShopTable(); } catch (e) { return false; }
    const { rows } = await sql`SELECT EXISTS (SELECT 1 FROM tag_shops) AS any`;
    const v = !!(rows[0] && rows[0].any);
    if (gen === anyGen) { anyCache = { v, exp: Date.now() + CACHE_TTL_MS }; noteTagShopAny(v); }
    return v;
  })().finally(() => { if (anyInflight === p) anyInflight = null; });
  anyInflight = p;
  return p;
}

// 访客页用：这只现在绑着的、标了店的牌里，最早绑的那块的店名；没有＝''。总开关关着＝''（不查）。
//   表里一行都没有＝''（不按宝贝查牌）。
export async function shopNameForPet(petId) {
  if (!petId || !tagShopFromOn()) return '';
  const now = Date.now();
  const hit = cache.get(petId);
  if (hit && hit.exp > now) return hit.v;
  if (!(await anyTagShop())) return '';
  const { rows } = await sql`
    SELECT s.shop_name FROM pet_tags t
    JOIN tag_shops s ON s.tag_id = t.tag_id
    WHERE t.pet_id = ${petId} AND t.status = 'bound'
    ORDER BY t.bound_at ASC NULLS LAST, t.tag_id ASC
    LIMIT 1
  `;
  const v = String((rows[0] && rows[0].shop_name) || '').trim().slice(0, SHOP_NAME_MAX);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(petId, { v, exp: now + CACHE_TTL_MS });
  return v;
}

// 标一批：按 batch（pet_tags.batch 整批）或 tagIds[]（逐张）。只认 pet_tags 里真有的牌；已标过的覆盖成新店名。
//   返回 { marked, unknown }：unknown＝传了但我们这边没有的牌号个数（只在按 tagIds 标时有意义）。
export async function markTags({ shopName, batch = '', tagIds = [], by = 'staff' }) {
  await ensureTagShopTable({ force: true });
  const ids = tagIds.length ? tagIds : null;
  const b = ids ? null : batch;
  const { rows } = await sql`
    WITH t AS (
      SELECT tag_id, batch FROM pet_tags
      WHERE (${ids}::text[] IS NOT NULL AND tag_id = ANY(${ids}::text[]))
         OR (${b}::text IS NOT NULL AND batch = ${b}::text)
    ), up AS (
      INSERT INTO tag_shops (tag_id, shop_name, batch, marked_at, marked_by)
      SELECT tag_id, ${shopName}::text, batch, now(), ${by}::text FROM t
      ON CONFLICT (tag_id) DO UPDATE SET shop_name = EXCLUDED.shop_name, batch = EXCLUDED.batch,
        marked_at = EXCLUDED.marked_at, marked_by = EXCLUDED.marked_by
      RETURNING tag_id
    ), l AS (
      INSERT INTO events (event_name, source, payload)
      SELECT 'admin_tag_shop_mark', 'admin_tag_shop',
        jsonb_build_object('shopName', ${shopName}::text, 'count', (SELECT count(*) FROM up), 'by', ${by}::text)
    )
    SELECT (SELECT count(*)::int FROM up) AS marked
  `;
  clearTagShopCache();
  const marked = Number((rows[0] && rows[0].marked) || 0);
  if (marked > 0) noteTagShopAny(true);   // /healthz 的 any 当场变真，不用等下一次访客页去查
  return { marked, unknown: ids ? Math.max(0, ids.length - marked) : 0 };
}

// 撤掉一批（改错用）：按 batch 或 tagIds[]。返回撤掉几块。
export async function unmarkTags({ batch = '', tagIds = [], by = 'staff' }) {
  await ensureTagShopTable({ force: true });
  const ids = tagIds.length ? tagIds : null;
  const b = ids ? null : batch;
  const { rows } = await sql`
    WITH d AS (
      DELETE FROM tag_shops
      WHERE (${ids}::text[] IS NOT NULL AND tag_id = ANY(${ids}::text[]))
         OR (${b}::text IS NOT NULL AND batch = ${b}::text)
      RETURNING tag_id, shop_name
    ), l AS (
      INSERT INTO events (event_name, source, payload)
      SELECT 'admin_tag_shop_unmark', 'admin_tag_shop',
        jsonb_build_object('shopNames', COALESCE((SELECT jsonb_agg(DISTINCT shop_name) FROM d), '[]'::jsonb),
                           'count', (SELECT count(*) FROM d), 'by', ${by}::text)
    )
    SELECT (SELECT count(*)::int FROM d) AS unmarked
  `;
  clearTagShopCache();
  return { unmarked: Number((rows[0] && rows[0].unmarked) || 0) };
}

// 查：按店名或批次，标了几块、其中已绑几块；每块只回牌号尾 6 位和绑没绑——不回主人、不回宠物。
export async function tagShopStats({ shop = '', batch = '' }) {
  await ensureTagShopTable({ force: true });
  const s = shop || null;
  const b = s ? null : (batch || null);
  const { rows } = await sql`
    SELECT s.tag_id, s.shop_name, (t.status = 'bound' AND t.pet_id IS NOT NULL) AS bound
    FROM tag_shops s LEFT JOIN pet_tags t ON t.tag_id = s.tag_id
    WHERE (${s}::text IS NOT NULL AND s.shop_name = ${s}::text)
       OR (${b}::text IS NOT NULL AND s.batch = ${b}::text)
    ORDER BY s.marked_at ASC, s.tag_id ASC
    LIMIT 2000
  `;
  return {
    marked: rows.length,
    bound: rows.filter((r) => r.bound === true).length,
    shops: [...new Set(rows.map((r) => r.shop_name))],
    tags: rows.map((r) => ({ short: '…' + String(r.tag_id).slice(-6), bound: r.bound === true })),
  };
}
