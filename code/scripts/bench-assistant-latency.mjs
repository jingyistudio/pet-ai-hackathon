/**
 * 问问 TA 一轮要多久（体检 9b · 2026-11-06）—— 本地计时，不连线上、不真调模型
 *
 * 跑法：node scripts/bench-assistant-latency.mjs
 *
 * 和 test-assistant-chat.mjs 同一套 pglite + 真实 api/pet/assistant.js，只在三处加上「像线上」的等待：
 *   每次查库 250ms（库在海外 Neon，一来回几百毫秒）、每次内容安全 400ms、模型 3500ms（healthz ai.ms 线上 p50 约 5.3s，这里取保守值）。
 *   这三个数是估的，所以测出来的「绝对秒数」不等于线上；看的是改动前后差了多少（省掉的是排队等的那几段）。
 * 同一个问题问 5 次，取中间值。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-care-note）——
const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
let m; const stmts = [];
while ((m = re.exec(body))) stmts.push((m[2] ?? m[3] ?? m[4]).trim());
for (const s of stmts) await db.exec(s);

const shim = `
const __db = globalThis.__PGLITE__;
const __lag = () => new Promise((r) => setTimeout(r, globalThis.__DB_LAG_MS || 0));
function tag(strings, ...values) {
  let text = ''; strings.forEach((s, i) => { text += s; if (i < values.length) text += '$' + (i + 1); });
  return __lag().then(() => __db.query(text, values)).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
}
tag.query = (text, params) => __lag().then(() => __db.query(text, params || [])).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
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
process.env.ARK_API_KEY = 'test-ark-key';
process.env.ARK_MODEL_TEXT = 'doubao-1.5-pro-32k-250115'; // 云托管要是还设着旧模型：必须被跳过
process.env.ASSISTANT_QLOG = '0';
delete process.env.ARK_MODEL_TEXT_FALLBACK;
delete process.env.ADMIN_OPENIDS;

// —— 假出网（带延迟）——
const LAG = { db: 250, sec: 400, model: 3500 };
const SEC = { mode: 'pass', calls: [], riskyWhen: null, hangWhen: null };
const ARK = { calls: [], plan: [] }; // plan：每一发怎么回，按顺序取；取空了就回 ARK.default
ARK.default = { reply: '我在呢～', memory: null };
const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const answer = (o) => jsonRes({ choices: [{ message: { content: JSON.stringify(Object.assign({ record: null, memory: null, goto: null, urgent: false, topic: 'other', answered: true }, o)) } }] });
// 会被 AbortController 掐掉的「一直不回」
const hang = (opts) => new Promise((_, reject) => {
  const sig = opts && opts.signal;
  if (sig) sig.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
});
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const s = String(url);
  if (s.indexOf('api.weixin.qq.com') >= 0) {
    await new Promise((r) => setTimeout(r, LAG.sec));
    const b = JSON.parse(opts.body || '{}');
    SEC.calls.push(b);
    if (SEC.mode === 'hang') return new Promise(() => {}); // 微信那头一直不回（checkText 自己没超时）
    if (SEC.hangWhen && String(b.content || '').indexOf(SEC.hangWhen) >= 0) return new Promise(() => {}); // 只让含某标记那段卡住（测输入过、输出挂）
    const risky = SEC.mode === 'risky' || (SEC.riskyWhen && String(b.content || '').indexOf(SEC.riskyWhen) >= 0);
    return jsonRes({ errcode: 0, errmsg: 'ok', result: { suggest: risky ? 'risky' : 'pass', label: risky ? 20001 : 100 } });
  }
  if (s.indexOf('/chat/completions') >= 0) {
    await new Promise((r) => setTimeout(r, LAG.model));
    const b = JSON.parse(opts.body || '{}');
    ARK.calls.push(b);
    const step = ARK.plan.length ? ARK.plan.shift() : { ok: ARK.default };
    if (step.status) return jsonRes({ error: { code: 'RateLimitExceeded.EndpointRPMExceeded', message: 'rpm' } }, step.status);
    if (step.hang) return hang(opts);
    if (step.empty) return jsonRes({ choices: [{ message: { content: '' } }] });
    return answer(step.ok);
  }
  return realFetch(url, opts);
};


const imp = async (p) => (await import(pathToFileURL(ROOT + p).href));
const api = (await imp('/api/pet/assistant.js')).default;
function call(handler, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query: {}, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body: body == null ? undefined : JSON.stringify(body) };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const OWNER = U(1);
const OPENID = 'oBenchOwnerAbCdEfGhIjKlMnOpQr1';
await db.query('INSERT INTO users (id) VALUES ($1)', [OWNER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [OWNER, OPENID]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, breed, status, profile) VALUES ('bp1', $1, '豆豆', 'dog', '迷你雪纳瑞', 'ready', '{}'::jsonb)`, [OWNER]);
ARK.default = { reply: '我们迷你雪纳瑞天生血脂容易偏高，要管住油腻的人类食物。', memory: null };
const Q = '迷你雪纳瑞要注意哪些健康问题？';
// 先热一遍（第一次 import / 建表缓存不算）
globalThis.__DB_LAG_MS = 0;
await call(api, { headers: { 'x-wx-openid': OPENID }, body: { petId: 'bp1', messages: [{ role: 'user', content: Q }] } });
globalThis.__DB_LAG_MS = LAG.db;
const ms = [];
for (let i = 0; i < 5; i++) {
  const t = Date.now();
  const r = await call(api, { headers: { 'x-wx-openid': OPENID }, body: { petId: 'bp1', messages: [{ role: 'user', content: Q }] } });
  ms.push(Date.now() - t);
  if (!(r.body && r.body.ok)) { console.log('❌ 没答上来', JSON.stringify(r.body)); process.exit(1); }
}
const sorted = ms.slice().sort((a, b) => a - b);
console.log('每次（ms）：' + ms.join(' / '));
console.log('中间值：' + sorted[2] + ' ms（查库 ' + LAG.db + 'ms/次 · 内容安全 ' + LAG.sec + 'ms/次 · 模型 ' + LAG.model + 'ms）');
process.exit(0);
