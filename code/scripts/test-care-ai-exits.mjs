/**
 *
 * 跑法：node scripts/test-care-ai-exits.mjs   （吃真的 api/pet/boarding-assistant.js；卡 / 宠物 / 模型 / 审核 / 限流 / 库都换成替身）
 *
 *   ① 正常问答：回答、次数扣一次、careAi.ok +1
 *   ② 审核没接上（超时 / 没配）：说「有点忙，稍后再问」，不说「这句话不能处理」，不扣次数；回答那一步没接上要退回次数
 *   ③ 判违规、卡过期、限流、次数用完、模型挂了、请求不对：各进各的出口
 *   ④ 不变式：asked＝各出口之和；两次审核都带 2.5 秒预算
 *   ⑤ 前端（pages/care-ask/care-ask.js）：「网络不太顺」只留给请求本身没回来；429、5xx 各有说法
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);

const dbStub = `
globalThis.__USED__ = globalThis.__USED__ || { n: 0 };
export async function sql(strings) {
  const t = strings.join('?');
  if (/INSERT INTO boarding_assistant_usage/.test(t)) { if (globalThis.__FULL__) return { rows: [] }; globalThis.__USED__.n += 1; return { rows: [{ count: 1 }] }; }
  if (/UPDATE boarding_assistant_usage/.test(t)) { globalThis.__USED__.n -= 1; return { rows: [] }; }
  return { rows: [] };
}
sql.query = async () => ({ rows: [] });
export async function ensureSchema() {}
export default { sql, ensureSchema };`;
const stubs = {
  '/lib/init.js': 'export async function ensureReady() {}\nexport default { ensureReady };\n',
  '/lib/boarding.js': `
export async function resolveBoardingToken(t) { return t === 'good' ? { petId: 'p1', ownerId: 'o1', tokenKey: 'h1_k', createdAt: new Date() } : null; }
export default { resolveBoardingToken };`,
  '/lib/pets.js': `
export async function getPetById(id) { return id === 'p1' ? { id: 'p1', ownerId: 'o1', name: '豆丁丁', species: 'dog', profile: {} } : null; }
export default { getPetById };`,
  '/lib/care-notes.js': `
export async function listForCard() { return []; }
export function noteLine() { return ''; }
export default { listForCard, noteLine };`,
  '/lib/ark-text.js': `
export function hasTextModel() { return true; }
export async function arkChat() { return globalThis.__ARK_DOWN__ ? null : { text: '{"reply":"它怕吹风机，慢慢摸摸背就好","urgent":false}' }; }
export default { hasTextModel, arkChat };`,
  '/lib/safety-rate-limit.js': `
export async function assertRateLimit() { if (globalThis.__RATE__) { const e = new Error('请求太频繁'); e.status = 429; throw e; } }
export default { assertRateLimit };`,
  '/lib/auth.js': `
export function getWxOpenid() { return 'o-friend'; }
export default { getWxOpenid };`,
  '/lib/wechat.js': 'export async function code2Session() { return {}; }\nexport default { code2Session };\n',
  '/lib/wechat-sec.js': `
globalThis.__SECQ__ = globalThis.__SECQ__ || [];
globalThis.__SEC_BUDGETS__ = globalThis.__SEC_BUDGETS__ || [];
export async function checkText(content, opts) {
  globalThis.__SEC_BUDGETS__.push(opts && opts.budgetMs);
  return globalThis.__SECQ__.shift() || { pass: true, label: 100 };
}
export default { checkText };`,
};
const extra = {};
for (const [k, v] of Object.entries(stubs)) extra[pathToFileURL(ROOT + k).href] = v;
module.register('./_pglite-loader.mjs', import.meta.url, { data: { shim: dbStub, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href, extra } });

const handler = (await import(pathToFileURL(ROOT + '/api/pet/boarding-assistant.js').href)).default;
const { careAiStats, CARE_AI_EXITS } = await import(pathToFileURL(ROOT + '/lib/care-ai-stats.js').href);

function ask(body) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { let p = null; try { p = d ? JSON.parse(d) : null; } catch (e) { p = d; } resolve({ status: this.statusCode, body: p }); return this; },
    };
    const raw = JSON.stringify(body);
    const listeners = {};
    const req = { method: 'POST', query: {}, headers: { host: 'localhost' }, url: '/', socket: {} };
    req.on = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); if (ev === 'end') setTimeout(() => { (listeners.data || []).forEach((f) => f(raw)); fn(); }, 0); return req; };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String(e && e.stack || e) }));
  });
}
const Q = (content = '怕什么怎么哄') => ({ token: 'good', messages: [{ role: 'user', content }] });
const used = () => globalThis.__USED__.n;
const st = () => careAiStats();

section('① 正常问答');
let r = await ask(Q());
check('有回答', r.status === 200 && r.body.ok === true && r.body.reply, JSON.stringify(r.body));
check('  扣了一次', used() === 1);
check('  careAi.ok +1', st().ok === 1 && st().lastExit === 'ok');
check('  两次审核都带 2.5 秒预算', globalThis.__SEC_BUDGETS__.length === 2 && globalThis.__SEC_BUDGETS__.every((b) => b === 2500), JSON.stringify(globalThis.__SEC_BUDGETS__));

section('② 审核没接上');
globalThis.__SECQ__.push({ pass: false, failClosed: true, reason: 'sec_timeout' });
r = await ask(Q());
check('问题那一步审核超时：说「有点忙」、不说「这句话不能处理」', r.body.ok === false && r.body.reason === 'busy' && /有点忙/.test(r.body.error), JSON.stringify(r.body));
check('  没扣次数', used() === 1);
check('  进 secInUnavailable', st().secInUnavailable === 1);
globalThis.__SECQ__.push({ pass: true, skipped: true, reason: 'sec_unconfigured' });
r = await ask(Q());
check('审核没配（skipped）：一样说「有点忙」、照旧不答', r.body.reason === 'busy' && st().secInUnavailable === 2);
globalThis.__SECQ__.push({ pass: true }, { pass: false, failClosed: true, reason: 'sec_timeout' });
r = await ask(Q());
check('回答那一步审核超时：不给回答、说「有点忙」', r.body.ok === false && r.body.reason === 'busy');
check('  这次的次数退回了', used() === 1, `used=${used()}`);
check('  进 secOutUnavailable', st().secOutUnavailable === 1);

section('③ 其余出口');
globalThis.__SECQ__.push({ pass: false, reason: 'risky' });
r = await ask(Q('不好的话'));
check('问题判违规：原来那句「这句话暂时不能帮忙处理」', r.body.reason === 'security' && /不能帮忙处理/.test(r.body.error) && st().secInBlocked === 1);
globalThis.__SECQ__.push({ pass: true }, { pass: false, reason: 'risky' });
r = await ask(Q());
check('回答判违规：不给、退次数', r.body.reason === 'security' && st().secOutBlocked === 1 && used() === 1);
r = await ask({ token: 'bad', messages: [{ role: 'user', content: 'hi' }] });
check('卡过期', r.body.reason === 'expired' && st().expired === 1);
r = await ask({ token: '', messages: [] });
check('没带卡：400', r.status === 400 && st().badRequest === 1);
r = await ask({ token: 'good', messages: [{ role: 'assistant', content: '你好' }] });
check('最后一句不是提问：400', r.status === 400 && st().badRequest === 2);
globalThis.__RATE__ = true;
r = await ask(Q());
check('问得太快：429、进 rateLimited', r.status === 429 && st().rateLimited === 1);
globalThis.__RATE__ = false;
globalThis.__FULL__ = true;
r = await ask(Q());
check('今天问满了', r.body.reason === 'limit' && st().limit === 1);
globalThis.__FULL__ = false;
globalThis.__ARK_DOWN__ = true;
r = await ask(Q());
check('模型挂了：退次数、进 modelFail', r.body.reason === 'ai_unavailable' && st().modelFail === 1 && used() === 1);
globalThis.__ARK_DOWN__ = false;

section('④ 不变式');
const s = st();
const sum = CARE_AI_EXITS.reduce((a, k) => a + s[k], 0);
check('asked＝各出口之和', s.asked === sum && s.asked === 12, `asked=${s.asked} sum=${sum}`);

section('⑤ 前端说法');
const fe = readFileSync(ROOT + '/miniprogram/pages/care-ask/care-ask.js', 'utf8');
check('429 有自己的说法', fe.includes("st === 429 ? '问得有点快，歇一会儿再问我～'"));
check('5xx 有自己的说法', fe.includes("st >= 500 ? '小助手这会儿没接上，稍后再问我一次～'"));
check('「网络不太顺」只留给请求本身没回来', fe.includes(": '网络不太顺，稍后再试一次～'"));

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
