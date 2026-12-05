/**
 * 家人一起养 · 家人版「问问 TA」—— 验收（2026-09-30 · 第二期 2f · CARE_SHARING_PLAN §3「小助手」那一行 + §10.2 红线）
 *
 * 跑法：node scripts/test-family-assistant.mjs   （pglite 跑真 SQL；模型、内容安全换成替身，绝不出网）
 *
 *   ① 家人能问；喂给模型的有档案、最近记下的（带谁记的）、朋友的照看记录
 *   ② 🔴 喂给模型的里面没有：主人的私密日记、「TA 记得的事」、开销、主人电话微信、拿私密日记写的近况、主人隐藏掉的照看记录
 *   ③ 🔴 问完不往「TA 记得的事」里写任何东西
 *   ④ 门：主人用这个 403（主人有自己那个）、陌生人 403、被移除的 403、没登录 401
 *   ⑤ 内容安全：输入不过 / 审核没配 → 不答、不扣次数；输出不过 → 不答、退回次数
 *   ⑥ 每天上限；模型挂了退回次数；急停 FAMILY_AI_ENABLED=false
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
export function getWxOpenid() { return null; }
export async function optionalAuth(req) { try { return await requireAuth(req); } catch (e) { return null; } }
export default { requireAuth, optionalAuth };
`;
const secStub = `
export async function checkText(content) { globalThis.__SEC_CALLS__ = (globalThis.__SEC_CALLS__ || 0) + 1; if (globalThis.__SEC_SKIP__) return { pass: true, skipped: true }; return { pass: !String(content).includes('坏') }; }
export async function checkTexts(list) { for (const t of list || []) { const r = await checkText(t); if (!r.pass) return r; } return { pass: true }; }
export async function mediaCheckAsync() { return { ok: true, skipped: true }; }
export function lastSecCheck() { return null; }
export function isConfigured() { return true; }
export function hasWxApiAuth() { return false; }
export default { checkText, checkTexts, mediaCheckAsync };
`;
// 私图签名：不连密钥，签出来就是「signed:<key>」，看得出签了哪几张
const pmStub = `
export function privateMediaUrl(key) { return key ? 'signed:' + key : ''; }
export function verifyPrivateMediaToken() { return ''; }
export function mimeForKey() { return 'image/png'; }
export default { privateMediaUrl, verifyPrivateMediaToken, mimeForKey };
`;
// 存储 / 图审 / 背景自愈 / 会动版对账：测试里一律不出网
const storageStub = `
export function put(key) { return Promise.resolve({ key, url: 'https://cdn.test/' + key }); }
export function get() { return Promise.resolve(null); }
export function del() { return Promise.resolve(true); }
export function publicUrl(k) { return 'https://cdn.test/' + k; }
export function signedUrl(k) { return Promise.resolve('https://cdn.test/' + k); }
export function putFromUrl(k) { return Promise.resolve({ key: k, url: 'https://cdn.test/' + k }); }
export function activeProvider() { return 'local'; }
export default { put, get, del, publicUrl, signedUrl, putFromUrl, activeProvider };
`;
const modStub = `
export async function registerAndCheck() { return { checkId: 'c1', status: 'pending' }; }
export async function isPublicImageApproved() { return true; }
export async function moderatePublicImage() { return { ok: true }; }
export async function fireImageModeration() {}
export async function getModerationStatus() { return null; }
export async function cleanupSourcePhoto() {}
export async function dropModerationRow() {}
export default { registerAndCheck, isPublicImageApproved };
`;
const rematteStub = `
export function selfHealPetsInBackground() {}
export function isRawImage() { return false; }
export default { selfHealPetsInBackground };
`;
const reconcileStub = `
export async function reconcileOwnerPendingVideos() {}
export async function reconcilePendingVideo() {}
export default { reconcileOwnerPendingVideos };
`;
// 模型替身：记下每次喂进去的全部内容，回一句固定的 JSON
const arkStub = `
globalThis.__ARK__ = globalThis.__ARK__ || [];
export function hasTextModel() { return true; }
export async function arkChat(o) {
  globalThis.__ARK__.push(o);
  if (globalThis.__ARK_DOWN__) return null;
  return { text: globalThis.__ARK_TEXT__ || '{"reply":"今天妈妈已经喂过药了","urgent":false}' };
}
export default { hasTextModel, arkChat };
`;
const rateStub = 'export async function assertRateLimit() {}\nexport default { assertRateLimit };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/auth.js').href]: authStub,
    [pathToFileURL(ROOT + '/lib/safety-rate-limit.js').href]: rateStub,
    [pathToFileURL(ROOT + '/lib/wechat-sec.js').href]: secStub,
    [pathToFileURL(ROOT + '/lib/private-media.js').href]: pmStub,
    [pathToFileURL(ROOT + '/lib/storage/provider.js').href]: storageStub,
    [pathToFileURL(ROOT + '/lib/moderation.js').href]: modStub,
    [pathToFileURL(ROOT + '/lib/genai/rematte.js').href]: rematteStub,
    [pathToFileURL(ROOT + '/lib/petvideo-reconcile.js').href]: reconcileStub,
    [pathToFileURL(ROOT + '/lib/ark-text.js').href]: arkStub,
  },
} });

let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);
const q = (text, params) => db.query(text, params || []);

function callH(handler, user, { method = 'GET', query = {}, body = null } = {}) {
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



const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const OWNER = U(1), MOM = U(2), DAD = U(3), STRANGER = U(4);
for (const id of [OWNER, MOM, DAD, STRANGER]) await q('INSERT INTO users (id) VALUES ($1)', [id]);
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const profile = {
  ownerPhone: '13800001111',
  health: {
    medications: [{ id: 'm1', name: '驱虫药', date: today, by: { uid: MOM } }],
    weights: [{ id: 'w1', date: today, value: 11.2, by: { uid: DAD } }, { id: 'w0', date: today, value: 11.0 }],
    allergies: '牛肉',
  },
  expenses: [{ id: 'e1', amount: 888, date: today, note: '体检花了八百八' }],
  lost: { on: false, phone: '13800001111', wechat: 'owner_wx' },
  boarding: { feeding: '早晚各一顿', recap: '主人私密近况句子', owner: { phone: '13800001111', wechat: 'owner_wx' } },
};
await q(`INSERT INTO pets (id, owner_id, name, species, breed, profile) VALUES ('p1', $1, '豆豆', 'dog', '柯基', $2::jsonb)`, [OWNER, JSON.stringify(profile)]);
await q("INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('p1', $1, '妈妈', 1, 'link'), ('p1', $2, '爸爸', 2, 'tag')", [MOM, DAD]);
const logs = await import(pathToFileURL(ROOT + '/api/logs.js').href);  // 让日记表建起来
await q(`INSERT INTO pet_logs (pet_id, owner_id, log_date, type, text) VALUES ('p1', $1, CURRENT_DATE, 'other', '主人私密日记内容句子')`, [OWNER]).catch((e) => console.log('   (日记表)', e.message));
await q(`INSERT INTO pet_memories (pet_id, created_by_owner_id, text) VALUES ('p1', $1, '主人写的TA记得的事句子')`, [OWNER]).catch((e) => console.log('   (记忆表)', e.message));
const careNote = (await import(pathToFileURL(ROOT + '/api/pet/care-note.js').href)).default;
await callH(careNote, OWNER, { method: 'GET', query: { petId: 'p1' } });   // 懒建照看记录表
await q(`INSERT INTO care_notes (pet_id, owner_id, token_key, items, text, author_label) VALUES
  ('p1', $1, 'k', '{}', '朋友说吃得很香', '小王'), ('p1', $1, 'k', '{}', '主人隐藏掉的照看句子', '小李')`, [OWNER]);
await q("UPDATE care_notes SET hidden_at = now() WHERE text = '主人隐藏掉的照看句子'");

const fa = (await import(pathToFileURL(ROOT + '/api/pet/family-assistant.js').href)).default;
const ask = (user, text = '今天喂过药了吗') => callH(fa, user, { method: 'POST', body: { petId: 'p1', messages: [{ role: 'user', content: text }] } });
const used = async (u) => ((await q('SELECT count FROM family_assistant_usage WHERE user_id = $1', [u])).rows[0] || {}).count || 0;
const memN = async () => (await q("SELECT count(*)::int n FROM pet_memories WHERE pet_id='p1'")).rows[0].n;

section('① 家人能问');
globalThis.__ARK__ = [];
const mem0 = await memN();
let r = await ask(MOM);
check('妈妈问：有回答', r.status === 200 && r.body.ok === true && !!r.body.reply, `status=${r.status} ${JSON.stringify(r.body)}`);
const prompt = JSON.stringify((globalThis.__ARK__[0] || {}).messages || []);
check('喂进去的有档案（过敏、怎么喂）', prompt.includes('牛肉') && prompt.includes('早晚各一顿'));
check('  有最近记下的，带谁记的：「你」记的药、爸爸记的体重、主人记的体重', prompt.includes('你记：吃药') && prompt.includes('爸爸记：体重') && prompt.includes('主人记：体重'), prompt.slice(0, 50));
check('  有朋友的照看记录', prompt.includes('朋友说吃得很香'));
check('  知道是谁在问（妈妈）', prompt.includes('「妈妈」'));

section('② 🔴 不该喂进去的');
check('没有主人的私密日记', !prompt.includes('主人私密日记内容句子'));
check('没有「TA 记得的事」', !prompt.includes('主人写的TA记得的事句子'));
check('没有开销', !prompt.includes('体检花了八百八') && !prompt.includes('888'));
check('没有主人电话微信', !prompt.includes('13800001111') && !prompt.includes('owner_wx'));
check('没有拿私密日记写的近况', !prompt.includes('主人私密近况句子'));
check('没有主人隐藏掉的照看记录', !prompt.includes('主人隐藏掉的照看句子'));

section('③ 🔴 不写记忆');
check('问完「TA 记得的事」一条没多', (await memN()) === mem0);

section('④ 门');
r = await ask(OWNER);
check('主人用家人版：403（主人有自己那个）', r.status === 403);
r = await ask(STRANGER);
check('陌生人：403', r.status === 403);
r = await callH(fa, null, { method: 'POST', body: { petId: 'p1', messages: [{ role: 'user', content: 'hi' }] } });
check('没登录：401', r.status === 401);

section('⑤ 内容安全');
let before = await used(DAD);
r = await ask(DAD, '坏问题');
check('输入不过：不答、不扣次数', r.body.ok === false && r.body.reason === 'security' && (await used(DAD)) === before);
globalThis.__SEC_SKIP__ = true;
r = await ask(DAD);
check('审核没配：宁可不答（非主人 AI 一律 fail closed）', r.body.ok === false && r.body.reason === 'security' && (await used(DAD)) === before);
globalThis.__SEC_SKIP__ = false;
globalThis.__ARK_DOWN__ = true;
r = await ask(DAD);
check('模型挂了：不答、退回次数', r.body.ok === false && r.body.reason === 'ai_unavailable' && (await used(DAD)) === before);
globalThis.__ARK_DOWN__ = false;

section('⑥ 上限 / 急停 / 被移除');
await q("INSERT INTO family_assistant_usage (user_id, pet_id, day, count) VALUES ($1, 'p1', CURRENT_DATE, 20) ON CONFLICT (user_id, pet_id, day) DO UPDATE SET count = 20", [DAD]);
r = await ask(DAD);
check('一天问满 20 次：明天再来', r.body.ok === false && r.body.reason === 'limit');
process.env.FAMILY_AI_ENABLED = 'false';
r = await ask(MOM);
check('FAMILY_AI_ENABLED=false：休息中', r.body.ok === false && r.body.reason === 'not_open');
delete process.env.FAMILY_AI_ENABLED;
await q("UPDATE pet_members SET status = 'removed' WHERE user_id = $1", [MOM]);
r = await ask(MOM);
check('🔴 被移除之后：403', r.status === 403);

section('⑦ 顺手记（2026-10-08）：聊到今天的事 → 一键记进 TA 的日常（家人档）');
await q("UPDATE pet_members SET status = 'active' WHERE user_id = $1", [MOM]);
await q("UPDATE family_assistant_usage SET count = 0");
globalThis.__ARK_TEXT__ = '{"reply":"听起来今天玩得很开心呀","urgent":false,"record":{"text":"下午在小区草地追了半小时球"}}';
r = await ask(MOM, '今天带它去草地玩球了');
check('有顺手记建议，只给日常（diary）', r.body.ok === true && r.body.record && r.body.record.kind === 'diary' && r.body.record.text === '下午在小区草地追了半小时球', JSON.stringify(r.body));
check('  口令里说清楚了 record 怎么给', JSON.stringify((globalThis.__ARK__[globalThis.__ARK__.length - 1] || {}).messages || []).includes('record'));
globalThis.__ARK_TEXT__ = '{"reply":"好的","urgent":false,"record":{"text":"坏的记录句子"}}';
r = await ask(MOM, '今天怎么样');
check('建议没过审：丢建议、回答照给', r.body.ok === true && r.body.reply === '好的' && r.body.record === null);
globalThis.__ARK_TEXT__ = '{"reply":"可能要尽快就医，先联系主人","urgent":true,"record":{"text":"下午吐了三次"}}';
r = await ask(MOM, '它一直在吐');
check('要就医的那一轮不给建议', r.body.ok === true && r.body.urgent === true && r.body.record === null);
globalThis.__ARK_TEXT__ = '{"reply":"可以吃一点点","urgent":false,"record":null}';
r = await ask(MOM, '能吃苹果吗');
check('只是提问：没有建议', r.body.ok === true && r.body.record === null);
globalThis.__SEC_SKIP__ = true;
globalThis.__ARK_TEXT__ = '{"reply":"好的","urgent":false,"record":{"text":"晚上散步了"}}';
r = await ask(MOM, '晚上散步了');
check('审核没配：整轮不答（建议当然也没有）', r.body.ok === false && !r.body.record);
globalThis.__SEC_SKIP__ = false;
delete globalThis.__ARK_TEXT__;

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
