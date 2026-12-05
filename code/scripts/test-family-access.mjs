/**
 * 家人一起养 · 家里人能做什么 —— 验收（2026-09-30 · 第二期 2c · CARE_SHARING_PLAN §3 那张表）
 *
 * 跑法：node scripts/test-family-access.mjs   （pglite 跑真 SQL，零成本、不连线上库、不出网）
 *
 *   ① 健康记录：家人能记，记下是谁记的；只能改删自己记的，别人记的只能看、文字格不能改、一串里碰了别人的整串不做；主人能删全部
 *   ② 朋友记的照看记录：家人看得到，主人隐藏掉的看不到；隐藏 / 恢复只有主人
 *   ③ 品种怎么养：家人能看
 *   ④ 私密照片：家人只换得到健康记录里的那几张，私密日记的照片换不到；主人都换得到
 *   ⑤ 传照片：家人只能传私密照片（便便那种）；换形象 / 公开图 / 视频 403
 *   ⑥ /api/me：一起养的在 sharedPets，不进 pets[]；里面没有开销、走丢设置、主人电话、拿私密日记写的近况
 *   ⑦ 邀请制大门：只有一起养的宠物的人也算进了门；光发了申请不算
 *   ⑧ 只有主人的接口：家人改名 / 删宠物 / 发照护卡 / 私密日记 / 小助手 一律挡住
 *   ⑨ 被移除之后：马上什么都做不了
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
export async function checkText(content) { globalThis.__SEC_CALLS__ = (globalThis.__SEC_CALLS__ || 0) + 1; return { pass: !String(content).includes('坏') }; }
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
const OWNER = U(1), MOM = U(2), STRANGER = U(3), ASKER = U(4);
for (const id of [OWNER, MOM, STRANGER, ASKER]) await q('INSERT INTO users (id) VALUES ($1)', [id]);
const profile = {
  sex: '公', birthday: '2024-03-01', ownerPhone: '13800001111',
  health: { poops: [{ id: 'pp1', date: '2026-09-29', shape: '成形', flags: [], photos: ['pets/p1/private/poop1.jpg'], note: '' }], allergies: '牛肉' },
  expenses: [{ id: 'e1', amount: 120, date: '2026-09-01', note: '猫粮' }],
  walks: [{ id: 'wk1', date: '2026-09-29', minutes: 30 }],
  lost: { on: false, phone: '13800001111', wechat: 'owner_wx' },
  boarding: { feeding: '早晚各一顿', toilet: '一天两次', recap: '拿私密日记写的近况', owner: { phone: '13800001111', wechat: 'owner_wx', backup: '138', emergencyVet: '宠物医院', canTreat: true } },
  externalRefs: { his: 'x' },
};
await q(`INSERT INTO pets (id, owner_id, name, species, breed, profile) VALUES ('p1', $1, '豆豆', 'dog', '柯基', $2::jsonb)`, [OWNER, JSON.stringify(profile)]);
await q("INSERT INTO pet_members (pet_id, user_id, label, slot, via, approved_by) VALUES ('p1', $1, '妈妈', 1, 'link', $2)", [MOM, OWNER]);

const H = async (p) => (await import(pathToFileURL(ROOT + p).href)).default;
const health = await H('/api/pet/health.js');
const careNote = await H('/api/pet/care-note.js');
const breed = await H('/api/pet/breed-care.js');
const sign = await H('/api/media/sign.js');
const upload = await H('/api/media/upload.js');
const me = await H('/api/me/index.js');
const petsPatch = await H('/api/pets/[petId].js');
const boardingToken = await H('/api/pet/boarding-token.js');
const logs = await H('/api/logs.js');
const assistant = await H('/api/pet/assistant.js');
const { getCircleStatus } = await import(pathToFileURL(ROOT + '/lib/circle.js').href);
const { familyPetView } = await import(pathToFileURL(ROOT + '/lib/pet-access.js').href);
const { getPetById } = await import(pathToFileURL(ROOT + '/lib/pets.js').href);

section('① 健康记录');
let r = await callH(health, MOM, { method: 'POST', body: { petId: 'p1', ops: [{ op: 'upsert', kind: 'weights', entry: { id: 'w1', date: '2026-09-30', value: 11.2 } }] } });
let h = (await q("SELECT profile->'health' h FROM pets WHERE id='p1'")).rows[0].h;
check('妈妈记了一次体重', r.status === 200 && h.weights[0].id === 'w1', `status=${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
check('  记下是妈妈记的', h.weights[0].by && h.weights[0].by.uid === MOM);
check('  主人原来的记录一条没少', h.poops.length === 1 && h.allergies === '牛肉');
r = await callH(health, STRANGER, { method: 'POST', body: { petId: 'p1', ops: [{ op: 'remove', id: 'w1' }] } });
check('陌生人：403', r.status === 403);
const HP = (user, ops) => callH(health, user, { method: 'POST', body: { petId: 'p1', ops } });
const hNow = async () => (await q("SELECT profile->'health' h FROM pets WHERE id='p1'")).rows[0].h;
r = await HP(MOM, [{ op: 'upsert', kind: 'weights', entry: { id: 'w1', date: '2026-09-30', value: 11.4 } }]);
check('家人改自己记的那条：行', r.status === 200 && (await hNow()).weights.find((w) => w.id === 'w1').value === 11.4, `status=${r.status}`);
r = await HP(MOM, [{ op: 'upsert', kind: 'poops', entry: { id: 'pp1', date: '2026-09-29', shape: '稀', flags: [], photos: [], note: '' } }]);
check('🔴 家人改主人记的那条：403，原样没动（团队评审 09-30 定：别人记的只能看）', r.status === 403 && (await hNow()).poops[0].shape === '成形', `status=${r.status}`);
r = await HP(MOM, [{ op: 'remove', id: 'pp1' }]);
check('🔴 家人删主人记的那条：403，还在', r.status === 403 && (await hNow()).poops.length === 1, `status=${r.status}`);
r = await HP(MOM, [{ op: 'set', field: 'allergies', value: '没有' }]);
check('  家人改过敏这种文字格：403（一整格不是一条）', r.status === 403 && (await hNow()).allergies === '牛肉');
r = await HP(MOM, [{ op: 'upsert', kind: 'weights', entry: { id: 'w2', date: '2026-09-30', value: 11.5 } }, { op: 'remove', id: 'pp1' }]);
check('  一串里有一下碰了别人的：整串都不做（新记的那条也没进去）', r.status === 403 && !(await hNow()).weights.some((w) => w.id === 'w2'));
r = await HP(OWNER, [{ op: 'upsert', kind: 'weights', entry: { id: 'w0', date: '2026-09-28', value: 11 } }]);
r = await HP(MOM, [{ op: 'remove', id: 'w0' }]);
check('  主人新记的（带 by）家人也删不了', r.status === 403 && (await hNow()).weights.some((w) => w.id === 'w0'));
r = await HP(MOM, [{ op: 'remove', id: 'nope' }]);
check('  删一条不存在的：什么都不做、不报错', r.status === 200);
r = await HP(OWNER, [{ op: 'remove', id: 'w0' }]);
check('主人能删全部（包括自己的）', r.status === 200 && !(await hNow()).weights.some((w) => w.id === 'w0'));

section('② 朋友记的照看记录');
await callH(careNote, OWNER, { method: 'GET', query: { petId: 'p1' } }); // 懒建表
await q(`INSERT INTO care_notes (pet_id, owner_id, token_key, items, text, author_label) VALUES
  ('p1', $1, 'k', '{"ate":"yes"}', '吃得很香', '小王'), ('p1', $1, 'k', '{"poop":"ok"}', '不想给家人看的', '小李')`, [OWNER]).catch((e) => console.log('   (建测试数据)', e.message));
await q("UPDATE care_notes SET hidden_at = now() WHERE text = '不想给家人看的'");
r = await callH(careNote, OWNER, { method: 'GET', query: { petId: 'p1' } });
const ownerN = (r.body.items || []).length;
r = await callH(careNote, MOM, { method: 'GET', query: { petId: 'p1' } });
check('家人看得到朋友记的', r.status === 200 && (r.body.items || []).some((x) => x.text === '吃得很香'), `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
check('  主人隐藏掉的那条家人看不到（主人自己看得到）', ownerN === 2 && !(r.body.items || []).some((x) => x.text === '不想给家人看的'), `owner=${ownerN}`);
const nid = ((await q("SELECT id FROM care_notes WHERE text = '吃得很香'")).rows[0] || {}).id;
r = await callH(careNote, MOM, { method: 'POST', body: { petId: 'p1', hide: nid } });
check('  家人不能隐藏：403', r.status === 403, `status=${r.status}`);
r = await callH(careNote, STRANGER, { method: 'GET', query: { petId: 'p1' } });
check('  陌生人：403', r.status === 403);

section('③ 品种怎么养');
r = await callH(breed, MOM, { method: 'GET', query: { petId: 'p1' } });
check('家人能看', r.status === 200, `status=${r.status}`);
r = await callH(breed, STRANGER, { method: 'GET', query: { petId: 'p1' } });
check('陌生人：403', r.status === 403);

section('④ 私密照片');
const keys = ['pets/p1/private/poop1.jpg', 'pets/p1/private/diary-secret.jpg'];
r = await callH(sign, MOM, { method: 'POST', body: { keys } });
check('家人：便便照片（健康记录里写着的）换得到', !!(r.body.urls || {})['pets/p1/private/poop1.jpg'], JSON.stringify(r.body));
check('🔴 家人：私密日记的照片换不到', !(r.body.urls || {})['pets/p1/private/diary-secret.jpg']);
r = await callH(sign, OWNER, { method: 'POST', body: { keys } });
check('主人：两张都换得到', Object.keys(r.body.urls || {}).length === 2);
r = await callH(sign, STRANGER, { method: 'POST', body: { keys } });
check('陌生人：一张都换不到', !Object.keys(r.body.urls || {}).length);

section('⑤ 传照片');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
r = await callH(upload, MOM, { method: 'POST', body: { petId: 'p1', dataUrl: png, assetType: 'diary_photo' } });
check('家人传便便照片：能传，落在私密目录', r.status === 200 && r.body.private === true && String(r.body.key).startsWith('pets/p1/private/'), `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
for (const t of ['generated_image', 'original_photo', 'home_bg', 'idle_video']) {
  r = await callH(upload, MOM, { method: 'POST', body: { petId: 'p1', dataUrl: png, assetType: t } });
  check(`  家人传 ${t}：403`, r.status === 403, `status=${r.status}`);
}
// 排 bug 4-8（2026-10-13）：家人「家人可见」日常的配图（post_image）放开——照常公开 + 送审；发出去只能是家人档（发帖接口管）。
r = await callH(upload, MOM, { method: 'POST', body: { petId: 'p1', dataUrl: png, assetType: 'post_image' } });
check('  家人传日常配图 post_image：能传（不再 403）、不碰形象', r.status === 200 && r.body.private !== true, `status=${r.status}`);
r = await callH(upload, MOM, { method: 'POST', body: { petId: 'p1', dataUrl: 'data:video/mp4;base64,AAAA', assetType: 'diary_photo' } });
check('  家人拿「私密照片」的名义传视频：403', r.status === 403, `status=${r.status}`);
check('  图没被换（家人动不了形象）', (await q("SELECT image_url FROM pets WHERE id='p1'")).rows[0].image_url === null);

section('⑥ /api/me');
r = await callH(me, MOM, { method: 'GET' });
const sp = (r.body && r.body.sharedPets) || [];
check('一起养的在 sharedPets', r.status === 200 && sp.length === 1 && sp[0].id === 'p1' && sp[0].role === 'family', `status=${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
check('🔴 不进 pets[]（不影响切换、建宠上限、额度）', Array.isArray(r.body.pets) && !r.body.pets.length);
const v = sp[0] || { profile: { boarding: { owner: {} } } };
check('  有健康记录、怎么喂、医院', v.profile.health && v.profile.health.poops.length === 1 && v.profile.boarding.feeding === '早晚各一顿' && v.profile.boarding.owner.emergencyVet === '宠物医院');
const blob = JSON.stringify(v);
check('🔴 没有开销、遛弯、走丢设置、预留位', !v.profile.expenses && !v.profile.walks && !v.profile.lost && !v.profile.externalRefs, Object.keys(v.profile).join(','));
check('🔴 没有主人电话、微信（主人信息里、照护卡里、走丢里都没有）', !blob.includes('13800001111') && !blob.includes('owner_wx'));
check('🔴 没有拿私密日记写的近况', !blob.includes('拿私密日记写的近况'));
r = await callH(me, OWNER, { method: 'GET' });
check('主人那边：pets[] 照旧、sharedPets 是空的', r.body.pets.length === 1 && !r.body.sharedPets.length);
await q("INSERT INTO pet_member_requests (pet_id, user_id, via, label, expires_at) VALUES ('p1', $1, 'tag', '爸爸', now() + interval '1 day')", [ASKER]);
r = await callH(me, OWNER, { method: 'GET' });
check('主人那边带着「还有几张家人申请没处理」', r.body.familyRequests === 1, `familyRequests=${r.body.familyRequests}`);
const fv = familyPetView(await getPetById('p1'));
check('familyPetView 只认白名单：pets 表以后多了字段也不会带出去', !('ownerId' in fv) && !('pendingVideo' in fv) && !('videoGenCount' in fv));

section('⑦ 邀请制大门');
check('只有一起养的宠物的人：算进了门', (await getCircleStatus(MOM)).member === true && (await getCircleStatus(MOM)).via === 'family');
check('光发了申请、主人还没同意：不算', (await getCircleStatus(ASKER)).member === false);

section('⑧ 只有主人的');
r = await callH(petsPatch, MOM, { method: 'PATCH', query: { petId: 'p1' }, body: { name: '改个名' } });
check('家人改名：403', r.status === 403 && (await q("SELECT name FROM pets WHERE id='p1'")).rows[0].name === '豆豆', `status=${r.status}`);
r = await callH(petsPatch, MOM, { method: 'DELETE', query: { petId: 'p1' } });
check('家人删宠物：挡住', r.status >= 400 && (await q("SELECT 1 FROM pets WHERE id='p1'")).rows.length === 1, `status=${r.status}`);
r = await callH(boardingToken, MOM, { method: 'POST', body: { petId: 'p1' } });
check('家人发照护卡：403', r.status === 403, `status=${r.status}`);
r = await callH(logs, MOM, { method: 'GET', query: { petId: 'p1' } });
check('家人看私密日记：403', r.status === 403, `status=${r.status}`);
r = await callH(assistant, MOM, { method: 'POST', body: { petId: 'p1', messages: [{ role: 'user', content: '你好' }] } });
check('🔴 家人用主人那个小助手（会读私密日记）：403', r.status === 403, `status=${r.status}`);

section('⑨ 被移除之后');
await q("UPDATE pet_members SET status = 'removed', ended_at = now() WHERE user_id = $1", [MOM]);
r = await callH(health, MOM, { method: 'POST', body: { petId: 'p1', ops: [{ op: 'remove', id: 'w1' }] } });
check('🔴 移除之后马上记不了：403', r.status === 403);
r = await callH(sign, MOM, { method: 'POST', body: { keys } });
check('  照片也换不到了', !Object.keys(r.body.urls || {}).length);
r = await callH(me, MOM, { method: 'GET' });
check('  /api/me 里也没了', !(r.body.sharedPets || []).length);
r = await callH(careNote, MOM, { method: 'GET', query: { petId: 'p1' } });
check('  照看记录也看不到了', r.status === 403);

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
