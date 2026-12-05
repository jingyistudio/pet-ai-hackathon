/**
 * 日常三档可见 + 置顶 + 陌生人能看多少 + 家人心心短评 —— 端到端（2026-10-07 · 入场券批 E 数据层 · 测试 8 / 9 / 10 的后端那半）
 *
 * 跑法：node scripts/test-post-circle.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 * 用 pglite 跑真实 ensureSchema + lib/social.js 懒建表 + 真实 api/posts/index.js / like.js / comments.js。
 * 🔴 不连线上库、不真调微信：fetch 换成假货（文字审核一律 pass）。
 *
 *   E1 发：主人三档都能发；家人只能发「家人」；路人发不了
 *   E2 看（SOCIAL_SLIM 关＝和以前一样）：主人全看；家人看家人 + 所有人、看不到别人的「仅自己」；路人只看所有人
 *   E3 广场 / 关注流里永远没有「家人」那档
 *   E4 SOCIAL_SLIM 开：路人默认只看置顶里「所有人」那几条；card＝一条都不给；all＝所有「所有人」的；canInteract=false
 *   E5 置顶：最多 3 条（第 4 条 409 pin_full）；家人不能置顶；第一页带 pinned
 *   E6 互动：家人能给「家人」帖点心心、留言；路人碰「家人」帖 → 不存在；SLIM 开时路人点心心 → 403 family_only
 *   E7 评论读取也过门：路人读「家人」帖 / 私密帖的评论 → 空；SLIM 开时路人读任何评论 → 空
 *   E8 帖子详情：家人看得到「家人」帖，路人看不到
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
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: { [pathToFileURL(ROOT + '/lib/init.js').href]: 'export async function ensureReady() {}\nexport default { ensureReady };\n' },
} });
process.env.SOURCE_GATE = 'off';
process.env.SOCIAL_LAUNCHED = 'true';
delete process.env.SOCIAL_SLIM;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('weixin.qq.com')) {
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', result: { suggest: 'pass', label: 100 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(url, opts);
};
const postsApi = (await import(pathToFileURL(ROOT + '/api/posts/index.js').href)).default;
const likeApi = (await import(pathToFileURL(ROOT + '/api/posts/like.js').href)).default;
const commentsApi = (await import(pathToFileURL(ROOT + '/api/posts/comments.js').href)).default;
const S = await import(pathToFileURL(ROOT + '/lib/social.js').href);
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
  O: ['e0000000-0000-4000-8000-000000000001', 'oCircleOwnerAbCdEfGhI01'],
  M: ['e0000000-0000-4000-8000-000000000002', 'oCircleMemberAbCdEfGh02'],
  S: ['e0000000-0000-4000-8000-000000000003', 'oCircleStrangerAbCdEf03'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
await db.query(`INSERT INTO pets (id, owner_id, name, species, status) VALUES ('pc1', $1, '豆丁丁', 'dog', 'ready')`, [P.O[0]]);
await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('pc1', $1, '妈妈', 1, 'link')`, [P.M[0]]);
const H = (w) => ({ 'x-wx-openid': P[w][1] });
const post = (w, b) => call(postsApi, { method: 'POST', headers: H(w), body: { petId: 'pc1', ...b } });
const patch = (w, b) => call(postsApi, { method: 'PATCH', headers: H(w), body: b });
const list = (w) => call(postsApi, { headers: w ? H(w) : {}, query: { petId: 'pc1' } });
const texts = (r) => ((r.body && r.body.items) || []).map((i) => i.text).sort();

// E1
const oPub = await post('O', { text: '所有人A', visibility: 'public', agreePublic: true });
const oFam = await post('O', { text: '家人A', visibility: 'family' });
const oPri = await post('O', { text: '自己A', visibility: 'private' });
const mFam = await post('M', { text: '妈妈的家人帖', visibility: 'family' });
const mPub = await post('M', { text: '妈妈想公开', visibility: 'public', agreePublic: true });
const sAny = await post('S', { text: '路人', visibility: 'family' });
const legacy = await post('O', { text: '老前端', agreePublic: true });
check('E1 主人三档都能发', oPub.status === 200 && oFam.body.post.status === 'family' && oPri.body.post.status === 'private', `${oPub.status}/${oFam.status}/${oPri.status}`);
check('E1 家人能发「家人」', mFam.status === 200 && mFam.body.post.status === 'family');
check('E1 家人发「所有人」→ 403', mPub.status === 403);
check('E1 路人发不了', sAny.status === 403);
check('E1 老前端不带 visibility → 照旧公开', legacy.status === 200 && legacy.body.post.status === 'public');
const famNoAgree = await post('O', { text: '家人不用勾同意' , visibility: 'family' });
check('E1 「家人」不用勾同意公开', famNoAgree.status === 200);
const ids = { pub: oPub.body.post.id, fam: oFam.body.post.id, pri: oPri.body.post.id, mfam: mFam.body.post.id, legacy: legacy.body.post.id };

// E2
const lo = texts(await list('O'));
const lm = texts(await list('M'));
const ls = texts(await list('S'));
const la = texts(await list(null));
check('E2 主人全看（含自己的仅自己）', ['所有人A', '家人A', '自己A', '妈妈的家人帖', '老前端'].every((t) => lo.includes(t)), JSON.stringify(lo));
check('E2 家人看家人 + 所有人', ['所有人A', '家人A', '妈妈的家人帖', '老前端'].every((t) => lm.includes(t)));
check('E2 家人看不到主人的仅自己', !lm.includes('自己A'));
check('E2 路人只看所有人', ls.includes('所有人A') && ls.includes('老前端') && !ls.includes('家人A') && !ls.includes('自己A') && !ls.includes('妈妈的家人帖'), JSON.stringify(ls));
check('E2 没登录的人也一样', JSON.stringify(la) === JSON.stringify(ls));
check('E2 SLIM 关：路人能互动（和以前一样）', (await list('S')).body.canInteract === true);

// E12（2026-10-11 首页 E7 日常流）：每条标「谁发的」——主人看：自己＝你、家人＝主人给 TA 起的称呼；家人看：主人＝主人、自己＝你；路人不标
const whoBy = (r) => { const m = {}; ((r.body && r.body.items) || []).forEach((i) => { m[i.text] = i.who; }); return m; };
const wo = whoBy(await list('O'));
const wm = whoBy(await list('M'));
const ws = whoBy(await list('S'));
check('E12 主人看自己的帖＝你', wo['家人A'] === '你', JSON.stringify(wo));
check('E12 主人看妈妈的帖＝妈妈', wo['妈妈的家人帖'] === '妈妈');
check('E12 家人看主人的帖＝主人', wm['家人A'] === '主人', JSON.stringify(wm));
check('E12 家人看自己的帖＝你', wm['妈妈的家人帖'] === '你');
check('E12 路人那边不标谁发的', Object.values(ws).every((v) => v === undefined), JSON.stringify(ws));

// E3
const feed = await call(postsApi, { headers: H('S'), query: {} });
const ft = ((feed.body && feed.body.items) || []).map((i) => i.text);
check('E3 广场里没有家人帖', !ft.includes('家人A') && !ft.includes('妈妈的家人帖') && ft.includes('所有人A'), JSON.stringify(ft));
const feedO = ((await call(postsApi, { headers: H('O'), query: {} })).body.items || []).map((i) => i.text);
check('E3 主人自己刷广场也看不到家人帖', !feedO.includes('家人A'));

// E5 置顶
const pin = (w, id, on = true) => patch(w, { id, pinned: on });
check('E5 家人不能置顶', (await pin('M', ids.pub)).status === 404);
await pin('O', ids.pub); await pin('O', ids.fam); await pin('O', ids.mfam);
const p4 = await pin('O', ids.legacy);
check('E5 第 4 条 → 409 pin_full', p4.status === 409 && /最多/.test(p4.body.error || ''), JSON.stringify(p4.body));
const lop = await list('O');
check('E5 第一页带 pinned（3 条）', Array.isArray(lop.body.pinned) && lop.body.pinned.length === 3);
check('E5 帖子带 pinned / visibility 标记', lop.body.items.some((i) => i.pinned && i.visibility === 'family'));

// E4 SLIM 开
process.env.SOCIAL_SLIM = '1';
const s1 = await list('S');
check('E4 路人默认只看置顶里「所有人」那条', JSON.stringify(texts(s1)) === JSON.stringify(['所有人A']) && s1.body.strangerView === 'pinned', JSON.stringify(texts(s1)));
check('E4 置顶里的家人帖不给路人', !s1.body.pinned.some((i) => i.visibility === 'family'));
check('E4 路人 canInteract=false', s1.body.canInteract === false && s1.body.items.every((i) => i.canInteract === false));
check('E4 家人照常看全', texts(await list('M')).length === lm.length);
check('E4 家人不能改陌生人设置', (await patch('M', { petId: 'pc1', strangerView: 'card' })).status === 404);
await patch('O', { petId: 'pc1', strangerView: 'card' });
const s2 = await list('S');
check('E4 card → 路人一条都看不到', s2.body.items.length === 0 && s2.body.pinned.length === 0);
await patch('O', { petId: 'pc1', strangerView: 'all' });
check('E4 all → 所有「所有人」的', JSON.stringify(texts(await list('S'))) === JSON.stringify(['所有人A', '老前端']));
check('E4 主人那边看得到现在是哪一档', (await list('O')).body.strangerView === 'all');
check('E4 乱写的档 → 400', (await patch('O', { petId: 'pc1', strangerView: 'everyone' })).status === 400);

// E6 互动
const like = (w, postId) => call(likeApi, { method: 'POST', headers: H(w), body: { postId, on: true } });
const comment = (w, postId, text) => call(commentsApi, { method: 'POST', headers: H(w), body: { postId, text } });
check('E6 家人给家人帖点心心', (await like('M', ids.fam)).status === 200);
check('E6 家人给家人帖留一句', (await comment('M', ids.fam, '今天好乖')).status === 200);
check('E6 主人给妈妈的家人帖点心心', (await like('O', ids.mfam)).status === 200);
const sl = await like('S', ids.pub);
check('E6 SLIM 开：路人点心心 → 403 family_only', sl.status === 403, JSON.stringify(sl.body));
check('E6 SLIM 开：路人留言 → 403', (await comment('S', ids.pub, '路过')).status === 403);
delete process.env.SOCIAL_SLIM;
check('E6 SLIM 关：路人给所有人帖点心心照旧', (await like('S', ids.pub)).status === 200);
check('E6 路人碰家人帖 → 不存在', (await like('S', ids.fam)).status === 404);

// E7 评论读取
const rc = (w, postId) => call(commentsApi, { headers: H(w), query: { postId } });
const mc = await rc('M', ids.fam);
check('E7 家人读家人帖评论', (mc.body.comments || mc.body.items || []).length === 1, JSON.stringify(mc.body).slice(0, 120));
const sc = await rc('S', ids.fam);
check('E7 路人读家人帖评论 → 空', (sc.body.comments || sc.body.items || []).length === 0);
await comment('O', ids.pub, '主人自己说一句');
process.env.SOCIAL_SLIM = '1';
check('E7 SLIM 开：路人读所有人帖的评论 → 空', ((await rc('S', ids.pub)).body.comments || []).length === 0);
delete process.env.SOCIAL_SLIM;
check('E7 SLIM 关：路人读所有人帖的评论照旧', ((await rc('S', ids.pub)).body.comments || []).length === 1);

// E9 家人发了日常 → 问候页
const inboxApi = (await import(pathToFileURL(ROOT + '/api/social/inbox.js').href)).default;
const ib = await call(inboxApi, { headers: H('O') });
const it = ((ib.body && ib.body.items) || []).map((i) => i.text);
check('E9 主人问候页有「妈妈发了一条 豆丁丁 的日常」', it.includes('妈妈发了一条 豆丁丁 的日常'), JSON.stringify(it));
const ibm = ((await call(inboxApi, { headers: H('M') })).body.items || []).map((i) => i.text);
check('E9 妈妈收到「主人发了一条…」、自己发的不通知自己', ibm.includes('主人发了一条 豆丁丁 的日常') && !ibm.includes('妈妈发了一条 豆丁丁 的日常'), JSON.stringify(ibm));
const ibs = ((await call(inboxApi, { headers: H('S') })).body.items || []).map((i) => i.text);
check('E9 妈妈留的言显示「妈妈 说：今天好乖」', it.includes('妈妈 说：今天好乖'), JSON.stringify(it));
check('E9 主人给妈妈的帖点心心 → 妈妈那边是「主人 给…点了心心」', ibm.some((t) => t.startsWith('主人 给')), JSON.stringify(ibm));
check('E9 路人收不到', !ibs.some((t) => t.includes('发了一条')));

// E11 主人的 AI 读得到这只宠物上家人看得到的帖（聊天顺手记成家人档、家人记的都在这）
const { buildRecentBlock } = await import(pathToFileURL(ROOT + '/api/pet/assistant.js').href);
const recent = await buildRecentBlock('pc1', P.O[0]);
check('E11 主人 AI 上下文有自己记的家人帖', recent.includes('家人A'), recent.slice(0, 120));
check('E11 也有妈妈记的家人帖', recent.includes('妈妈的家人帖'));
check('E11 标题是「最近的动态」', recent.includes('最近的动态') && !recent.includes('最近公开发布的动态'));

// E10 删：主人能撤家人发在 TA 页上的帖；家人删不了主人的；路人删不了
const del = (w, id) => call(postsApi, { method: 'DELETE', headers: H(w), query: { id } });
check('E10 家人删不了主人的帖', (await del('M', ids.fam)).body.ok === false);
check('E10 路人删不了', (await del('S', ids.pub)).body.ok === false);
const dm = await del('O', ids.mfam);
check('E10 主人撤掉妈妈发的家人帖', dm.body.ok === true);
check('E10 撤掉后谁都看不到', !texts(await list('O')).includes('妈妈的家人帖') && !texts(await list('M')).includes('妈妈的家人帖'));
const mine = await call(postsApi, { headers: H('M'), query: { mine: '1' } });
check('E10 妈妈「我的记录」里也不留', !((mine.body && mine.body.items) || []).some((i) => i.text === '妈妈的家人帖'));
check('E10 撤掉的帖主人 AI 也不再读', !(await buildRecentBlock('pc1', P.O[0])).includes('妈妈的家人帖'));

// E8 详情
const pm = await S.getPost({ postId: ids.fam, viewerId: P.M[0] });
const ps = await S.getPost({ postId: ids.fam, viewerId: P.S[0] });
check('E8 家人看得到家人帖详情', !!pm && pm.text === '家人A');
check('E8 路人看不到家人帖详情', ps === null);

globalThis.fetch = realFetch;
delete process.env.SOCIAL_LAUNCHED;
console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
