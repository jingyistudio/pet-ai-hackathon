/**
 * 宠物「会的本领」—— 端到端（2026-09-18）：主人存 → 照护卡 / 朋友主页读得到
 *
 * 跑法：node scripts/test-pet-skills-e2e.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实 api/pets/[petId].js（PATCH）+ api/pet/public.js + api/pet/boarding.js。
 * 🔴 不连线上库。lib/init.js 被替身顶掉。清单本身的对照在 scripts/test-pet-skills.mjs。
 *
 *   ① 主人 PATCH profile.skills：清单外的词丢掉、最多 3 样；回包 pet.profile.skills 就是存下的（小程序靠它判断「挂上没有」）
 *   ② 照护卡原来的内容（profile.boarding）一个字没动
 *   ③ 朋友打开公开主页：拿得到 skills，拿不到 profile 其余任何一项
 *   ④ 帮忙照看的人用交接码打开照护卡：拿得到 skills
 *   ⑤ 只改别的资料（不带 skills）→ 已挑的本领还在；传空数组 → 清空
 *   ⑥ 别人改不了这只的本领
 *
 * ⚠️ 边界：SOURCE_GATE=off（测试里没有微信网关戳，来源闸另有 test:security 管）；pglite 单连接串行。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-pet-hide）——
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

const petApi = (await import(pathToFileURL(ROOT + '/api/pets/[petId].js').href)).default;
const publicApi = (await import(pathToFileURL(ROOT + '/api/pet/public.js').href)).default;
const boardingApi = (await import(pathToFileURL(ROOT + '/api/pet/boarding.js').href)).default;
const { createOrReuseBoardingToken } = await import(pathToFileURL(ROOT + '/lib/boarding.js').href);

// —— 假 req / res（同 test-pet-hide）——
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
  if (!cond) fails++;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// —— 造数据：一个主人、一只已经做好照护卡的狗；另有一个不相干的人 ——
const OWNER = '00000000-0000-4000-8000-000000000011';
const OWNER_OPENID = 'oTestSkillOwnerAbCdEfGhIjKlMn1';
const OTHER = '00000000-0000-4000-8000-000000000012';
const OTHER_OPENID = 'oTestSkillOtherAbCdEfGhIjKlMn2';
await db.query('INSERT INTO users (id) VALUES ($1), ($2)', [OWNER, OTHER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2), ($3, 'wx-openid', $4)`, [OWNER, OWNER_OPENID, OTHER, OTHER_OPENID]);
const BOARDING = { feeding: '一天两顿', forbidden: '葡萄' };
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('sk1', $1, '图图', 'dog', 'ready', $2::jsonb)`,
  [OWNER, JSON.stringify({ boarding: BOARDING, food: '狗粮', ownerPhone: '13800000000' })]);
const asOwner = { 'x-wx-openid': OWNER_OPENID };
const patch = (profile, headers = asOwner) => call(petApi, { method: 'PATCH', query: { petId: 'sk1' }, headers, body: { profile } });
const openPublic = () => call(publicApi, { query: { petId: 'sk1' } });
const T = (await createOrReuseBoardingToken('sk1', OWNER, 7)).token;
const openCard = () => call(boardingApi, { query: { token: T } });

// ①
let r = await patch({ skills: ['握手', '后空翻', '坐下', '转圈', '击掌'] });
const got = r.body && r.body.pet && r.body.pet.profile && r.body.pet.profile.skills;
check('① 主人存本领：清单外的丢掉、最多 3 样，回包就是存下的', r.status === 200 && eq(got, ['握手', '坐下', '转圈']), `status=${r.status} ${JSON.stringify(got)}`);
// ②
const { rows } = await db.query(`SELECT profile FROM pets WHERE id = 'sk1'`);
check('② 照护卡原来的内容、其他资料一个字没动', eq(rows[0].profile.boarding, BOARDING) && rows[0].profile.food === '狗粮' && rows[0].profile.ownerPhone === '13800000000');
// ③
r = await openPublic();
check('③ 朋友打开公开主页：拿得到这 3 样本领', r.status === 200 && eq(r.body.skills, ['握手', '坐下', '转圈']), `status=${r.status} ${JSON.stringify(r.body && r.body.skills)}`);
const leak = JSON.stringify(r.body || {});
check('③ 公开主页拿不到 profile 其余任何一项（电话 / 照护卡 / 饮食）', !('profile' in (r.body || {})) && leak.indexOf('13800000000') < 0 && leak.indexOf('葡萄') < 0 && leak.indexOf('狗粮') < 0);
// ④
r = await openCard();
check('④ 帮忙照看的人用交接码打开照护卡：拿得到本领', r.status === 200 && r.body.ready === true && eq(r.body.skills, ['握手', '坐下', '转圈']), `status=${r.status} ${JSON.stringify(r.body && r.body.skills)}`);
// ⑤
r = await patch({ food: '换了一种狗粮' });
r = await openPublic();
check('⑤ 只改别的资料（不带 skills）→ 已挑的本领还在', eq(r.body.skills, ['握手', '坐下', '转圈']));
r = await patch({ skills: [] });
check('⑤ 传空数组 → 回包就是空', r.status === 200 && eq(r.body.pet.profile.skills, []));
r = await openPublic();
check('⑤ 清空之后朋友主页也没有了', eq(r.body.skills, []));
// ⑥
r = await patch({ skills: ['握手'] }, { 'x-wx-openid': OTHER_OPENID });
const after = (await db.query(`SELECT profile FROM pets WHERE id = 'sk1'`)).rows[0].profile;
check('⑥ 别人改不了这只的本领', r.status !== 200 && eq(after.skills, []), `status=${r.status}`);

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
