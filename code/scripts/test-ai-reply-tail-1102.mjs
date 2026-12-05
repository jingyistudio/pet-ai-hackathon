/**
 *
 * 跑法：node scripts/test-ai-reply-tail-1102.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 线上现象：气泡结尾是 {"record":null,"memory":null,"goto":"breed","urgent":false,"topic":"breed","answered":true}
 * 真因：模型写成「正文 + 后面跟一个没有 reply 的元数据 JSON」→ JSON.parse 成功但 reply 空 → 截断兜底找不到 "reply"
 *       → 最后一道兜底把整段原文（连 JSON）当回答。照护卡 / 家人两个助手的最后一道也是「原文整段」，同样会露。
 *
 *   P 主人版 parseReply（api/pet/assistant.js）：正常格式 / 围栏 / 正文+尾部 JSON（截图两条原样）/ 正文+围栏 JSON /
 *     带嵌套 record / 正文+半截 JSON / 原来的截断兜底 / 只有元数据 / 只有半截元数据 / 纯文字 / JSON 前后都有字 / reply 是空串 / 正文里本来就有花括号
 *   B 照护卡版、F 家人版 parseReply：同几种，外加「截断的 {"reply":"半句」以前会整串露出来
 *   H 手机传回来的历史：assistant 那几条的尾巴洗掉，主人自己打的字一个不动
 *   E 端到端（pglite + 真 handler）：模型照截图那样回 → 用户拿到的 reply 里没有花括号、元数据照用；只有元数据 → 「再问我一次」且次数退回；
 *     带尾巴的旧历史传进来 → 发给模型的那份已经洗干净
 *   S 源码：三个助手的最后一道都不再是「原文整段」
 *
 * 🔴 不连线上库、不真调模型（出网只接住内容安全和豆包两处，同 test-assistant-chat）。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-assistant-chat）——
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
process.env.ASSISTANT_QLOG = '0';
delete process.env.ARK_MODEL_TEXT;
delete process.env.ARK_MODEL_TEXT_FALLBACK;
delete process.env.ADMIN_OPENIDS;

// —— 假出网：内容安全一律过；豆包按 ARK.plan 回「原样的一段字」——
const ARK = { calls: [], plan: [] };
const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const s = String(url);
  if (s.indexOf('api.weixin.qq.com') >= 0) return jsonRes({ errcode: 0, errmsg: 'ok', result: { suggest: 'pass', label: 100 } });
  if (s.indexOf('/chat/completions') >= 0) {
    ARK.calls.push(JSON.parse(opts.body || '{}'));
    const raw = ARK.plan.length ? ARK.plan.shift() : '{"reply":"我在呢～","record":null,"memory":null,"goto":null,"urgent":false,"topic":"other","answered":true}';
    return jsonRes({ choices: [{ message: { content: raw } }] });
  }
  return realFetch(url, opts);
};

const imp = async (p) => (await import(pathToFileURL(ROOT + p).href));
const A = await imp('/api/pet/assistant.js');
const B = await imp('/api/pet/boarding-assistant.js');
const F = await imp('/api/pet/family-assistant.js');
const L = await imp('/lib/ai-reply.js');

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const noBrace = (r) => !!r && typeof r.reply === 'string' && r.reply.indexOf('{') < 0 && r.reply.indexOf('}') < 0 && r.reply.indexOf('```') < 0;
const show = (r) => JSON.stringify(r).slice(0, 200);

// 截图两条原样（正文是照截图意思编的一句，尾巴一字不差）
const TAIL_BREED = '{"record":null,"memory":null,"goto":"breed","urgent":false,"topic":"breed","answered":true}';
const TAIL_ROUTINE = '{"record":null,"memory":null,"goto":null,"urgent":false,"topic":"routine","answered":true}';
const BODY = '骑士查理王小猎犬天生心脏比较娇气，定期做心脏听诊很重要哦。\n\n· 每年体检时让医生多听一听心脏\n· 呼吸变急、容易累要早点去看';

// ── P 主人版 parseReply ─────────────────────────────────────
let r;
r = A.parseReply('{"reply":"我还没绝育哦～","record":null,"memory":"我怕打雷","goto":"vaccine","urgent":false,"topic":"routine","answered":true}');
check('P1 正常格式照旧：reply / memory / goto / topic 都对', r && r.reply === '我还没绝育哦～' && r.memory === '我怕打雷' && r.goto === 'vaccine' && r.topic === 'routine' && r.answered === true, show(r));
r = A.parseReply('```json\n{"reply":"围栏里的回答","topic":"feeding"}\n```');
check('P2 围栏包着的正常格式照旧', r && r.reply === '围栏里的回答' && r.topic === 'feeding', show(r));
r = A.parseReply(BODY + '\n' + TAIL_BREED);
check('P3 截图一「正文 + 尾部 JSON」：只给正文，一个花括号都不露', noBrace(r) && r.reply.indexOf('骑士查理王') === 0 && /早点去看$/.test(r.reply), show(r));
check('P3 元数据照常从尾巴里取（topic=breed、goto=breed、answered=true）', r && r.topic === 'breed' && r.goto === 'breed' && r.answered === true && r.urgent === false && r.record === null && r.memory === null, show(r));
r = A.parseReply('嗯嗯，疫苗一般每年加强一针就好～' + TAIL_ROUTINE);
check('P4 截图二（尾巴紧贴正文、没换行）：只给正文，topic=routine', noBrace(r) && r.reply === '嗯嗯，疫苗一般每年加强一针就好～' && r.topic === 'routine', show(r));
r = A.parseReply('我最近有点软便，你帮我记一下吧。\n{"record":{"kind":"health","text":"软便两天"},"memory":"我肠胃比较弱","goto":null,"urgent":false,"topic":"feeding","answered":true}');
check('P5 尾巴里带嵌套的 record：正文干净，record / memory 照取', noBrace(r) && r.reply === '我最近有点软便，你帮我记一下吧。' && r.record && r.record.kind === 'health' && r.record.text === '软便两天' && r.memory === '我肠胃比较弱', show(r));
r = A.parseReply(BODY + '\n```json\n' + TAIL_BREED + '\n```');
check('P6 正文在围栏外、元数据在围栏里：正文不丢、不露围栏', noBrace(r) && r.reply.indexOf('骑士查理王') === 0 && r.topic === 'breed', show(r));
r = A.parseReply(BODY + '\n{"record":null,"memory":"我怕打');
check('P7 正文 + 被截断的半截元数据（没有右花括号）：只给正文', noBrace(r) && /早点去看$/.test(r.reply), show(r));
r = A.parseReply('{"reply":"新手养猫先备好猫砂盆、猫粮和饮水，再');
check('P8 原来的截断兜底照旧：{"reply":"半句 → 给出前半句', r && r.reply === '新手养猫先备好猫砂盆、猫粮和饮水，再' && r.answered === false, show(r));
r = A.parseReply(TAIL_BREED);
check('P9 只有元数据、一个字正文都没有 → null（handler 回「再问我一次」并退次数）', r === null, show(r));
r = A.parseReply('{"record":null,"memory":null,"goto":"br');
check('P10 只有半截元数据 → null', r === null, show(r));
r = A.parseReply('今天我吃得很香！');
check('P11 纯文字（模型完全没给 JSON）照旧当回答', r && r.reply === '今天我吃得很香！', show(r));
r = A.parseReply('前面一句。\n' + TAIL_ROUTINE + '\n后面还补了一句。');
check('P12 JSON 前后都有字：两段都留', noBrace(r) && r.reply.indexOf('前面一句。') === 0 && /后面还补了一句。$/.test(r.reply), show(r));
r = A.parseReply('其实答案在这儿～\n{"reply":"","record":null,"topic":"behavior","answered":true}');
check('P13 JSON 里 reply 是空串：用 JSON 前面的字', noBrace(r) && r.reply === '其实答案在这儿～' && r.topic === 'behavior', show(r));
r = A.parseReply('猫咪踩奶是放松的表现{开心}～\n' + TAIL_BREED);
check('P14 正文里本来就带一对花括号：尾巴照样去掉，正文那对留着', r && r.reply === '猫咪踩奶是放松的表现{开心}～' && r.topic === 'breed', show(r));
r = A.parseReply('有字{"reply":"真正的回答","topic":"breed"}');
check('P15 前面夹了字、reply 有字：用 reply', r && r.reply === '真正的回答' && r.topic === 'breed', show(r));

// ── B 照护卡版 / F 家人版 parseReply ───────────────────────────
r = B.parseReply('TA 晚上八点吃饭，一次小半碗。\n{"urgent":false,"answered":true}');
check('B1 照护卡：正文 + 尾部 JSON → 只给正文', noBrace(r) && r.reply === 'TA 晚上八点吃饭，一次小半碗。' && r.urgent === false, show(r));
r = B.parseReply('呼吸很急的话马上联系主人。\n{"urgent":true}');
check('B1 照护卡：urgent 从尾巴里取', r && r.urgent === true && noBrace(r), show(r));
r = B.parseReply('{"reply":"TA 不能吃葡萄和巧克力，还有');
check('B2 照护卡：截断的 {"reply":"半句 → 给前半句（以前整串露出来）', r && r.reply === 'TA 不能吃葡萄和巧克力，还有', show(r));
r = B.parseReply('{"urgent":false}');
check('B3 照护卡：只有元数据 → null（handler 退次数、回「开小差了」）', r === null, show(r));
r = B.parseReply('{"reply":"正常回答","urgent":false}');
check('B4 照护卡：正常格式照旧', r && r.reply === '正常回答' && r.urgent === false, show(r));
r = F.parseReply('今天它散步很开心。\n{"record":{"text":"散步 30 分钟"},"urgent":false}');
check('F1 家人版：正文 + 尾部 JSON → 只给正文，record 照取（diary）', noBrace(r) && r.reply === '今天它散步很开心。' && r.record && r.record.kind === 'diary' && r.record.text === '散步 30 分钟', show(r));
r = F.parseReply('{"reply":"它今天胃口不错，就是');
check('F2 家人版：截断的 {"reply":"半句 → 给前半句', r && r.reply === '它今天胃口不错，就是', show(r));
r = F.parseReply('{"record":null,"urgent":false}');
check('F3 家人版：只有元数据 → null', r === null, show(r));
r = F.parseReply('{"reply":"正常","urgent":true,"record":null}');
check('F4 家人版：正常格式照旧', r && r.reply === '正常' && r.urgent === true && r.record === null, show(r));

// ── H 手机传回来的历史 ───────────────────────────────────────
const hist = [
  { role: 'user', content: '它心脏要注意什么？我想用 {大括号} 写个备注' },
  { role: 'assistant', content: BODY + '\n' + TAIL_BREED },
  { role: 'assistant', content: TAIL_ROUTINE },
  { role: 'user', content: '那疫苗呢' },
];
for (const [name, mod] of [['主人版', A], ['照护卡', B], ['家人版', F]]) {
  const h = mod.cleanMessages(hist);
  const asst = h.filter((x) => x.role === 'assistant');
  check(`H ${name}：旧回答的尾巴洗掉、只剩元数据的那条整条丢掉`, asst.length === 1 && asst[0].content.indexOf('{') < 0 && /早点去看$/.test(asst[0].content), JSON.stringify(h).slice(0, 160));
  check(`H ${name}：主人自己打的字（含花括号）一个不动`, h[0].role === 'user' && h[0].content === hist[0].content && h[h.length - 1].content === '那疫苗呢');
}

// ── L 共用小工具 ─────────────────────────────────────────────
check('L stripMetaTail：正文 + 尾部 JSON → 正文', L.stripMetaTail('好的～' + TAIL_BREED) === '好的～');
check('L stripMetaTail：没有 JSON 的原样留', L.stripMetaTail('就这样吧') === '就这样吧');
check('L splitTrailingJson：嵌套 record 认得出外层整个对象', (() => { const t = L.splitTrailingJson('字{"record":{"kind":"diary","text":"x"},"topic":"a"}'); return t && t.before === '字' && t.json.topic === 'a' && t.json.record.kind === 'diary'; })());

// ── E 端到端：真 handler ────────────────────────────────────
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const OWNER = U(1);
const OPENID = 'oTailOwnerAbCdEfGhIjKlMnOpQr1';
await db.query('INSERT INTO users (id) VALUES ($1)', [OWNER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [OWNER, OPENID]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, breed, status, profile) VALUES ('tp1', $1, '72号', 'dog', '骑士查理王小猎犬', 'ready', '{}'::jsonb)`, [OWNER]);
function call(handler, reqBody) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method: 'POST', query: {}, headers: { host: 'localhost', 'x-wx-openid': OPENID }, url: '/', body: JSON.stringify(reqBody) };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
const used = async () => {
  try { return (await db.query(`SELECT count FROM assistant_usage WHERE pet_id = 'tp1' AND day = CURRENT_DATE`)).rows.map((x) => x.count)[0] || 0; }
  catch (e) { return 0; }
};
const ask = (messages) => call(A.default, { petId: 'tp1', messages });

ARK.plan = [BODY + '\n' + TAIL_BREED];
r = await ask([{ role: 'user', content: '骑士查理王要注意什么' }]);
check('E1 模型照截图那样回：用户拿到的回答里没有花括号', r.status === 200 && r.body && r.body.ok === true && noBrace(r.body), JSON.stringify(r.body).slice(0, 200));
check('E1 正文完整（开头结尾都在）', r.body && r.body.reply && r.body.reply.indexOf('骑士查理王') === 0 && /早点去看$/.test(r.body.reply));

ARK.plan = [BODY + '\n{"record":{"kind":"health","text":"心脏听诊正常"},"memory":null,"goto":null,"urgent":false,"topic":"breed","answered":true}'];
r = await ask([{ role: 'user', content: '今天去听了心脏，没问题' }]);
check('E2 尾巴里的 record（顺手记）照样回给前端', r.body && r.body.ok === true && r.body.record && r.body.record.text === '心脏听诊正常' && noBrace(r.body), JSON.stringify(r.body).slice(0, 200));

const before3 = await used();
ARK.plan = [TAIL_ROUTINE];
r = await ask([{ role: 'user', content: '疫苗多久打一次' }]);
check('E3 模型只回了元数据：回「再问我一次」，不把花括号给用户', r.body && r.body.ok === false && r.body.reason === 'ai_unavailable' && String(r.body.error || '').indexOf('{') < 0, JSON.stringify(r.body).slice(0, 200));
check('E3 这一次的次数退回了', (await used()) === before3, `before=${before3} after=${await used()}`);

ARK.calls.length = 0;
ARK.plan = ['{"reply":"疫苗一般一年加强一次～","topic":"routine"}'];
r = await ask([
  { role: 'user', content: '心脏要注意什么' },
  { role: 'assistant', content: BODY + '\n' + TAIL_BREED },
  { role: 'user', content: '那疫苗呢' },
]);
const sent = (ARK.calls[0] && ARK.calls[0].messages) || [];
const sentAsst = sent.filter((x) => x.role === 'assistant');
check('E4 带尾巴的旧历史传进来：发给模型的那份已经洗干净', sentAsst.length === 1 && sentAsst[0].content.indexOf('{') < 0 && /早点去看$/.test(sentAsst[0].content), JSON.stringify(sentAsst).slice(0, 160));
check('E4 这一轮照常答', r.body && r.body.ok === true && r.body.reply === '疫苗一般一年加强一次～');

// ── S 源码：三个助手最后一道都不再「原文整段当回答」 ─────────────────
const strip = (f) => readFileSync(ROOT + f, 'utf8').replace(/\/\/.*$/gm, '');
check('S 主人版：不再有 reply: stripMarkdown(txt) 那句', !/reply:\s*stripMarkdown\(txt\)/.test(strip('/api/pet/assistant.js')));
check('S 照护卡：不再有 reply: raw.slice 那句', !/reply:\s*raw\.slice/.test(strip('/api/pet/boarding-assistant.js')));
check('S 家人版：不再有 reply: raw.slice 那句', !/reply:\s*raw\.slice/.test(strip('/api/pet/family-assistant.js')));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
