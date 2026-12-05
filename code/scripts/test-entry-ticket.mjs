/**
 * 「身份牌＝入场券」+「扫空白牌一步建档」—— 端到端（2026-10-07 · 入场券批 A / B）
 *
 * 跑法：node scripts/test-entry-ticket.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实 api/pets/index.js + api/me/index.js + api/genai/image.js 的闸。
 * 🔴 不连线上库、不碰微信、不出图、不花一分钱（建宠物都不带名字 / 形象图 → 不走内容检测和图审）。
 *
 *   OFF  开关没开：新用户照常建（和现在一模一样）；/api/me canCreatePet=true；带空白牌建也顺手绑上
 *   A    开关开：没牌的新用户、分界前注册但没做过宠物的访客 → 拦（200 + entry_ticket_required，一只都不插）
 *   B    扫空白牌建档：建好 + 绑好一步完成、这只 animUnlocked；别人拿同一块牌 → tag_taken、不插
 *   RETRY 回包丢了同一个人再点 → 拿回同一只（10 分钟内）；很久前就绑在自家的牌 → tag_mine
 *   OLD  老用户（分界前注册且那时在做宠物：有分界前的宠物 / 出过图）→ 照常建（含再建）
 *   ADM  管理员 / dev 档 → 照常建
 *   NEW  新用户建完第一只（分界后）仍不是老用户 → 再建照样拦
 *   LO   上次是别人解绑的牌 → 别人拿它建不了；原主人能
 *   RACE 两个人抢同一块牌 → 只建成一只、牌只绑一次、不留没牌的宠物
 *   REGEN 「重新画一版」/ 拿回已有那只 → 不闸
 *   IMG  出图「新宠物第一张」：没凭据 → entry_ticket_required；牌被绑走 → tag_taken；都不扣额度
 *   BAD  开关写错 → 当关（不锁人）+ /healthz 能看到 misconfigured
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
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: { [pathToFileURL(ROOT + '/lib/init.js').href]: initStub },
} });

process.env.SOURCE_GATE = 'off';
for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM', 'ADMIN_OPENIDS', 'ENTRY_TAG_REQUIRED_FROM']) delete process.env[k];

const petsApi = (await import(pathToFileURL(ROOT + '/api/pets/index.js').href)).default;
const meApi = (await import(pathToFileURL(ROOT + '/api/me/index.js').href)).default;
const imageApi = (await import(pathToFileURL(ROOT + '/api/genai/image.js').href)).default;
const { entryStatus } = await import(pathToFileURL(ROOT + '/lib/entry-ticket.js').href);

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails += 1;
};
const brief = (r) => JSON.stringify(r.body && (r.body.code || r.body.error || r.body.created)) + ' ' + r.status;

// —— 人 ——（openid 要像真的：20~64 位）
const T = '2026-10-07T00:00:00+08:00';
const PEOPLE = {
  NEW:   ['a0000000-0000-4000-8000-000000000001', 'oEntryNewUserAbCdEfGh01', '2026-10-08'],
  NEW2:  ['a0000000-0000-4000-8000-000000000002', 'oEntryNewUserAbCdEfGh02', '2026-10-08'],
  VIS:   ['a0000000-0000-4000-8000-000000000003', 'oEntryVisitorAbCdEfGh03', '2026-09-01'], // 分界前注册、没做过宠物（点开链接自动建的号）
  OLD:   ['a0000000-0000-4000-8000-000000000004', 'oEntryOldOwnerAbCdEfG04', '2026-09-01'], // 分界前就有宠物
  OLD2:  ['a0000000-0000-4000-8000-000000000005', 'oEntryOldTriedAbCdEfG05', '2026-09-01'], // 分界前出过图、宠物删光了
  ADMIN: ['a0000000-0000-4000-8000-000000000006', 'oEntryAdminAbCdEfGhIj06', '2026-10-08'],
  DEV:   ['a0000000-0000-4000-8000-000000000007', 'oEntryDevCodeAbCdEfGh07', '2026-10-08'],
};
for (const [, [id, openid, at]] of Object.entries(PEOPLE)) {
  await db.query('INSERT INTO users (id, created_at) VALUES ($1, $2)', [id, at]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
await db.query(`UPDATE users SET image_gen_count = 2 WHERE id = $1`, [PEOPLE.OLD2[0]]);
await db.query(`UPDATE users SET beta_code = 'DEVENTRY1007' WHERE id = $1`, [PEOPLE.DEV[0]]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, created_at) VALUES ('old_p1', $1, '老大', 'dog', 'ready', '2026-09-02')`, [PEOPLE.OLD[0]]);

// —— 牌 ——
const TAG = { fresh1: 'tagFreshAAAAAAAAAAAAAAAAAA1', fresh2: 'tagFreshAAAAAAAAAAAAAAAAAA2', race: 'tagRaceAAAAAAAAAAAAAAAAAAA3',
  oldOwners: 'tagUnboundByOldOwnerAAAAA4', bound: 'tagBoundAlreadyAAAAAAAAAA5', fresh3: 'tagFreshAAAAAAAAAAAAAAAAAA6', offTaken: 'tagOffTakenAAAAAAAAAAAAAA7' };
for (const t of [TAG.fresh1, TAG.fresh2, TAG.race, TAG.fresh3]) await db.query(`INSERT INTO pet_tags (tag_id, status) VALUES ($1, 'unbound')`, [t]);
await db.query(`INSERT INTO pet_tags (tag_id, status, last_owner_id) VALUES ($1, 'unbound', $2)`, [TAG.oldOwners, PEOPLE.OLD[0]]);
await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ($1, 'bound', 'old_p1', $2, now())`, [TAG.bound, PEOPLE.OLD[0]]);
await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ($1, 'bound', 'old_p1', $2, now())`, [TAG.offTaken, PEOPLE.OLD[0]]);

const H = (who) => ({ 'x-wx-openid': PEOPLE[who][1] });
const create = (who, extra = {}) => call(petsApi, { method: 'POST', headers: H(who), body: { createNew: true, species: 'cat', ...extra } });
const petCount = async (who) => Number((await db.query('SELECT count(*)::int AS n FROM pets WHERE owner_id = $1', [PEOPLE[who][0]])).rows[0].n);
const tagRow = async (t) => (await db.query('SELECT * FROM pet_tags WHERE tag_id = $1', [t])).rows[0];
const me = async (who) => (await call(meApi, { headers: H(who) })).body || {};

// ═════ OFF：开关没开 ═════
{
  const r = await create('NEW');
  check('OFF 新用户没牌照常建（201 created）', r.status === 201 && r.body.created === true, brief(r));
  check('OFF 不带牌时回包不多出 tagBound 字段（老前端看到的和以前一样）', r.status === 201 && !('tagBound' in r.body));
  const m1 = await me('NEW');
  check('OFF /api/me canCreatePet=true', m1.canCreatePet === true, String(m1.canCreatePet));
  const r2 = await create('NEW', { entryTagId: TAG.fresh3 });
  const t3 = await tagRow(TAG.fresh3);
  check('OFF 带空白牌建档也顺手绑上（B 不看开关）', r2.status === 201 && r2.body.tagBound === true && t3.status === 'bound' && t3.pet_id === r2.body.pet.id, brief(r2));
  const r3 = await create('NEW', { entryTagId: TAG.offTaken });
  check('OFF 牌被别人绑着 → 照常建、只是没绑（tagResult=tag_taken）', r3.status === 201 && r3.body.tagBound === false && r3.body.tagResult === 'tag_taken', brief(r3));
  // 清掉 NEW 在开关关着时建的几只，后面按「新用户、还没有宠物」测
  await db.query(`UPDATE pet_tags SET status='unbound', pet_id=NULL, owner_id=NULL WHERE tag_id = $1`, [TAG.fresh3]);
  await db.query('DELETE FROM pets WHERE owner_id = $1', [PEOPLE.NEW[0]]);
}

// ═════ 打开开关 ═════
process.env.ENTRY_TAG_REQUIRED_FROM = T;
process.env.ADMIN_OPENIDS = PEOPLE.ADMIN[1];
process.env.DEV_BETA_CODES = 'DEVENTRY1007';
check('/healthz entryTicket 显示开着、分界对', entryStatus().on === true && entryStatus().from === new Date(Date.parse(T)).toISOString(), JSON.stringify(entryStatus()));

// A
{
  const r = await create('NEW');
  check('A 新用户没牌 → 200 + entry_ticket_required', r.status === 200 && r.body.code === 'entry_ticket_required', brief(r));
  check('A 被拦时一只都没插', (await petCount('NEW')) === 0);
  const v = await create('VIS');
  check('A 分界前注册、没做过宠物的访客 → 也拦', v.status === 200 && v.body.code === 'entry_ticket_required', brief(v));
  const m1 = await me('NEW');
  check('A /api/me canCreatePet=false（前端先去说明页）', m1.canCreatePet === false, String(m1.canCreatePet));
}

// B
let newPetId = '';
{
  const r = await create('NEW', { entryTagId: TAG.fresh1 });
  newPetId = r.body && r.body.pet && r.body.pet.id;
  const t = await tagRow(TAG.fresh1);
  check('B 扫空白牌 → 建好（201）', r.status === 201 && r.body.created === true && r.body.tagBound === true, brief(r));
  check('B 牌绑到了这只、主人是他', t.status === 'bound' && t.pet_id === newPetId && t.owner_id === PEOPLE.NEW[0], JSON.stringify({ s: t.status, p: t.pet_id }));
  check('B 回来的这只已经算「绑着牌」（会动入口能露）', r.body.pet && r.body.pet.animUnlocked === true);
  const r2 = await create('NEW', { entryTagId: TAG.fresh1 });
  check('B 同一个人马上再点（重试）→ 拿回同一只，不算第二只', r2.status === 201 && r2.body.pet && r2.body.pet.id === newPetId, brief(r2));
  check('B 第二只没插进去', (await petCount('NEW')) === 1);
  const r2b = await create('NEW2', { entryTagId: TAG.fresh1 });
  check('B 别人拿这块牌建 → tag_taken', r2b.status === 200 && r2b.body.code === 'tag_taken', brief(r2b));
  check('B 别人那边也没插', (await petCount('NEW2')) === 0);
}

{
  await db.query(`INSERT INTO pet_tags (tag_id, status) VALUES ('tagRetryAAAAAAAAAAAAAAAAA8', 'unbound')`);
  const before = await petCount('NEW');
  const r1 = await create('NEW', { entryTagId: 'tagRetryAAAAAAAAAAAAAAAAA8' });
  const r2 = await create('NEW', { entryTagId: 'tagRetryAAAAAAAAAAAAAAAAA8' });
  check('RETRY 第二次不说「有主人了」，拿到同一只', r1.status === 201 && r2.status === 201 && r2.body.pet && r2.body.pet.id === r1.body.pet.id && r2.body.tagBound === true, `${brief(r1)} / ${brief(r2)}`);
  check('RETRY 库里只多了一只', (await petCount('NEW')) === before + 1);
  check('RETRY 第二次也带 nfcToken（和正常建好同一个形状）', !!r2.body.nfcToken && r2.body.nfcToken === r1.body.nfcToken);
  await db.query(`UPDATE pet_tags SET bound_at = now() - interval '1 hour' WHERE tag_id = 'tagRetryAAAAAAAAAAAAAAAAA8'`);
  const r3 = await create('NEW', { entryTagId: 'tagRetryAAAAAAAAAAAAAAAAA8' });
  check('RETRY 很久以前就绑在自家的牌 → tag_mine（不是 tag_taken）', r3.status === 200 && r3.body.code === 'tag_mine', brief(r3));
  check('RETRY 也没多插', (await petCount('NEW')) === before + 1);
}

// NEW：建完第一只仍是新用户
{
  const r = await create('NEW');
  check('NEW 分界后建过一只，不带牌再建 → 照样拦', r.status === 200 && r.body.code === 'entry_ticket_required', brief(r));
  const r2 = await create('NEW', { entryTagId: TAG.fresh2 });
  check('NEW 再扫一块新牌 → 第二只能建（一块牌一只）', r2.status === 201 && r2.body.tagBound === true, brief(r2));
}

// OLD / ADM
{
  const o = await create('OLD');
  check('OLD 分界前有宠物的老用户 → 照常再建', o.status === 201 && o.body.created === true, brief(o));
  const o2 = await create('OLD2');
  check('OLD 分界前出过图、宠物删光了 → 也算老用户', o2.status === 201 && o2.body.created === true, brief(o2));
  const a = await create('ADMIN');
  check('ADM 管理员 → 照常建', a.status === 201, brief(a));
  const d = await create('DEV');
  check('ADM dev 档（出图无限）→ 照常建', d.status === 201, brief(d));
  const m1 = await me('OLD');
  check('OLD /api/me canCreatePet=true', m1.canCreatePet === true);
}

// LO：上次是别人解绑的牌
{
  const v = await create('VIS', { entryTagId: TAG.oldOwners });
  check('LO 别人上次解绑的牌，访客拿它建 → tag_taken', v.status === 200 && v.body.code === 'tag_taken', brief(v));
  const o = await create('OLD', { entryTagId: TAG.oldOwners });
  const t = await tagRow(TAG.oldOwners);
  check('LO 原主人自己拿它建 → 建好也绑好', o.status === 201 && o.body.tagBound === true && t.status === 'bound', brief(o));
}

// RACE：两个人抢同一块牌（pglite 单连接是串行的；真并发靠 CTE 里 FOR UPDATE 锁牌 + 重判 status）
{
  const [r1, r2] = await Promise.all([create('NEW2', { entryTagId: TAG.race }), create('VIS', { entryTagId: TAG.race })]);
  const ok = [r1, r2].filter((r) => r.status === 201 && r.body.tagBound === true).length;
  const taken = [r1, r2].filter((r) => r.status === 200 && r.body.code === 'tag_taken').length;
  check('RACE 只有一个人建成、另一个 tag_taken', ok === 1 && taken === 1, `${brief(r1)} / ${brief(r2)}`);
  const orphans = Number((await db.query(`
    SELECT count(*)::int AS n FROM pets p WHERE p.owner_id IN ($1, $2)
      AND NOT EXISTS (SELECT 1 FROM pet_tags g WHERE g.pet_id = p.id)`, [PEOPLE.NEW2[0], PEOPLE.VIS[0]])).rows[0].n);
  check('RACE 没留下没牌的宠物', orphans === 0, String(orphans));
}

// REGEN：拿回已有那只 / 重画不闸
{
  const r = await call(petsApi, { method: 'POST', headers: H('NEW'), body: { id: newPetId } });
  check('REGEN 不带 createNew、拿回自己那只 → 不闸', r.status === 200 && r.body.created === false && r.body.pet && r.body.pet.id === newPetId, brief(r));
}

// IMG：出图「新宠物第一张」
{
  const before = Number((await db.query('SELECT COALESCE(image_gen_count,0) AS n FROM users WHERE id = $1', [PEOPLE.NEW[0]])).rows[0].n);
  const r = await call(imageApi, { method: 'POST', headers: H('NEW'), body: { imageUrl: 'https://example.com/p.jpg', isNewPetFirstShot: true } });
  check('IMG 没凭据的第一张 → entry_ticket_required', r.status === 200 && r.body.status === 'entry_ticket_required', brief(r));
  const r2 = await call(imageApi, { method: 'POST', headers: H('NEW'), body: { imageUrl: 'https://example.com/p.jpg', isNewPetFirstShot: true, entryTagId: TAG.bound } });
  check('IMG 带着一块已经绑走的牌 → tag_taken', r2.status === 200 && r2.body.status === 'tag_taken', brief(r2));
  const after = Number((await db.query('SELECT COALESCE(image_gen_count,0) AS n FROM users WHERE id = $1', [PEOPLE.NEW[0]])).rows[0].n);
  check('IMG 被拦的两次都没扣出图额度', after === before, `${before}→${after}`);
}

// BAD：开关写错
{
  process.env.ENTRY_TAG_REQUIRED_FROM = 'next tuesday';
  const s = entryStatus();
  check('BAD 写错 → 当关、misconfigured=true', s.on === false && s.misconfigured === true, JSON.stringify(s));
  const r = await create('VIS');
  check('BAD 写错时不锁人（访客照常建）', r.status === 201, brief(r));
}

for (const k of ['ENTRY_TAG_REQUIRED_FROM', 'ADMIN_OPENIDS', 'DEV_BETA_CODES']) delete process.env[k];
console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
