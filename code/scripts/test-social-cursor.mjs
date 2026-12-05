/**
 * 广场 feed / 名片动态宫格的翻页验收（2026-08-08）
 *
 * 为什么值得单测：lib/social.js 的两条列表用【手写 $n 的动态 WHERE + 时间游标】翻页。
 * 只比 created_at 时，和游标撞同一微秒落库的行会被**整段跳过**——不报错、不崩，
 * 只是用户的动态少了几条，肉眼几乎发现不了。（同款 bug 先在 lib/feedback.js 上被实锤。）
 * 这里把「同一微秒的行正好压在翻页边界上」这件事**造出来**，让回归一定照得出来。
 *
 * 跑法：node scripts/test-social-cursor.mjs   （pglite，零成本、不连线上库、不部署）
 *
 * 2026-09-19 补两组：① 同一毫秒、微秒不同的几条压在翻页边界（游标要保留到微秒，social-14）；
 *   ② 「我的动态」按一只宠物 + 游标翻页（「TA 的日常」翻不到更早的记录，social-1）。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();
const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
let m; const stmts = [];
while ((m = re.exec(body))) stmts.push((m[2] ?? m[3] ?? m[4]).trim());
for (const s of stmts) await db.exec(s);

const shim = `
const __db = globalThis.__PGLITE__;
function tag(strings, ...values) {
  let text = ''; strings.forEach((s, i) => { text += s; if (i < values.length) text += '$' + (i + 1); });
  return __db.query(text, values).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
}
tag.query = (text, params) => __db.query(text, params || []).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
export const sql = tag;
export async function ensureSchema() {}
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: { shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href } });

const S = await import(pathToFileURL(ROOT + '/lib/social.js').href);

let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);

await S.ensureSocial(); // 建表 + 种官方 3 只宠物 / 6 条种子帖

// ── 造数据 ───────────────────────────────────────────────────────────────────────────
// 一只自己的宠物 + 38 条纯文字动态（不带图 → 不受图审 gate 影响，专测翻页本身）。
const owner = (await db.query(`INSERT INTO users (display_name) VALUES ('豆豆妈') RETURNING id`)).rows[0].id;
await db.query(
  `INSERT INTO pets (id, owner_id, name, species, status) VALUES ('p-doudou', $1, '豆豆', 'dog', 'ready')`,
  [owner]
);

const N = 38;
const LIMIT = 20;                       // 一页 20 条 → 38 条正好翻两页，第二页应有 18 条
const TIE_AT = LIMIT - 1;               // 第 20 条（页尾，游标就取它）
const base = Date.parse('2026-08-08T10:00:00.000Z');

// created_at：越靠前越新。故意让【页尾那条和它后面两条】落在**同一个时间戳**上——
//   这就是线上"一个循环里连着插几条"的样子（官方种子帖、批量导入都会这样）。
//   只比时间的老写法会把这两条邻居一起跨过去 → 第二页少 2 条，且它们永远翻不到。
const times = [];
for (let i = 0; i < N; i++) {
  const tie = i === TIE_AT || i === TIE_AT + 1 || i === TIE_AT + 2;
  times.push(new Date(base - (tie ? TIE_AT : i) * 60000).toISOString());
}
for (let i = 0; i < N; i++) {
  await db.query(
    `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility, created_at)
     VALUES ('p-doudou', $1, $2, '[]'::jsonb, '[]'::jsonb, true, 'pass', 'public', $3::timestamptz)`,
    [owner, '第 ' + i + ' 条', times[i]]
  );
}
const tieCount = (await db.query(
  `SELECT count(*)::int AS n FROM pet_posts WHERE pet_id = 'p-doudou' AND created_at = $1::timestamptz`,
  [times[TIE_AT]]
)).rows[0].n;
check('造数据：翻页边界上确实有 3 条同一时间戳的动态（照不出 bug 就白测了）', tieCount === 3, 'got ' + tieCount);

// 一页页翻到底，拼起来必须刚好等于全部：不重、不漏。
async function pageThrough(load, label, total) {
  const p1 = await load(null);
  check(`${label}：第一页 ${LIMIT} 条`, p1.items.length === LIMIT, 'got ' + p1.items.length);
  check(`${label}：给了下一页游标`, !!p1.nextBefore, String(p1.nextBefore));
  check(`${label}：游标是「时间|id」复合串，不是光秃秃一个时间`,
    typeof p1.nextBefore === 'string' && /^\S+\|[0-9a-fA-F-]{36}$/.test(p1.nextBefore), String(p1.nextBefore));

  const ids = new Set(p1.items.map((x) => x.id));
  let dup = 0, before = p1.nextBefore, pages = 1;
  while (before && pages < 20) { // 20 = 死循环护栏（游标不前进时立刻停，别把测试挂死）
    const p = await load(before);
    // 第二页最要命：它就是"和游标撞同一时间戳"那几条的所在地。
    if (pages === 1) {
      const want = Math.min(LIMIT, total - LIMIT);
      check(`${label}：第二页拿到 ${want} 条（撞同一微秒的邻居没被跳过）`, p.items.length === want, 'got ' + p.items.length);
    }
    for (const x of p.items) { if (ids.has(x.id)) dup++; ids.add(x.id); }
    if (!p.items.length) break;
    before = p.nextBefore;
    pages++;
  }
  check(`${label}：页与页之间不重复`, dup === 0, dup + ' 条重复');
  check(`${label}：翻到底一条不漏（共 ${total} 条）`, ids.size === total, 'got ' + ids.size);
  check(`${label}：翻到底就没有下一页游标了`, !before, String(before));
  return p1;
}

section('名片动态宫格（listPetPosts）');
const card1 = await pageThrough(
  (before) => S.listPetPosts({ petId: 'p-doudou', viewerId: owner, before, limit: LIMIT }),
  '名片宫格', N
);

section('广场 feed（listFeed）');
// 广场里还混着 6 条官方种子帖 → 总数 38 + 6。
await pageThrough((before) => S.listFeed({ viewerId: owner, before, limit: LIMIT }), '广场 feed', N + 6);

section('同一毫秒、微秒不同的动态压在翻页边界上（2026-09-19 · social-14）');
// 驱动把 timestamptz 解析成 JS Date 只剩毫秒。拿 Date 拼游标时，和页尾那条【同一毫秒、微秒更小】（也就是更早）
//   的几条，会被下一页的 (created_at,id) < (游标) 整段排掉——上面那组「完全同一时刻」的数据照不出这个坑。
//   这里让第 20/21/22 条落在同一毫秒 .123 里、微秒分别是 .123456 / .123400 / .123100。
await db.query(
  `INSERT INTO pets (id, owner_id, name, species, status) VALUES ('p-micro', $1, '团子', 'cat', 'ready')`,
  [owner]
);
const MN = 25;
const microBase = Date.parse('2026-08-09T10:00:00.000Z');
const microAt = (i) => {
  if (i === LIMIT - 1) return '2026-08-09T09:00:00.123456Z'; // 第 20 条 = 第一页页尾 = 游标
  if (i === LIMIT) return '2026-08-09T09:00:00.123400Z';
  if (i === LIMIT + 1) return '2026-08-09T09:00:00.123100Z';
  return new Date(microBase - i * 60000 - (i > LIMIT + 1 ? 3600000 : 0)).toISOString();
};
for (let i = 0; i < MN; i++) {
  await db.query(
    `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility, created_at)
     VALUES ('p-micro', $1, $2, '[]'::jsonb, '[]'::jsonb, true, 'pass', 'public', $3::timestamptz)`,
    [owner, '微秒 ' + i, microAt(i)]
  );
}
const mp1 = await S.listPetPosts({ petId: 'p-micro', viewerId: owner, limit: LIMIT });
check('第一页页尾正好是 .123456 那条', mp1.items.length === LIMIT && mp1.items[LIMIT - 1].text === '微秒 ' + (LIMIT - 1), mp1.items[LIMIT - 1] && mp1.items[LIMIT - 1].text);
check('游标带 6 位小数（微秒），不是 JS Date 的 3 位', /\.\d{6}Z\|/.test(mp1.nextBefore || ''), String(mp1.nextBefore));
const mp2 = await S.listPetPosts({ petId: 'p-micro', viewerId: owner, before: mp1.nextBefore, limit: LIMIT });
check(`第二页拿到剩下的 ${MN - LIMIT} 条（同一毫秒更早的两条没被跳过）`, mp2.items.length === MN - LIMIT, 'got ' + mp2.items.length);
// 对照组：把游标截回毫秒（= 修之前的写法），同样这批数据确实会少两条——证明上面这组数据真的压在坑上。
const msCursor = String(mp1.nextBefore).replace(/\.(\d{3})\d{3}Z\|/, '.$1Z|');
const mpOld = await S.listPetPosts({ petId: 'p-micro', viewerId: owner, before: msCursor, limit: LIMIT });
check('对照：毫秒游标会漏掉那两条（数据确实压在坑上）', mpOld.items.length === MN - LIMIT - 2, 'got ' + mpOld.items.length);

section('「我的动态」按一只宠物翻页（2026-09-19 · social-1）');
// 主人名下现在有 豆豆 38 条 + 团子 25 条。老调用（不分页）= 跨宠物最近 30 条、只回 { items }，行为不变。
const legacy = await S.listMyPosts({ viewerId: owner });
check('不分页：跨宠物最近 30 条、没有 nextBefore 字段', legacy.items.length === 30 && !('nextBefore' in legacy), 'got ' + legacy.items.length);
await pageThrough(
  (before) => S.listMyPosts({ viewerId: owner, petId: 'p-micro', before, paged: true, limit: LIMIT }),
  '我的动态·团子', MN
);

section('游标的容错');
const oldStyle = card1.nextBefore.split('|')[0]; // 上线那一刻正在翻页的老客户端手里就是这个
const degraded = await S.listPetPosts({ petId: 'p-doudou', viewerId: owner, before: oldStyle, limit: LIMIT });
check('老游标（只有时间、没有 id）还能翻，不把在翻页的客户端翻死', degraded.items.length > 0, 'got ' + degraded.items.length);
const junk = await S.listPetPosts({ petId: 'p-doudou', viewerId: owner, before: '不是时间', limit: LIMIT });
check('游标是垃圾串时退回第一页，不炸', junk.items.length === LIMIT, 'got ' + junk.items.length);

section('索引');
const idx = (await db.query(
  `SELECT indexname FROM pg_indexes WHERE tablename = 'pet_posts' ORDER BY indexname`
)).rows.map((r) => r.indexname);
check('索引跟着 (created_at, id) 走了',
  idx.includes('idx_pet_posts_pet_cursor') && idx.includes('idx_pet_posts_feed_cursor'), idx.join(','));
check('只比时间的旧索引已删（冗余前缀，白占写入开销）',
  !idx.includes('idx_pet_posts_pet') && !idx.includes('idx_pet_posts_feed'), idx.join(','));

console.log(failures ? `\n❌ ${failures} 项没过` : '\n✅ 全过');
process.exit(failures ? 1 : 0);
