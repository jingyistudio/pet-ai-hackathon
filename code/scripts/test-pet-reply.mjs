/**
 *   R1 开关关着（默认）：一条都不生成、不调模型
 *   R2 主人发有字的日常 → 生成；主人、家人看得到 petReply；记了 tokens（输入/输出分开）和模型
 *   R3 只有照片 → 不回、不调模型                                      （条件①）
 *   R4 进去的字审核是 review（不是明确通过）→ 不回、不调模型            （条件②）
 *   R5 审核没配置（微信回 48001）→ 不回（fail-closed）                 （条件②）
 *   R6 出来的字审核 risky → 不回                                       （条件②）
 *   R7 模型回了一堆引号表情 → 收拾干净；回了「作为一只 AI」→ 不要       （揭穿魔法）
 *   R8 模型挂了 → 不回、发帖照常 200
 *   R9 家人发的 → 提示词里用主人给家人起的称呼
 *   R10 不碰额度：users 那一行一个字都没变                              （条件③）
 *   R11 公开的那条：路人看名片、广场都没有 petReply                     （条件④）
 * 🔴 不连线上库、不真调微信 / 方舟：fetch 换成假货。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch (e) { console.error('缺 @electric-sql/pglite（npm i 后再跑）'); process.exit(1); }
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
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: { [pathToFileURL(ROOT + '/lib/init.js').href]: 'export async function ensureReady() {}\nexport default { ensureReady };\n' },
} });
process.env.SOURCE_GATE = 'off';
process.env.SOCIAL_LAUNCHED = 'true';
delete process.env.SOCIAL_SLIM;
delete process.env.PET_REPLY_ENABLED;
process.env.ARK_API_KEY = 'test-key';
process.env.ARK_BASE_URL = 'http://ark.test/api/v3';

// ── 假微信审核 + 假方舟 ─────────────────────────────────────────────
const WX = { mode: 'pass', byText: {} };       // mode: pass | unconfigured；byText[文本]＝suggest
const ARK = { calls: [], reply: '今天的草地好香，下次还要去', status: 200 };
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('weixin.qq.com')) {
    if (WX.mode === 'unconfigured') return J({ errcode: 48001, errmsg: 'api unauthorized' });
    const content = (() => { try { return JSON.parse(opts.body).content; } catch (e) { return ''; } })();
    const suggest = WX.byText[content] || 'pass';
    return J({ errcode: 0, errmsg: 'ok', result: { suggest, label: suggest === 'pass' ? 100 : 20001 } });
  }
  if (u.startsWith('http://ark.test')) {
    ARK.calls.push(JSON.parse(opts.body));
    if (ARK.status !== 200) return J({ error: { code: 'InternalServiceError' } }, ARK.status);
    return J({ choices: [{ message: { content: ARK.reply } }], usage: { prompt_tokens: 312, completion_tokens: 18, total_tokens: 330 } });
  }
  throw new Error('测试里不该出网：' + u);
};

const postsApi = (await import(pathToFileURL(ROOT + '/api/posts/index.js').href)).default;
const S = await import(pathToFileURL(ROOT + '/lib/social.js').href);
const PR = await import(pathToFileURL(ROOT + '/lib/pet-reply.js').href);
await S.ensureSocial();

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, _h: {}, setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; } };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };

const P = {
  O: ['f0000000-0000-4000-8000-000000000001', 'oReplyOwnerAbCdEfGhI01'],
  M: ['f0000000-0000-4000-8000-000000000002', 'oReplyMemberAbCdEfGh02'],
  S: ['f0000000-0000-4000-8000-000000000003', 'oReplyStrangerAbCdEf03'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
await db.query(`INSERT INTO pets (id, owner_id, name, species, breed, persona_name, status) VALUES ('pr1', $1, '豆丁丁', 'dog', '雪纳瑞', '社交小太阳', 'ready')`, [P.O[0]]);
await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('pr1', $1, '妈妈', 1, 'link')`, [P.M[0]]);
const H = (w) => ({ 'x-wx-openid': P[w][1] });
const post = (w, b) => call(postsApi, { method: 'POST', headers: H(w), body: { petId: 'pr1', ...b } });
const list = (w) => call(postsApi, { headers: w ? H(w) : {}, query: { petId: 'pr1' } });
const row = async (id) => (await db.query('SELECT pet_reply, pet_reply_at, pet_reply_meta FROM pet_posts WHERE id = $1', [id])).rows[0];
// 回话是发帖之后后台慢慢生成的：等它落库（或确定不会落：开关关着 / 只有照片时 meta 永远是 NULL）
async function settle(id, ms = 1500) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const r = await row(id); if (r && r.pet_reply_meta) return r; await new Promise((s) => setTimeout(s, 30)); }
  return row(id);
}
const replyOf = (r, text) => { const all = [...((r.body && r.body.items) || []), ...((r.body && r.body.pinned) || [])]; const i = all.find((x) => x.text === text); return i ? i.petReply : undefined; };
const usersBefore = JSON.stringify((await db.query('SELECT * FROM users ORDER BY id')).rows);

// R1 开关关着
let r = await post('O', { text: '开关关着发的', visibility: 'family' });
let rr = await settle(r.body.post.id, 400);
check('R1 开关关着：发帖照常', r.status === 200);
check('R1 开关关着：不生成、不调模型', !rr.pet_reply && !rr.pet_reply_meta && ARK.calls.length === 0, JSON.stringify(rr));

process.env.PET_REPLY_ENABLED = '1';

// R2 主人发有字的
r = await post('O', { text: '带它去公园跑了好几圈', visibility: 'family' });
const idR2 = r.body.post.id;
rr = await settle(idR2);
check('R2 生成了一句', rr.pet_reply === '今天的草地好香，下次还要去', JSON.stringify(rr && rr.pet_reply));
check('R2 记了 tokens（输入 / 输出分开）和模型', rr.pet_reply_meta && rr.pet_reply_meta.tokens && rr.pet_reply_meta.tokens.in === 312 && rr.pet_reply_meta.tokens.out === 18 && !!rr.pet_reply_meta.model, JSON.stringify(rr.pet_reply_meta));
check('R2 记的生成记录里没有原文', !JSON.stringify(rr.pet_reply_meta).includes('公园'));
check('R2 主人看得到', replyOf(await list('O'), '带它去公园跑了好几圈') === '今天的草地好香，下次还要去');
check('R2 家人看得到', replyOf(await list('M'), '带它去公园跑了好几圈') === '今天的草地好香，下次还要去');
const sys = ARK.calls[ARK.calls.length - 1].messages[0].content;
check('R2 提示词：宠物名字 / 品种 / 性格都在、只回一句', /豆丁丁/.test(sys) && /雪纳瑞/.test(sys) && /社交小太阳/.test(sys) && /只输出那一句话/.test(sys));
check('R2 提示词：主人发的称「主人」', /主人记的：带它去公园/.test(ARK.calls[ARK.calls.length - 1].messages[1].content));

// R3 只有照片
let n0 = ARK.calls.length;
r = await post('O', { text: '', images: [], visibility: 'family' });
if (r.status === 200) {
  rr = await settle(r.body.post.id, 400);
  check('R3 只有照片（没字）：不回、不调模型', !rr.pet_reply && !rr.pet_reply_meta && ARK.calls.length === n0);
} else {
  check('R3 只有照片（没字）：接口本来就不收空帖 → 自然不回', ARK.calls.length === n0, String(r.status));
}

// R4 进去的字审核 review
n0 = ARK.calls.length;
WX.byText['这句话审核说要人工看看'] = 'review';
r = await post('O', { text: '这句话审核说要人工看看', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R4 进去的字不是明确通过：不回、不调模型', r.status === 200 && !rr.pet_reply && rr.pet_reply_meta && rr.pet_reply_meta.skipped === 'in_check' && ARK.calls.length === n0, JSON.stringify(rr.pet_reply_meta));

// R5 审核没配置（微信 48001）→ 发帖照旧放行（老规矩），回话不生成
n0 = ARK.calls.length;
WX.mode = 'unconfigured';
r = await post('O', { text: '审核服务没配置的时候', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R5 审核没配置：发帖照常', r.status === 200);
check('R5 审核没配置：回话不生成（fail-closed）', !rr.pet_reply && rr.pet_reply_meta && rr.pet_reply_meta.skipped === 'in_check' && ARK.calls.length === n0, JSON.stringify(rr.pet_reply_meta));
WX.mode = 'pass';

// R6 出来的字 risky
ARK.reply = '这句回话被判违规';
WX.byText['这句回话被判违规'] = 'risky';
r = await post('O', { text: '今天乖乖洗了澡', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R6 出来的字不过审：不显示', !rr.pet_reply && rr.pet_reply_meta && rr.pet_reply_meta.skipped === 'out_check', JSON.stringify(rr.pet_reply_meta));
check('R6 不过审的也记了 tokens', rr.pet_reply_meta && rr.pet_reply_meta.tokens && rr.pet_reply_meta.tokens.total === 330);

// R7 收拾 / 不要
ARK.reply = '回复：“我最喜欢你啦🐶”\n第二行不要';
r = await post('O', { text: '摸了摸它的头', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R7 引号 / 表情 / 「回复：」/ 第二行都收拾掉', rr.pet_reply === '我最喜欢你啦', JSON.stringify(rr.pet_reply));
ARK.reply = '作为一只 AI 小狗，我很开心';
r = await post('O', { text: '一起看了电视', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R7 揭穿魔法的不要', !rr.pet_reply && rr.pet_reply_meta && rr.pet_reply_meta.skipped === 'shape');
check('R7 单测：太短的不要 / 正常的留着', PR.cleanReply('好') === '' && PR.cleanReply('有你陪着我就不怕') === '有你陪着我就不怕');

// R8 模型挂了
ARK.status = 500;
r = await post('O', { text: '模型挂了也照常发', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R8 模型挂了：发帖照常、不回', r.status === 200 && !rr.pet_reply && rr.pet_reply_meta && rr.pet_reply_meta.skipped === 'model', JSON.stringify(rr.pet_reply_meta));
ARK.status = 200;

// R9 家人发的
ARK.reply = '妈妈的手最暖了';
r = await post('M', { text: '妈妈给它梳了毛', visibility: 'family' });
rr = await settle(r.body.post.id);
check('R9 家人发的：提示词用主人给家人起的称呼', /妈妈记的：妈妈给它梳了毛/.test(ARK.calls[ARK.calls.length - 1].messages[1].content) && rr.pet_reply === '妈妈的手最暖了');

// R10 不碰额度
check('R10 users 那一行一个字都没变（不占聊天次数 / 不碰额度）', JSON.stringify((await db.query('SELECT * FROM users ORDER BY id')).rows) === usersBefore);

// R11 公开那条：路人 / 广场都没有
ARK.reply = '大家好呀，我是豆丁丁';
r = await post('O', { text: '公开发给大家看', visibility: 'public', agreePublic: true });
rr = await settle(r.body.post.id);
check('R11 公开那条也生成了（只是只有自家人看得到）', rr.pet_reply === '大家好呀，我是豆丁丁');
check('R11 主人看得到', replyOf(await list('O'), '公开发给大家看') === '大家好呀，我是豆丁丁');
const ls = await list('S');
const sItem = ((ls.body && ls.body.items) || []).find((x) => x.text === '公开发给大家看');
check('R11 路人看名片：有这条、没有 petReply', !!sItem && sItem.petReply === undefined, JSON.stringify(sItem && Object.keys(sItem)));
const lAnon = await list(null);
const aItem = ((lAnon.body && lAnon.body.items) || []).find((x) => x.text === '公开发给大家看');
check('R11 没登录的人：没有 petReply', !aItem || aItem.petReply === undefined);
const feed = await call(postsApi, { headers: H('S'), query: { feed: '1' } });
const fItem = ((feed.body && feed.body.items) || []).find((x) => x.text === '公开发给大家看');
check('R11 广场：没有 petReply', !fItem || fItem.petReply === undefined, String(feed.status));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
