#!/usr/bin/env node
/**
 * test-schema-fastpath-1117.mjs —— 冷启动建表提速（表结构指纹）：真 lib/db.js + pglite（真 Postgres）
 *
 * 把 @vercel/postgres（线上默认驱动）换成打到 pglite 的替身，lib/db.js 本身一个字不替换——测的就是线上那段 ensureSchema。
 * 每个场景 import 一次新的 db.js（?case=N）＝一个新容器。
 *   空库 → 老路子全跑、写指纹 / 全的库 + 指纹对上 → 快路子（不跑一句建表）/ 快路子照跑存量补记 /
 *   少一列（手动删了）→ 对不上 → 老路子补回来 / 指纹不对 → 老路子 / 读指纹出错 → 老路子 / 快路子补记出错 → 老路子 /
 *   写指纹失败 → 不影响、下次再走老路子 / 留 3 个指纹（回滚兼容）/ 快路子和老路子建出来的库一模一样 / 统计索引照旧后台建 /
 *   每句来回 20ms 时老路子 vs 快路子用时 / 守门：ensureSchema 里每次都要跑的数据补记只能走 SCHEMA_BACKFILL_SQL。
 * 跑法：node scripts/test-schema-fastpath-1117.mjs
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch (e) { console.log('⏭  没装 @electric-sql/pglite，跳过'); process.exit(0); }

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.DB_DRIVER = '';
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL; delete process.env.POSTGRES_URL;

// ── 驱动替身：sql``、sql.query、db.connect() 都打到 globalThis.__PGL__（当前这个库），每句先等 __LAT__ 毫秒 ──
const g = globalThis;
g.__LAT__ = 0; g.__LOG__ = []; g.__FAIL__ = null;
g.__pgq = async (text, params) => {
  g.__LOG__.push(text);
  if (g.__LAT__) await new Promise((r) => setTimeout(r, g.__LAT__));
  if (g.__FAIL__ && g.__FAIL__(text)) throw new Error('模拟出错：' + String(text).slice(0, 40));
  const r = params && params.length ? await g.__PGL__.query(text, params) : await g.__PGL__.query(text);
  return { rows: r.rows, rowCount: r.rows.length };
};
const vercelShim = `
const g = globalThis;
export function sql(strings, ...values) { let text = ''; strings.forEach((s, i) => { text += s; if (i < values.length) text += '$' + (i + 1); }); return g.__pgq(text, values); }
sql.query = (text, params) => g.__pgq(text, params || []);
export const db = { connect: async () => ({ query: (t, p) => g.__pgq(t, p || []), release() {} }) };
export function createPool() { return db; }
export default { sql, db, createPool };
`;
const vercelUrl = import.meta.resolve('@vercel/postgres');
module.register('./_pglite-loader.mjs', import.meta.url, { data: { shim: '', targetUrl: 'mm-test:none', extra: { [vercelUrl]: vercelShim } } });

let fails = 0; let passes = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${!cond && extra ? '  ' + extra : ''}`);
  if (cond) passes += 1; else fails += 1;
};
const J = (x) => JSON.stringify(x);
const stats = await import(pathToFileURL(ROOT + '/lib/schema-boot-stats.js').href);
let caseN = 0;
async function container() { caseN += 1; return import(pathToFileURL(ROOT + '/lib/db.js').href + '?case=' + caseN); }
async function boot(m) {
  stats._resetSchemaBootStats();
  g.__LOG__ = [];
  const t0 = Date.now();
  await m.ensureSchema();
  const ms = Date.now() - t0;
  const bootLog = g.__LOG__.slice();
  await Promise.resolve(m.statsIndexesPromise());
  await Promise.resolve(m.schemaMarkPromise && m.schemaMarkPromise());
  return { ms, log: bootLog, st: stats.schemaBootStats() };
}
const ddlCount = (log) => log.filter((t) => /^\s*(CREATE|ALTER)\b/i.test(t)).length;
const note = async () => (await g.__PGL__.query("SELECT obj_description('public.users'::regclass, 'pg_class') AS c")).rows[0].c;
const PROBE = `SELECT
  (SELECT string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || COALESCE(column_default, ''), ',' ORDER BY table_name, column_name) FROM information_schema.columns WHERE table_schema = 'public') AS cols,
  (SELECT string_agg(indexname || ':' || indexdef, ',' ORDER BY indexname) FROM pg_indexes WHERE schemaname = 'public') AS idx,
  (SELECT string_agg(c.conrelid::regclass::text || '.' || c.conname || ':' || pg_get_constraintdef(c.oid), ',' ORDER BY c.conrelid::regclass::text, c.conname) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public') AS cons`;
const dump = async () => J((await g.__PGL__.query(PROBE)).rows[0]);

// 1. 空库：老路子全跑、写指纹
g.__PGL__ = new PGlite();
await g.__PGL__.exec("SET TIME ZONE 'UTC'");
const m1 = await container();
const b1 = await boot(m1);
const n1 = await note();
const fp = m1.schemaCodeFingerprint();
check('空库：读不到指纹（no_note）→ 老路子一句一句全跑（建表 / 加列 / 索引 ≥150 句），跑完后台写指纹', b1.st.path === 'full' && b1.st.reason === 'no_note' && ddlCount(b1.log) >= 150 && b1.st.marked === true, J([b1.st, ddlCount(b1.log)]));
check('空库：指纹记在 users 表的注释上，格式 mm-schema v1 <代码指纹>:<库的指纹>（没加表）', /^mm-schema v1 [0-9a-f]{16}:[0-9a-f]{16}$/.test(n1 || '') && n1.includes(fp + ':'), J(n1));
const tablesAfterFull = (await g.__PGL__.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].n;
const dumpFull = await dump();

// 2. 新容器 + 全的库 + 指纹对上 → 快路子
await g.__PGL__.query(`INSERT INTO users (id) VALUES ('11111111-1111-4111-8111-111111111111')`);
await g.__PGL__.query(`INSERT INTO pets (id, owner_id, name) VALUES ('pet_FASTPATH01', '11111111-1111-4111-8111-111111111111', '测试')`);
await g.__PGL__.query(`INSERT INTO pet_tags (tag_id, pet_id, status) VALUES ('tag-fast-1', 'pet_FASTPATH01', 'bound')`);
const m2 = await container();
const b2 = await boot(m2);
check('全的库 + 指纹对上：快路子（match），一句建表 / 加列 / 索引都不跑', b2.st.path === 'fast' && b2.st.reason === 'match' && ddlCount(b2.log) === 0, J([b2.st, b2.log.filter((t) => /CREATE|ALTER/i.test(t)).slice(0, 3)]));
check(`快路子：库那一步只要 ${b2.log.length} 趟来回（读指纹 1 + 存量补记 3 + PRESET 2），老路子 ${b1.log.length} 趟`, b2.log.length <= 6 && b1.log.length >= 150, J([b2.log.length, b1.log.length]));
const tagRow = (await g.__PGL__.query(`SELECT gift_pet_id FROM pet_tags WHERE tag_id = 'tag-fast-1'`)).rows[0];
const petRow = (await g.__PGL__.query(`SELECT gift_tag_id, skill_free_n FROM pets WHERE id = 'pet_FASTPATH01'`)).rows[0];
check('快路子照跑存量补记：绑着的牌记上送给了这只、宠物记上是哪块牌送的、送 3 段（和老路子一样）', tagRow.gift_pet_id === 'pet_FASTPATH01' && petRow.gift_tag_id === 'tag-fast-1' && petRow.skill_free_n === 3, J([tagRow, petRow]));
check('快路子：库的样子一点没变（和老路子建出来的一模一样）', (await dump()) === dumpFull);
const idxs = (await g.__PGL__.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname IN ('idx_events_created','idx_events_user_created','idx_events_name_created','idx_genai_image_log_user')")).rows[0].n;
check('快路子：统计索引照旧后台建（已有就跳过），四个都在', idxs === 4 && m2.statsIndexesPromise() !== null, J(idxs));

// 3. 少一列（有人手动删了）→ 库的指纹变了 → 老路子补回来 → 再下一个容器又是快路子
await g.__PGL__.query('ALTER TABLE pets DROP COLUMN skill_gen_count');
const m3 = await container();
const b3 = await boot(m3);
const hasCol = (await g.__PGL__.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'pets' AND column_name = 'skill_gen_count'")).rows[0].n;
check('少一列（手动删了 pets.skill_gen_count）：库的指纹对不上（mismatch）→ 老路子把列补回来，库和原来一模一样', b3.st.path === 'full' && b3.st.reason === 'mismatch' && hasCol === 1 && (await dump()) === dumpFull, J([b3.st, hasCol]));
const b3b = await boot(await container());
check('补回来以后新指纹写好了，下一个容器又走快路子', b3b.st.path === 'fast', J(b3b.st));

// 4. 指纹不对（代码改了：库里记的是别的代码指纹）→ 老路子；写回时保留别的版本的指纹（最多 3 个）
const struct = (await note()).split(':')[1];
await g.__PGL__.query(`COMMENT ON TABLE users IS 'mm-schema v1 aaaaaaaaaaaaaaaa:${struct} bbbbbbbbbbbbbbbb:${struct} cccccccccccccccc:${struct}'`);
const b4 = await boot(await container());
const n4 = await note();
const ents = n4.replace('mm-schema v1 ', '').split(' ');
check('指纹不对（库里只有别的代码版本的指纹）→ 老路子全跑', b4.st.path === 'full' && b4.st.reason === 'mismatch', J(b4.st));
check('写回指纹：自己的放最前，留着别的版本的（回滚到上一版还能走快路子），一共最多 3 个', ents.length === 3 && ents[0].startsWith(fp + ':') && ents[1] === 'aaaaaaaaaaaaaaaa:' + struct && ents[2] === 'bbbbbbbbbbbbbbbb:' + struct, J(ents));
await g.__PGL__.query("COMMENT ON TABLE users IS 'something else entirely'");
const b4b = await boot(await container());
check('注释是别的内容（不是我们的格式）→ 当没有指纹，老路子', b4b.st.path === 'full' && b4b.st.reason === 'no_note', J(b4b.st));

// 5. 读指纹出错 → 老路子（宁慢不错），启动照样成功
g.__FAIL__ = (t) => /obj_description\(to_regclass/.test(t) && !g.__failedOnce && (g.__failedOnce = true);
const b5 = await boot(await container());
g.__FAIL__ = null; g.__failedOnce = false;
check('读指纹出错 → 老路子全跑，启动照样成功（reason=probe_error）', b5.st.path === 'full' && b5.st.reason === 'probe_error' && ddlCount(b5.log) >= 150, J(b5.st));

// 6. 快路子存量补记出错 → 退回老路子
g.__FAIL__ = (t) => /^UPDATE pet_tags g SET gift_pet_id/.test(t.trim()) && !g.__failedOnce && (g.__failedOnce = true);
const b6 = await boot(await container());
g.__FAIL__ = null; g.__failedOnce = false;
check('快路子存量补记出错 → 退回老路子（老路子里补记再跑一遍），启动照样成功', b6.st.path === 'full' && b6.st.reason === 'backfill_error' && ddlCount(b6.log) >= 150, J(b6.st));

// 7. 写指纹失败 → 不影响启动；下个容器再走一次老路子
await g.__PGL__.query('COMMENT ON TABLE users IS NULL');
g.__FAIL__ = (t) => /^COMMENT ON TABLE users/.test(t);
const b7 = await boot(await container());
g.__FAIL__ = null;
check('写指纹失败：启动不受影响（老路子已经跑完），marked=false 带原因', b7.st.path === 'full' && b7.st.marked === false && /模拟出错/.test(b7.st.err || ''), J(b7.st));
const b7b = await boot(await container());
check('写指纹失败之后：下一个容器再走一次老路子、这次写上了', b7b.st.path === 'full' && b7b.st.marked === true && (await boot(await container())).st.path === 'fast', J(b7b.st));

// 8. 空库建出来的库：新代码老路子 = 原来那份 ensureSchema 的句子（64 份老测试抠出来用的那份）建出来的
{
  const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
  const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
  // 认转义引号（'… \\'{}\\' …'）：64 份老测试用的那条正则不认，会漏掉 user_identities.metadata 那一句（老问题，和这批无关）
  const re = /await\s+exec\(\s*(`([\s\S]*?)`|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*\)/g;
  let mm; const stmts = [];
  while ((mm = re.exec(body))) stmts.push((mm[2] ?? mm[3] ?? mm[4]).replace(/\\'/g, "'").replace(/\\"/g, '"').trim());
  const other = new PGlite(); await other.exec("SET TIME ZONE 'UTC'");
  for (const s of stmts) await other.exec(s);
  const { STATS_INDEXES } = await import(pathToFileURL(ROOT + '/lib/stats-indexes.js').href);
  for (const ix of STATS_INDEXES) await other.exec(ix.sql);
  const d2 = J((await other.query(PROBE)).rows[0]);
  check(`把 ensureSchema 里 ${stmts.length} 句建表 / 加列 / 索引原样单独跑一遍建出来的库 = 新代码老路子建出来的库（建表句子一句没丢）`, d2 === dumpFull && stmts.length >= 150, J([stmts.length]));
  check('守门：ensureSchema 里没有直接写 await sql`…` 的数据句子（每次都要跑的补记必须走 SCHEMA_BACKFILL_SQL / backfillPresetClips，否则快路子会漏）', !/await\s+sql`/.test(body) && /await backfillPresetClips\(\)/.test(body));
  const execArgs = [...body.matchAll(/await\s+exec\(\s*([^`'"\s][^)]*)\)/g)].map((x) => x[1].trim());
  const bodyUpdates = stmts.filter((s) => /^UPDATE\b/i.test(s));
  const { SCHEMA_BACKFILL_SQL } = await import(pathToFileURL(ROOT + '/lib/db.js').href + '?case=guard');
  check('守门：ensureSchema 里每一句 exec 都是字面量（没有拿变量拼的句子）', execArgs.length === 0, J(execArgs));
  check('守门：老路子里的存量补记（ensureSchema 里的 UPDATE 原文）和快路子跑的 SCHEMA_BACKFILL_SQL 一字不差、顺序一样', J(bodyUpdates) === J(SCHEMA_BACKFILL_SQL.map((s) => s.trim())) && bodyUpdates.length === 3, J([bodyUpdates.length, SCHEMA_BACKFILL_SQL.length]));
  check('守门：统计索引还是后台建、不 await，自带锁等待 / 语句两道上限', /statsIndexesRun = ensureStatsIndexes\(\)\.catch/.test(src) && !/await ensureStatsIndexes\(\)/.test(src) && /SET lock_timeout/.test(src));
  const srv = readFileSync(ROOT + '/server.js', 'utf8');
  check('/healthz 带 schema 块（走的哪条路 / 多久 / 指纹写没写上，只数内存不碰库）', /schema: schemaBootStats\(\)/.test(srv));
}

{
  g.__PGL__ = new PGlite(); await g.__PGL__.exec("SET TIME ZONE 'UTC'");
  g.__LAT__ = 20;
  const full = await boot(await container());
  const fast = await boot(await container());
  g.__LAT__ = 0;
  check(`每句来回 20ms：空库老路子 ${full.ms}ms（${full.log.length} 趟）→ 指纹对上快路子 ${fast.ms}ms（${fast.log.length} 趟）`, full.st.path === 'full' && fast.st.path === 'fast' && fast.ms * 10 < full.ms, J([full.ms, fast.ms]));
}

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}（通过 ${passes} 项）`);
process.exit(fails ? 1 : 0);
