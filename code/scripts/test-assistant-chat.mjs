/**
 * AI 小助手「AI 开小差了」那一批（2026-09-22）—— 端到端
 *
 * 跑法：node scripts/test-assistant-chat.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * pglite 跑真实 ensureSchema + 真实 api/pet/assistant.js + 真实 lib/ark-text.js。
 * 出网只接住两处：api.weixin.qq.com（内容安全）、豆包（/chat/completions）。🔴 不连线上库、不真调模型。
 *
 *   ① 模型顺序：环境变量还指着下线中的 doubao-1.5-pro → 跳过它，第一发就是在售的主模型；Seed 系列一律关掉深度思考
 *   ② 主模型 429（下线中的模型就是这样）→ 立刻换备用模型答上来；/healthz 的 ai 块记下 rate 一次、fallback 一次
 *   ③ 两个模型都不行 → 回「我刚刚走神了」+ 当天次数退回（以前这里只在「模型回了空」时退，超时抛错时退不到）
 *   ④ 模型一直不回 → 到时间预算就掐掉、退回次数、整轮 13.5 秒内一定回话（手机 callContainer 最多等 15 秒）
 *   ⑤ 内容安全 fail-closed（2026-10-01 与照护卡对齐）：a 输入卡住→「有点忙」不进模型不占额度；b 输入违规→温柔岔开不进模型；c 回答审核卡住→不放行原文、退回次数、没审过的不进库；d 全过审→照给。每次最多 2.5 秒、整轮不被拖过 15 秒
 *   ⑥ 越聊越懂：模型给了 memory → 过审后落库（source=chat）、回给前端 {id,text}；列表看得到、「不用记」删得掉
 *   ⑦ 同一件事第二次说：不重复记（服务端判重）；内容安全判 memory 违规 → 不记
 *   ⑧ 不是主人 → 403；没登录 → 401；消息不以提问结尾 → 400（这些都不扣次数）
 *   ⑨ 另外五处（照护卡小助手 / 和 TA 聊聊 / 近况 / 小传 / 提醒招呼）不再各写死旧模型：源码里不许再出现 doubao-1.5-pro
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

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-care-note）——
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
process.env.ARK_API_KEY = 'test-ark-key';
process.env.ARK_MODEL_TEXT = 'doubao-1.5-pro-32k-250115'; // 云托管要是还设着旧模型：必须被跳过
process.env.ASSISTANT_QLOG = '0';
delete process.env.ARK_MODEL_TEXT_FALLBACK;
delete process.env.ADMIN_OPENIDS;

// —— 假出网 ——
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
    const b = JSON.parse(opts.body || '{}');
    SEC.calls.push(b);
    if (SEC.mode === 'hang') return new Promise(() => {}); // 微信那头一直不回（checkText 自己没超时）
    if (SEC.hangWhen && String(b.content || '').indexOf(SEC.hangWhen) >= 0) return new Promise(() => {}); // 只让含某标记那段卡住（测输入过、输出挂）
    const risky = SEC.mode === 'risky' || (SEC.riskyWhen && String(b.content || '').indexOf(SEC.riskyWhen) >= 0);
    return jsonRes({ errcode: 0, errmsg: 'ok', result: { suggest: risky ? 'risky' : 'pass', label: risky ? 20001 : 100 } });
  }
  if (s.indexOf('/chat/completions') >= 0) {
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
const { aiTextStats, _resetAiStats } = await imp('/lib/ai-stats.js');
const { textModelChain, DEFAULT_PRIMARY, DEFAULT_FALLBACK } = await imp('/lib/ark-text.js');

function call(handler, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query: {}, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body: body == null ? undefined : JSON.stringify(body) };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const brief = (r) => `status=${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;

// —— 造数据 ——
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const OWNER = U(1), OTHER = U(2);
const O = { owner: 'oAsstOwnerAbCdEfGhIjKlMnOpQr1', other: 'oAsstOtherAbCdEfGhIjKlMnOpQr2' };
await db.query('INSERT INTO users (id) VALUES ($1), ($2)', [OWNER, OTHER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2), ($3, 'wx-openid', $4)`, [OWNER, O.owner, OTHER, O.other]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, breed, status, profile) VALUES ('ap1', $1, '72号', 'dog', '骑士查理王小猎犬', 'ready', $2::jsonb)`,
  [OWNER, JSON.stringify({ sterilized: '未绝育', health: { allergies: '无' } })]);
const asOwner = { 'x-wx-openid': O.owner };
const ask = (q, headers = asOwner, petId = 'ap1') => call(api, { headers, body: { petId, messages: [{ role: 'user', content: q }] } });
const used = async () => {
  try { return (await db.query(`SELECT count FROM assistant_usage WHERE pet_id = 'ap1' AND day = CURRENT_DATE`)).rows.map((r) => r.count)[0] || 0; }
  catch (e) { return 0; }
};

// ① 模型顺序
const chain = textModelChain(process.env);
check('① 环境变量指着下线中的 doubao-1.5-pro → 跳过；顺序＝主模型、备用模型', JSON.stringify(chain) === JSON.stringify([DEFAULT_PRIMARY, DEFAULT_FALLBACK]), JSON.stringify(chain));
check('① 设了在售的新模型就排第一个', textModelChain({ ARK_MODEL_TEXT: 'doubao-seed-2-1-pro-260915' })[0] === 'doubao-seed-2-1-pro-260915');
ARK.plan = [{ ok: { reply: '我还没绝育哦～' } }];
let r = await ask('我做过绝育了吗？');
check('① 正常问答 → ok', r.status === 200 && r.body.ok === true && r.body.reply === '我还没绝育哦～', brief(r));
const first = ARK.calls[0] || {};
check('① 第一发就是主模型，且关掉了深度思考', first.model === DEFAULT_PRIMARY && first.thinking && first.thinking.type === 'disabled', JSON.stringify({ model: first.model, thinking: first.thinking }));
check('① 事实块里有档案（未绝育、过敏：无）', /未绝育/.test(first.messages[0].content) && /过敏\/忌口：无/.test(first.messages[0].content));
check('① 用掉当天 1 次', (await used()) === 1, `used=${await used()}`);

// ② 主模型 429 → 备用模型接住
_resetAiStats();
ARK.calls = [];
ARK.plan = [{ status: 429 }, { ok: { reply: '备用模型答上来啦' } }];
r = await ask('我一天该吃多少？');
check('② 主模型 429 → 备用模型答上来', r.status === 200 && r.body.ok === true && r.body.reply === '备用模型答上来啦', brief(r));
check('② 两发：先主模型、再备用模型', ARK.calls.length === 2 && ARK.calls[0].model === DEFAULT_PRIMARY && ARK.calls[1].model === DEFAULT_FALLBACK, ARK.calls.map((c) => c.model).join(' → '));
let st = aiTextStats();
check('② /healthz ai：rate 1 次、fallback 1 次、assistant 调用 1 成功 1', st.failKinds.rate === 1 && st.fallback === 1 && st.byTag.assistant.calls === 1 && st.byTag.assistant.ok === 1, JSON.stringify({ fk: st.failKinds, fb: st.fallback, tag: st.byTag }));
check('② /healthz ai 里没有任何聊天内容', JSON.stringify(st).indexOf('备用模型答上来啦') < 0 && JSON.stringify(st).indexOf('一天该吃多少') < 0);

// ③ 两个都不行 → 退回次数
const before3 = await used();
ARK.plan = [{ status: 429 }, { empty: true }];
r = await ask('我能吃苹果吗？');
check('③ 两个模型都不行 → ok:false、宠物口吻、不提「AI」', r.status === 200 && r.body.ok === false && r.body.reason === 'ai_unavailable' && !/AI/.test(r.body.error), brief(r));
check('③ 当天次数退回（没白扣）', (await used()) === before3, `before=${before3} after=${await used()}`);

// ④ 模型一直不回 → 到点掐掉、退次数、13.5 秒内回话
const before4 = await used();
ARK.plan = [{ hang: true }, { hang: true }];
let t = Date.now();
r = await ask('我最近怎么老挠耳朵？');
let ms = Date.now() - t;
check('④ 模型一直不回 → 到预算就放弃，13.5 秒内回话', r.status === 200 && r.body.ok === false && ms < 13500, `ms=${ms} ${brief(r)}`);
check('④ 次数退回', (await used()) === before4, `before=${before4} after=${await used()}`);
st = aiTextStats();
check('④ 计数里记了 timeout', st.failKinds.timeout >= 1, JSON.stringify(st.failKinds));

// ⑤ 内容安全 fail-closed（2026-10-01 与照护卡 boarding-assistant.js 对齐、申报口径统一）
// ⑤a 输入审核卡住 → 直接「有点忙」：不进模型、不占额度、整轮快
SEC.mode = 'hang';
ARK.calls = [];
ARK.plan = [{ ok: { reply: '不该被说出来的原文', memory: '也不该记的' } }];
const before5 = await used();
t = Date.now();
r = await ask('它很怕打针');
ms = Date.now() - t;
check('⑤a 输入审核卡住 → ok:false busy、整轮 < 5 秒', r.status === 200 && r.body.ok === false && r.body.reason === 'busy' && ms < 5000, `ms=${ms} ${brief(r)}`);
check('⑤a 审核不可用＝没进模型（没调 ARK、没放行原文）', ARK.calls.length === 0, `arkCalls=${ARK.calls.length}`);
check('⑤a 不占额度', (await used()) === before5, `before=${before5} after=${await used()}`);

// ⑤b 输入判违规 → 温柔岔开：不进模型、不占额度
SEC.mode = 'pass'; SEC.riskyWhen = '违禁内容';
ARK.calls = []; const before5b = await used();
r = await ask('我想聊违禁内容');
check('⑤b 输入违规 → ok:true 只回岔开话术、不进模型', r.status === 200 && r.body.ok === true && /不太方便/.test(r.body.reply || '') && ARK.calls.length === 0, brief(r));
check('⑤b 输入违规不占额度', (await used()) === before5b, `before=${before5b} after=${await used()}`);
SEC.riskyWhen = null;

// ⑤c 输入过、回答审核卡住 → 回答不放行、回「有点忙」、退回次数、没审过的不进库
SEC.mode = 'pass'; SEC.hangWhen = '打针后发抖';
ARK.calls = []; ARK.plan = [{ ok: { reply: '打针后发抖挺常见的', memory: '我怕打针' } }];
const before5c = await used();
t = Date.now();
r = await ask('它打针以后会发抖，正常吗');
ms = Date.now() - t;
check('⑤c 回答审核卡住 → ok:false busy、不放行原文、整轮 < 8 秒', r.status === 200 && r.body.ok === false && r.body.reason === 'busy' && JSON.stringify(r.body).indexOf('发抖') < 0 && ms < 8000, `ms=${ms} ${brief(r)}`);
check('⑤c 退回次数（是审核挂了、不是她问了不该问的）', (await used()) === before5c, `before=${before5c} after=${await used()}`);
check('⑤c 没审过的记忆没进库', (await db.query(`SELECT count(*)::int AS n FROM pet_memories WHERE pet_id = 'ap1' AND deleted_at IS NULL`)).rows[0].n === 0);
SEC.hangWhen = null;

// ⑤d 全过审：回答、顺手记、记忆都照给（也给 ⑥ 造一条 chat 记忆）
SEC.mode = 'pass';
ARK.plan = [{ ok: { reply: '好呀，我记住啦', memory: '我怕打针', record: { kind: 'health', text: '打针后发抖' } } }];
r = await ask('它很怕打针');
check('⑤d 全过审：回答、顺手记、记忆都照给', r.body.ok === true && r.body.reply === '好呀，我记住啦' && r.body.record && r.body.memory && r.body.memory.text === '我怕打针', brief(r));
const memId = r.body.memory && r.body.memory.id;

// ⑥ 记忆落库 + 列表 + 删除
let rows = (await db.query(`SELECT text, source FROM pet_memories WHERE pet_id = 'ap1' AND deleted_at IS NULL`)).rows;
check('⑥ 记忆落库：source=chat、只存那一句（不存聊天原文）', rows.length === 1 && rows[0].source === 'chat' && rows[0].text === '我怕打针', JSON.stringify(rows));
r = await call(api, { headers: asOwner, body: { petId: 'ap1', action: 'memories' } });
check('⑥ 「TA 记得的事」列表看得到', r.body && r.body.ok && r.body.memories.length === 1 && r.body.memories[0].text === '我怕打针', brief(r));
ARK.calls = [];
ARK.plan = [{ ok: { reply: '嗯嗯' } }];
await ask('今天天气真好');
check('⑥ 下一轮提示词里带上「我一直记得的事」', /我一直记得的事[\s\S]*我怕打针/.test((ARK.calls[0] || { messages: [{ content: '' }] }).messages[0].content));

// ⑦ 判重 / 违规
ARK.plan = [{ ok: { reply: '嗯，我知道的', memory: '我怕打针' } }];
r = await ask('它真的超级怕打针');
check('⑦ 同一件事第二次说：不重复记', r.body.ok === true && r.body.memory === null && (await db.query(`SELECT count(*)::int AS n FROM pet_memories WHERE pet_id = 'ap1' AND deleted_at IS NULL`)).rows[0].n === 1, brief(r));
SEC.riskyWhen = '坏东西';
ARK.plan = [{ ok: { reply: '好的', memory: '我喜欢坏东西' } }];
r = await ask('它喜欢一个东西');
check('⑦ 内容安全判 memory 违规 → 回答照给、这件事不记', r.body.ok === true && r.body.memory === null && (await db.query(`SELECT count(*)::int AS n FROM pet_memories WHERE pet_id = 'ap1' AND deleted_at IS NULL`)).rows[0].n === 1, brief(r));
SEC.riskyWhen = null;
r = await call(api, { headers: asOwner, body: { petId: 'ap1', forget: memId } });
check('⑥ 「不用记」删得掉', r.body && r.body.ok === true && (await db.query(`SELECT count(*)::int AS n FROM pet_memories WHERE pet_id = 'ap1' AND deleted_at IS NULL`)).rows[0].n === 0, brief(r));

// ⑧ 权限 / 参数（都不扣次数）
const before8 = await used();
r = await ask('你好', { 'x-wx-openid': O.other });
check('⑧ 不是主人 → 403', r.status === 403, brief(r));
r = await ask('你好', {});
check('⑧ 没登录 → 401', r.status === 401, brief(r));
r = await call(api, { headers: asOwner, body: { petId: 'ap1', messages: [{ role: 'assistant', content: '你好' }] } });
check('⑧ 不以提问结尾 → 400', r.status === 400, brief(r));
check('⑧ 这些都没扣次数', (await used()) === before8, `before=${before8} after=${await used()}`);

// ⑨ 另外五处不再各写死旧模型
const files = ['/api/pet/boarding-assistant.js', '/api/pet/voice-chat.js', '/api/logs-summary.js', '/api/pet/bio.js', '/lib/reminder-copy.js', '/api/pet/assistant.js'];
const stale = files.filter((f) => /doubao-1\.5-pro|doubao-1-5-pro/.test(readFileSync(ROOT + f, 'utf8').replace(/\/\/.*$/gm, '')));
check('⑨ 六处都走 lib/ark-text（代码里不再出现旧模型 id）', stale.length === 0, stale.join(', '));
const usesHelper = files.filter((f) => readFileSync(ROOT + f, 'utf8').indexOf('arkChat(') < 0);
check('⑨ 六处都调 arkChat', usesHelper.length === 0, usesHelper.join(', '));
const direct = files.filter((f) => /\/chat\/completions/.test(readFileSync(ROOT + f, 'utf8').replace(/\/\/.*$/gm, '')));
check('⑨ 六处都不再自己拼 /chat/completions', direct.length === 0, direct.join(', '));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
