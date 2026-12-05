/**
 * 主人侧「身份牌」页依赖的后端行为验收（2026-08-04）
 *
 * 页面 pages/tags 只用一个列表接口 + 两个操作，但列表这块有个**不显然的依赖**：
 * 挂失会把 owner_id 清成 NULL（防止挂失后还能靠 owner 反查到宠物），
 * 那主人自己还能不能在列表里看到"我挂失过这块"？—— 靠 last_owner_id 兜住。
 * 这条没验过，而页面整个「已挂失」分支都建立在它之上。
 *
 * 跑法：node scripts/test-owner-tags.mjs   （pglite，零成本、不连线上库、不部署）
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

const T = await import(pathToFileURL(ROOT + '/lib/pet-tag.js').href);

let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);

const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
await db.exec(`INSERT INTO users (id) VALUES ('${OWNER}'), ('${OTHER}')`);
await db.exec(`INSERT INTO pets (id, owner_id, name, species, status) VALUES
  ('test-tagpet-1', '${OWNER}', '测试宝贝', 'cat', 'ready')`);

const [tagA, tagB, tagC] = await T.mintTags(3, { batch: 'test-owner-tags' }); // 返回的是 tag_id 字符串数组，不是对象

section('1 页面列表：三种状态都要能列出来');
await T.bindTag(tagA, 'test-tagpet-1', OWNER);
let list = await T.listTagsForOwner(OWNER);
check('绑定后出现在我的列表里', list.some((t) => t.tag_id === tagA && t.status === 'bound'), `${list.length} 块`);
check('列表带 pet_id（页面靠它匹配宠物名字）', !!list.find((t) => t.tag_id === tagA).pet_id);
check('列表带 bound_at（页面显示"绑定于"）', !!list.find((t) => t.tag_id === tagA).bound_at);

await T.bindTag(tagB, 'test-tagpet-1', OWNER);
await T.unbindTag(tagB, OWNER);
list = await T.listTagsForOwner(OWNER);
const b = list.find((t) => t.tag_id === tagB);
check('解绑后仍在我的列表里（牌还在手上）', !!b && b.status === 'unbound', b && b.status);
check('  └ 解绑后 pet_id 已清空', !!b && !b.pet_id);
check('  └ 带 unbound_at（页面显示"解绑于"）', !!b && !!b.unbound_at);

section('2 🔴 页面「已挂失」分支的关键依赖');
await T.reportTagLost(tagA, OWNER);
list = await T.listTagsForOwner(OWNER);
const a = list.find((t) => t.tag_id === tagA);
check('挂失后【仍能】在自己列表里看到（靠 last_owner_id 兜住）', !!a, a ? a.status : '查不到了');
check('  └ 状态是 lost', !!a && a.status === 'lost', a && a.status);
check('  └ 带 lost_at（页面显示"挂失于"）', !!a && !!a.lost_at);
check('  └ pet_id 已断开（挂失即解除与宠物的关联）', !!a && !a.pet_id);

section('3 越权与终态');
check('别人的列表里没有我的牌', !(await T.listTagsForOwner(OTHER)).some((t) => t.tag_id === tagA));
check('非主人不能解绑', await T.unbindTag(tagC, OTHER) === false);
check('非主人不能挂失', await T.reportTagLost(tagC, OTHER) === false);
check('🔴 挂失是终态：不能再挂失一次', await T.reportTagLost(tagA, OWNER) === false);
check('🔴 挂失后不能再绑（页面因此不给"绑上"入口）', await T.bindTag(tagA, 'test-tagpet-1', OWNER) === null);
const strangerView = await T.resolveTag(tagA, OTHER);
check('🔴 陌生人扫挂失牌只看到停用态，零宠物/主人信息',
  strangerView.state === 'lost' && !('petId' in strangerView) && !('ownerId' in strangerView),
  JSON.stringify(strangerView));

section('4 测试数据隔离');
const batch = await T.listTagBatch('test-owner-tags');
check('本次牌全在 test-owner-tags 批次', batch.length === 3, `${batch.length} 块`);
const { rows: outside } = await db.query(
  `SELECT count(*)::int AS n FROM pet_tags WHERE batch IS DISTINCT FROM $1`, ['test-owner-tags']);
check('批次之外零牌（没碰真实数据）', outside[0].n === 0, `批次外 ${outside[0].n} 块`);

console.log(failures ? `\n=== ${failures} 项失败 ===` : '\n=== 全部通过 ===');
process.exit(failures ? 1 : 0);
