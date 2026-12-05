/**
 * 健康记录按条写 —— 验收（2026-09-30 · 家人一起养第二期 2a · CARE_SHARING_PLAN §10.2）
 *
 * 跑法：node scripts/test-health-ops.mjs   （pglite 跑真 SQL，零成本、不连线上库）
 *
 *   ① 新记一条：放最前面，记下是谁记的（by.uid）
 *   ② 🔴 两台手机先后记（后记的那台手上没有先记的那条）：两条都在——这就是这次要修的毛病
 *   ③ 改一条：原位替换，「谁记的」不变；删一条：不管在哪一类都删得掉；改文字格
 *   ④ 满了（120 条）不许再加、改原来的照样能改
 *   ⑤ 老路整份写：前端带来的 by 不认，库里有的按 id 接回去
 *   ⑥ 门：别人家的宠物 403、认不得的动作 / 类别 400、没登录 401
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
export async function exec(t) { return __db.exec(t); }
export default { sql, ensureSchema, exec };
`;
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
// 谁在调：测试里用请求头 x-test-user 直接指定（真线上走 callContainer 的 openid）
const authStub = `
export async function requireAuth(req) {
  const id = req.headers && req.headers['x-test-user'];
  if (!id) { const e = new Error('Unauthorized'); e.status = 401; throw e; }
  return { userId: id, openid: 'o-' + id.slice(0, 8) };
}
export async function optionalAuth(req) { try { return await requireAuth(req); } catch (e) { return null; } }
export default { requireAuth, optionalAuth };
`;
const rateStub = 'export async function assertRateLimit() {}\nexport default { assertRateLimit };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/auth.js').href]: authStub,
    [pathToFileURL(ROOT + '/lib/safety-rate-limit.js').href]: rateStub,
  },
} });

const handler = (await import(pathToFileURL(ROOT + '/api/pet/health.js').href)).default;
const { carryHealthBy } = await import(pathToFileURL(ROOT + '/lib/pet-profile.js').href);

let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);
const q = (text, params) => db.query(text, params || []);

function call(user, { method = 'GET', query = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { let parsed = null; try { parsed = d ? JSON.parse(d) : null; } catch (e) { parsed = d; } resolve({ status: this.statusCode, body: parsed }); return this; },
    };
    const headers = { host: 'localhost' };
    if (user) headers['x-test-user'] = user;
    // POST 的请求体故意走「流」而不是 req.body 对象：线上 express 就是这样，流只能读一次。
    //   门口提前读了一次、下面各分支再读一次的话，第二次会永远等不到 end——这里用超时兜住报错。
    const req = { method, query, headers, url: '/', on() {} };
    if (body) {
      const raw = JSON.stringify(body);
      const listeners = {};
      req.on = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); if (ev === 'end') setTimeout(() => { (listeners.data || []).forEach((f) => f(raw)); fn(); }, 0); return req; };
    }
    const timer = setTimeout(() => resolve({ status: 'hang', body: null }), 3000);
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }))
      .finally(() => clearTimeout(timer));
  });
}

const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
for (const id of [OWNER, OTHER]) await q('INSERT INTO users (id) VALUES ($1)', [id]);
await q(`INSERT INTO pets (id, owner_id, name, species, profile) VALUES
  ('p1', $1, '豆豆', 'dog', '{"health":{"vaccines":[{"id":"v1","name":"犬四联","date":"2026-08-01"}],"allergies":"牛肉"}}'),
  ('p2', $1, '空空', 'cat', '{}')`, [OWNER]);
const health = async (id) => ((await q("SELECT profile->'health' AS h FROM pets WHERE id=$1", [id])).rows[0] || {}).h || {};
const post = (user, body) => call(user, { method: 'POST', body });

section('① 新记一条');
let r = await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'weights', entry: { id: 'w1', date: '2026-09-29', value: 5.2 } }] });
let h = await health('p1');
check('写进去了、回的是最新那份', r.status === 200 && r.body.ok && r.body.health.weights.length === 1, `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
check('记下是谁记的（by.uid＝主人）', h.weights[0].by && h.weights[0].by.uid === OWNER, JSON.stringify(h.weights[0]));
check('别的类别原样（疫苗、过敏没动）', h.vaccines.length === 1 && h.allergies === '牛肉');
r = await post(OWNER, { petId: 'p2', ops: [{ op: 'upsert', kind: 'vaccines', entry: { id: 'v9', name: '猫三联', date: '2026-09-01' } }] });
check('原来一点健康记录都没有的也能记（profile 里连 health 这个键都没有）', r.status === 200 && (await health('p2')).vaccines.length === 1, `status=${r.status}`);

section('② 🔴 两台手机先后记');
await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'weights', entry: { id: 'wA', date: '2026-09-30', value: 5.3 } }] });
await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'weights', entry: { id: 'wB', date: '2026-09-30', value: 5.4 } }] });
h = await health('p1');
check('两台手机各记的一条都在（以前后记的整份推上来会把先记的吞掉）', ['wA', 'wB', 'w1'].every((id) => h.weights.some((w) => w.id === id)), JSON.stringify(h.weights.map((w) => w.id)));
check('新的放最前面', h.weights[0].id === 'wB');
const both = await Promise.all([
  post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'symptoms', entry: { id: 's1', tags: ['咳嗽'], date: '2026-09-30' } }] }),
  post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'symptoms', entry: { id: 's2', tags: ['拉稀'], date: '2026-09-30' } }] }),
]);
h = await health('p1');
check('同时发两条也都在', both.every((x) => x.status === 200) && ['s1', 's2'].every((id) => h.symptoms.some((s) => s.id === id)), JSON.stringify(h.symptoms));

section('③ 改 / 删 / 文字格');
await q("UPDATE pets SET profile = jsonb_set(profile, '{health,weights,2,by}', '{\"uid\":\"33333333-3333-3333-3333-333333333333\"}') WHERE id='p1'");
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'weights', entry: { id: 'w1', date: '2026-09-29', value: 5.25 } }] });
h = await health('p1');
const w1 = h.weights.find((w) => w.id === 'w1');
check('改一条：原位替换、数对了', w1.value === 5.25 && h.weights.indexOf(w1) === 2, JSON.stringify(h.weights.map((w) => w.id)));
check('  「谁记的」还是原来那个人（改的人不算记的人）', w1.by && w1.by.uid === '33333333-3333-3333-3333-333333333333', JSON.stringify(w1));
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'remove', id: 'v1' }, { op: 'remove', id: 'wA' }, { op: 'remove', id: 'nope' }] });
h = await health('p1');
check('删：疫苗那条、体重那条都删掉了（不用说在哪一类）；没有的编号什么都不做', r.status === 200 && !h.vaccines.length && !h.weights.some((w) => w.id === 'wA') && h.weights.length === 2);
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'set', field: 'allergies', value: '牛肉、鸡肉' }, { op: 'set', field: 'vetPhone', value: '0571-1234' }] });
h = await health('p1');
check('文字格：过敏、医院电话改了，别的记录不动', h.allergies === '牛肉、鸡肉' && h.vetPhone === '0571-1234' && h.weights.length === 2 && h.symptoms.length === 2);

section('④ 满了');
const many = Array.from({ length: 120 }, (_, i) => ({ id: 'm' + i, name: '驱虫', date: '2026-01-01' }));
await q("UPDATE pets SET profile = jsonb_set(profile, '{health,deworming}', $1::jsonb) WHERE id='p1'", [JSON.stringify(many)]);
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'deworming', entry: { id: 'm999', name: '驱虫', date: '2026-09-30' } }] });
check('满 120 条再加 → 409，不悄悄丢', r.status === 409, `status=${r.status}`);
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'deworming', entry: { id: 'm5', name: '体内驱虫', date: '2026-09-30' } }] });
check('  满了改原来那条照样能改', r.status === 200 && (await health('p1')).deworming.find((d) => d.id === 'm5').name === '体内驱虫');

section('⑤ 老路整份写：by 只认库里的');
const cleaned = carryHealthBy({ weights: [{ id: 'w1', value: 1, by: { uid: OTHER } }, { id: 'new', value: 2, by: { uid: OTHER } }] }, await health('p1'));
check('库里有这条 → 接回库里的 by；前端带的不认', cleaned.weights[0].by.uid === '33333333-3333-3333-3333-333333333333');
check('库里没有这条 → 不带 by（前端说是谁记的不算）', !cleaned.weights[1].by);

section('⑥ 门');
r = await post(OTHER, { petId: 'p1', ops: [{ op: 'remove', id: 'w1' }] });
check('别人家的宠物：403', r.status === 403, `status=${r.status}`);
r = await post(null, { petId: 'p1', ops: [{ op: 'remove', id: 'w1' }] });
check('没登录：401', r.status === 401, `status=${r.status}`);
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'expenses', entry: { id: 'e1' } }] });
check('认不得的类别（开销不走这里）：400', r.status === 400, `status=${r.status}`);
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'drop', id: 'w1' }] });
check('认不得的动作：400', r.status === 400);
r = await post(OWNER, { petId: 'p1', ops: [{ op: 'upsert', kind: 'weights', entry: { value: 3 } }] });
check('没有编号的一条：400（按条写必须有编号）', r.status === 400);
r = await post(OWNER, { petId: 'p1', ops: [] });
check('空的：400', r.status === 400);
check('一路下来 1 号体重还在（门口挡住的都没写进去）', (await health('p1')).weights.some((w) => w.id === 'w1'));

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
