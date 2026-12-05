/**
 * 出图时「是不是宠物」识别慢了怎么办 + 失败原因带回前端 —— 端到端（2026-09-19 · contract-3 + create-10）
 *
 * 跑法：node scripts/test-image-pet-gate-defer.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite 跑真实 ensureSchema + 真实 api/genai/image.js + lib/pet-photo-gate.js + lib/quota.js；
 * 识别和出图换成本地替身（lib/genai/index.js），能演「识别 9 秒才回 / 10 秒报错 / 出图被内容审核拦」。
 * 🔴 不出网、不花一分钱。要等真实的 8 秒同步窗口，所以整份大约跑 11 秒。
 *
 *   A  识别很快、是宠物 → 照常出图
 *   B  识别很快、是人像 → POST 当场 not_pet，不扣次数（老行为不变）
 *   C  识别 9 秒才回、是人像 → POST 先给 taskId；出图先做完也不交图，等识别 → error + code:not_pet，次数退回
 *   D  识别 9 秒才回、是宠物 → 照常交图，次数照扣
 *   E  识别 8 秒后才报错 → 放行交图，/healthz 记 failOpenAsync（不悄悄放）
 *   F  出图被内容审核拦 → 轮询带回 code:content_blocked（create-10），次数退回
 *   G  计数：deferred / blockedLate / failOpenAsync / ms 分布都在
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
// 识别 / 出图替身：按照片内容决定演哪一出（globalThis.__GEN__ 里写剧本）。
const genaiStub = `
const G = () => globalThis.__GEN__;
export function isConfigured() { return true; }
export function imageGenStats() { return {}; }
export async function validatePhoto({ photo }) { return G().validate(photo); }
export function canValidatePhotos() { return true; }
export async function generateImage({ imageRef }) { return G().generate(imageRef); }
export async function generateProductMockup() { return { ok: false, error: 'not in test' }; }
export async function createVideoTask() { return { ok: false, error: 'not in test' }; }
export async function pollVideoTask() { return { ok: false, error: 'not in test' }; }
export default { isConfigured, imageGenStats, validatePhoto, canValidatePhotos, generateImage, generateProductMockup, createVideoTask, pollVideoTask };
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/init.js').href]: 'export async function ensureReady() {}\nexport default { ensureReady };\n',
    [pathToFileURL(ROOT + '/lib/genai/index.js').href]: genaiStub,
  },
} });
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const u = String(url && url.url ? url.url : url);
  if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
  return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
};
process.env.SOURCE_GATE = 'off';
for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM', 'ADMIN_OPENIDS', 'IMAGE_REMBG_URL', 'PETVIDEO_WORKER_URL', 'STORAGE_PERSIST_GENAI']) delete process.env[k];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PET = { valid: true, hasAnimal: true, humanMain: false };
const HUMAN = { valid: false, hasAnimal: true, humanMain: true };
globalThis.__GEN__ = {
  validate: async (photo) => {
    if (photo.includes('FAST-PET')) return PET;
    if (photo.includes('FAST-HUMAN')) return HUMAN;
    if (photo.includes('SLOW-HUMAN')) { await sleep(9000); return HUMAN; }
    if (photo.includes('SLOW-PET')) { await sleep(9000); return PET; }
    if (photo.includes('SLOW-ERR')) { await sleep(10000); throw new Error('照片识别 HTTP 502'); }
    if (photo.includes('BLOCKED')) return PET;
    return PET;
  },
  generate: async (ref) => {
    await sleep(300);
    if (ref.includes('BLOCKED')) return { ok: false, code: 'content_blocked', error: 'InputImageSensitiveContentDetected', attempts: 1, model: 'm' };
    return { ok: true, url: 'https://example.com/out-' + ref.slice(-8) + '.png', model: 'm', tokens: 1, attempts: 1, rung: 'primary' };
  },
};

const imageApi = (await import(pathToFileURL(ROOT + '/api/genai/image.js').href)).default;
const { petCheckStats, _resetForTest } = await import(pathToFileURL(ROOT + '/lib/pet-photo-gate.js').href);
_resetForTest();

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { resolve({ status: this.statusCode, body: d == null ? null : d }); return this; },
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

// 每一出一个人（都是 default 档 DEMO2026，6 张），次数看得清
const people = {};
let n = 0;
for (const k of ['A', 'B', 'C', 'D', 'E', 'F']) {
  n += 1;
  const id = `0000000${n}-0000-4000-8000-00000000000${n}`;
  const openid = `oTestImgGateAbCdEfGh0${n}`;
  await db.query(`INSERT INTO users (id, beta_code) VALUES ($1, 'DEMO2026')`, [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
  people[k] = { id, openid };
}
const count = async (k) => Number((await db.query('SELECT COALESCE(image_gen_count,0) AS c FROM users WHERE id = $1', [people[k].id])).rows[0].c);
const post = (k, photo) => call(imageApi, { method: 'POST', headers: { 'x-wx-openid': people[k].openid }, body: { imageBase64: 'data:image/jpeg;base64,' + photo, async: true } });
const poll = (taskId) => call(imageApi, { method: 'GET', query: { taskId } });
async function waitDone(taskId, maxMs = 15000) {
  const t0 = Date.now();
  for (;;) {
    const r = await poll(taskId);
    if (r.body && r.body.status !== 'running') return r;
    if (Date.now() - t0 > maxMs) return r;
    await sleep(100);
  }
}

// ───────── A / B · 识别很快（老行为不变）─────────
let r = await post('A', 'FAST-PET-aaaaaaaa');
check('A1 识别很快、是宠物 → 给 taskId', r.body && r.body.taskId, JSON.stringify(r.body));
let t = await waitDone(r.body.taskId);
check('A2 照常交图', t.body && t.body.status === 'done' && /out-/.test(t.body.url || ''), JSON.stringify(t.body));
check('A3 扣 1 次', (await count('A')) === 1);
r = await post('B', 'FAST-HUMAN-bbbbbbb');
check('B1 识别很快、是人像 → 当场 not_pet', r.body && r.body.status === 'not_pet' && !r.body.taskId, JSON.stringify(r.body));
check('B2 不扣次数', (await count('B')) === 0);

// ───────── C / D / E · 识别慢（8 秒没回）：三出一起跑，共用那 8 秒 ─────────
const t0 = Date.now();
const [pc, pd, pe] = await Promise.all([post('C', 'SLOW-HUMAN-ccccccc'), post('D', 'SLOW-PET-ddddddddd'), post('E', 'SLOW-ERR-eeeeeeeee')]);
const postMs = Date.now() - t0;
check('C0 POST 在 8 秒多一点就回（不会拖到 callContainer 15 秒上限）', postMs < 9500, `用时 ${postMs}ms`);
check('C1 识别慢、人像 → 先给 taskId（不再直接放行，也不让手机干等）', pc.body && pc.body.taskId, JSON.stringify(pc.body));
check('C2 这时已经扣了 1 次', (await count('C')) === 1);
await sleep(600);   // 出图替身 300ms 就做完了，但识别还没回
let mid = await poll(pc.body.taskId);
check('C3 出图先做完了也不交图，等识别', mid.body && mid.body.status === 'running', JSON.stringify(mid.body));
t = await waitDone(pc.body.taskId);
check('C4 识别回来是人像 → error + code:not_pet，图不交出去', t.body && t.body.status === 'error' && t.body.code === 'not_pet' && !t.body.url, JSON.stringify(t.body));
check('C5 次数退回', (await count('C')) === 0);
t = await waitDone(pd.body.taskId);
check('D1 识别慢、是宠物 → 照常交图', t.body && t.body.status === 'done' && /out-/.test(t.body.url || ''), JSON.stringify(t.body));
check('D2 次数照扣', (await count('D')) === 1);
t = await waitDone(pe.body.taskId);
check('E1 后台识别也报错 → 放行交图（不能因为识别坏了谁都画不了）', t.body && t.body.status === 'done', JSON.stringify(t.body));

// 同一张人像照再画一次：后台判过的结果进了缓存 → 这次当场 not_pet、不扣（1.2.3 前端认这个，会引导换照片）
r = await post('C', 'SLOW-HUMAN-ccccccc');
check('C6 同一张人像照再点「再画一版」→ 当场 not_pet、不扣', r.body && r.body.status === 'not_pet' && (await count('C')) === 0, JSON.stringify(r.body));

// ───────── F · create-10：出图被内容审核拦 ─────────
r = await post('F', 'BLOCKED-fffffffff');
t = await waitDone(r.body.taskId);
check('F1 轮询带回 code:content_blocked（下一版前端据此请他换照片）', t.body && t.body.status === 'error' && t.body.code === 'content_blocked', JSON.stringify(t.body));
check('F2 次数退回', (await count('F')) === 0);

// ───────── G · /healthz petCheck 计数 ─────────
const s = petCheckStats();
check('G1 转后台 3 次 / 后台拦下 1 / 后台放行兜底 1', s.deferred === 3 && s.blockedLate === 1 && s.failOpenAsync === 1, JSON.stringify(s));
check('G2 同步那 8 秒里没有算成「放行」', s.failOpen === 0, `failOpen=${s.failOpen}`);
check('G3 有耗时分布，慢的那两次（约 9 秒）也记进去了', s.ms && s.ms.n >= 3 && s.ms.max >= 8500, JSON.stringify(s.ms));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
