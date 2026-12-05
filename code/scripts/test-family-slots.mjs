/**
 *
 * 跑法：node scripts/test-family-slots.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 * 用 pglite 跑真实 ensureSchema + 真实 lib/pet-members.js（approveRequest / ownerFamily）。不连线上库。
 *
 *   OFF  开关没开：和以前一样 5 位（第 3 位照常能批）
 *   C1   开关开（FAMILY_FREE_LIMIT=1）：第 2 位能批、第 3 位被拦（409 full + soon，提示即将开放）
 *   C2   多绑两块牌也不加名额
 *   C3   已有 4 位的老宠物开关打开后不踢人，只是不能再加；ownerFamily left=0
 *   C4   开关关着：上限 5，满了说「先移除一位」
 *   C5   解绑牌 → 已在的家人不受影响
 *   C6   名额按空位号也卡得住（名额 2、占着 3/4/5 号时 1 号空着也进不去）
 *   C7   两个申请同时被同意、只剩 1 个名额 → 只进一个
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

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
export async function exec(t) { return __db.exec(t); }
export default { sql, ensureSchema, exec };
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: { [pathToFileURL(ROOT + '/lib/init.js').href]: 'export async function ensureReady() {}\nexport default { ensureReady };\n' },
} });
delete process.env.FAMILY_FREE_LIMIT;
const F = await import(pathToFileURL(ROOT + '/lib/pet-members.js').href);

let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };

const uid = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = uid(1);
await db.query('INSERT INTO users (id) VALUES ($1)', [OWNER]);
for (let i = 10; i < 60; i++) await db.query('INSERT INTO users (id) VALUES ($1)', [uid(i)]);
let nextUser = 10;
const newPet = async (id, tags) => {
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status) VALUES ($1, $2, $1, 'dog', 'ready')`, [id, OWNER]);
  for (let i = 0; i < tags; i++) await addTag(id);
};
let tagSeq = 0;
const addTag = async (petId) => db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ($1, 'bound', $2, $3, now())`, [`tagSlots${++tagSeq}xxxxxxxxxxxxxx`, petId, OWNER]);
const unbindOne = async (petId) => db.query(`UPDATE pet_tags SET status='unbound', pet_id=NULL, owner_id=NULL WHERE tag_id = (SELECT tag_id FROM pet_tags WHERE pet_id=$1 AND status='bound' LIMIT 1)`, [petId]);
const request = async (petId) => {
  const u = uid(nextUser++);
  const { rows } = await db.query(`INSERT INTO pet_member_requests (pet_id, user_id, via, label, expires_at) VALUES ($1, $2, 'link', '家里人', now() + interval '3 days') RETURNING id`, [petId, u]);
  return rows[0].id;
};
const addMemberAt = async (petId, slot) => db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ($1, $2, '家里人', $3, 'link')`, [petId, uid(nextUser++), slot]);
const approve = async (rid) => { try { return { ok: true, m: await F.approveRequest(rid, OWNER) }; } catch (e) { return { ok: false, e }; } };
const active = async (petId) => Number((await db.query(`SELECT count(*)::int AS n FROM pet_members WHERE pet_id=$1 AND status='active'`, [petId])).rows[0].n);

// OFF
await newPet('off1', 1);
for (let i = 0; i < 3; i++) await approve(await request('off1'));
check('OFF 开关没开：一块牌也能批到第 3 位（和以前一样 5 位）', (await active('off1')) === 3);
check('OFF ownerFamily max=5', (await F.ownerFamily('off1', OWNER)).max === 5);

process.env.FAMILY_FREE_LIMIT = '1';

await newPet('c1', 1);
const a1 = await approve(await request('c1'));
const a2 = await approve(await request('c1'));
const r3 = await request('c1');
const a3 = await approve(r3);
check('C1 第 1、2 位能批', a1.ok && a2.ok);
check('C1 第 3 位被拦：409 full + soon（不引导绑牌）', !a3.ok && a3.e.status === 409 && a3.e.full === true && a3.e.soon === true && !a3.e.needTag, a3.e && a3.e.message);
check('C1 提示说「即将开放」', a3.e && /即将开放/.test(a3.e.message));
const of1 = await F.ownerFamily('c1', OWNER);
check('C1 ownerFamily max=2 left=0 soon=true，不再回牌数', of1.max === 2 && of1.left === 0 && of1.soon === true && !('boundTags' in of1) && !('byTag' in of1), JSON.stringify({ max: of1.max, left: of1.left, soon: of1.soon }));
await addTag('c1');
await addTag('c1');
const a3b = await approve(r3);
check('C2 多绑两块牌 → 名额照旧 2 位，第 3 位还是进不去', !a3b.ok && a3b.e.soon === true && (await active('c1')) === 2);

// C3：老宠物已经 4 位
await newPet('c3', 1);
for (let s = 1; s <= 4; s++) await addMemberAt('c3', s);
const a5 = await approve(await request('c3'));
check('C3 已有 4 位的老宠物：不踢人', (await active('c3')) === 4);
check('C3 只是不能再加', !a5.ok && a5.e.soon === true);
check('C3 left=0（不是负数）', (await F.ownerFamily('c3', OWNER)).left === 0);

// C5：解绑牌不影响已在的家人
await newPet('c5', 1);
for (let i = 0; i < 2; i++) await approve(await request('c5'));
await unbindOne('c5');
check('C5 解绑牌：已在的 2 位不受影响', (await active('c5')) === 2);

// C6：空位号的坑（名额 2、占着 3/4/5 号时 1 号空着也进不去）
await newPet('c6', 1);
for (const s of [3, 4, 5]) await addMemberAt('c6', s);
const a8 = await approve(await request('c6'));
check('C6 名额 2、占着 3/4/5 号，1 号空着也进不去', !a8.ok && (await active('c6')) === 3);

// C7：同时同意（pglite 串行；真并发靠「抢同一个最小空号 + 唯一索引」）
await newPet('c7', 1);
await approve(await request('c7'));
const [x, y] = await Promise.all([approve(await request('c7')), approve(await request('c7'))]);
check('C7 只剩 1 个名额、两个一起同意 → 只进一个', [x, y].filter((r) => r.ok).length === 1 && (await active('c7')) === 2);

// C4：开关关着，满 5 位说「先移除一位」
delete process.env.FAMILY_FREE_LIMIT;
await newPet('c4', 1);
for (let i = 0; i < 5; i++) await approve(await request('c4'));
const a6 = await approve(await request('c4'));
check('C4 开关关着到 5 位为止', (await active('c4')) === 5);
check('C4 满 5 位说「先移除一位」（不是即将开放）', !a6.ok && a6.e.full === true && !a6.e.soon, a6.e && a6.e.message);

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
