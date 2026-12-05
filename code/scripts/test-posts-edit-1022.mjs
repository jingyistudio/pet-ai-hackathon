/**
 * 1.4.2 · 已发日常改范围 / 改文字 + 访客页底部引导 + 关注数（2026-10-22）—— 后台吃真文件 + PGlite，前端 vm 沙盒跑真页面
 *
 * 跑法：node scripts/test-posts-edit-1022.mjs
 *
 *   E1 改文字：作者改 → 标题 / 正文换了、记下改过的时间、详情页带 edited；照片 / 范围 / 置顶不动
 *   E2 谁能改：不是作者 404、删掉的 404、从私密日记公开出去的 409（文字以日记为准）；详情页给作者带 fromDiary
 *   E3 内容安全：改后的字没过检测 → 422，一个字都不改；活体交易闸同发帖
 *   T2 时间线 ···：独立日常「改文字 / 删除」，点改文字跳详情并打开改文字；私密日记只有删除
 *   P1 详情页 ···：自己的独立日常「改文字 / 改谁能看 / 删除」；从私密日记公开出去的只有删除
 *   P2 详情页改文字：带出原文 → 保存交后台 → 页面就地换字 + 标「改过」；没过检测说后台那句人话、半屏留着；改了没存就关先问一句；edit=1 进来直接打开
 *   V1 访客页底部引导：没宠物的人看到「免费做一个，挂上身份牌 TA 就会动」/「给我家宝贝也做一个」，入口照旧进建档；入场券开着照旧老字；有宠物的「回赠我的主页」不动
 *   V2 「已经有 N 个朋友关注 TA」满 3 个才显示
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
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
// 假微信：文字检测里带「违规词」三个字的判 risky，其余 pass；其余请求一律 errcode 0
const SEC_CALLS = [];
globalThis.fetch = async (url, opts) => {
  let b = {}; try { b = JSON.parse((opts && opts.body) || '{}'); } catch (e) {}
  if (/msg_sec_check/.test(String(url))) {
    SEC_CALLS.push(b.content || '');
    const risky = /违规词/.test(String(b.content || ''));
    const j = { errcode: 0, result: { suggest: risky ? 'risky' : 'pass', label: risky ? 20001 : 100 } };
    return { ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) };
  }
  return { ok: true, status: 200, json: async () => ({ errcode: 0 }), text: async () => '{"errcode":0}' };
};

const postsApi = (await import(pathToFileURL(ROOT + '/api/posts/index.js').href)).default;
const detailApi = (await import(pathToFileURL(ROOT + '/api/posts/detail.js').href)).default;
const SOC = await import(pathToFileURL(ROOT + '/lib/social.js').href);
await SOC.ensureSocial();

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
const section = (t) => console.log('\n── ' + t);

const A = 'e1000000-0000-4000-8000-00000000000a', B = 'e1000000-0000-4000-8000-00000000000b';
const OID = { [A]: 'oEditAuthorAbCdEfGh0001', [B]: 'oEditOtherAbCdEfGhI0002' };
for (const u of [A, B]) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [u]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [u, OID[u]]);
}
await db.query(`INSERT INTO pets (id, owner_id, name) VALUES ('pet_ed_a', $1, '示例豆豆')`, [A]);
await db.query(`INSERT INTO pets (id, owner_id, name) VALUES ('pet_ed_b', $1, '别家的')`, [B]);
const as = (u) => ({ 'x-wx-openid': OID[u] });
const mkPost = async (owner, pet, over = {}) => {
  const o = Object.assign({ title: '原标题', text: '原来的话', images: '[]', visibility: 'family', removed: null, tags: '["散步"]' }, over);
  const { rows } = await db.query(`INSERT INTO pet_posts (pet_id, owner_id, title, images, text, tags, visibility, text_ok, moderation_status, source, removed_by, pinned_at)
    VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7, true, 'pending', 'user', $8, $9) RETURNING id`, [pet, owner, o.title, o.images, o.text, o.tags, o.visibility, o.removed, o.pinned || null]);
  return rows[0].id;
};
const edit = (u, id, b) => call(postsApi, { method: 'PATCH', headers: as(u), body: Object.assign({ id, edit: true }, b) });
const row = async (id) => (await db.query('SELECT * FROM pet_posts WHERE id = $1', [id])).rows[0];

section('E1 改文字');
const P1 = await mkPost(A, 'pet_ed_a', { images: '["https://x.example/a.jpg"]', pinned: new Date().toISOString() });
SEC_CALLS.length = 0;
let r = await edit(A, P1, { title: ' 新标题 ', text: ' 新的一句话 ' });
let rw = await row(P1);
check('E1 作者改：标题 / 正文换了（去掉首尾空格）、记下改过的时间、回 edited', r.status === 200 && r.body.ok && rw.title === '新标题' && rw.text === '新的一句话' && !!rw.edited_at && r.body.edited === true, JSON.stringify(r.body));
check('E1 改后的标题 + 正文 + 原有标签一起过了一遍文字检测（同发帖）', SEC_CALLS.join('|').includes('新标题') && SEC_CALLS.join('|').includes('新的一句话') && SEC_CALLS.join('|').includes('散步'), JSON.stringify(SEC_CALLS));
check('E1 照片 / 范围 / 置顶都没动', JSON.stringify(rw.images) === JSON.stringify(['https://x.example/a.jpg']) && rw.visibility === 'family' && !!rw.pinned_at);
r = await call(detailApi, { method: 'GET', query: { id: P1 }, headers: as(A) });
const view = r.body && (r.body.post || r.body);
check('E1 详情页：作者看到 edited、fromDiary=false', view && view.edited === true && view.fromDiary === false, JSON.stringify(view && { edited: view.edited, fromDiary: view.fromDiary }));

section('E2 谁能改');
r = await edit(B, P1, { text: '别人想改' });
check('E2 不是作者：404，不改', r.status === 404 && (await row(P1)).text === '新的一句话');
const P2 = await mkPost(A, 'pet_ed_a', { removed: 'author' });
r = await edit(A, P2, { text: '删掉的' });
check('E2 已经删掉的：404', r.status === 404);
const P3 = await mkPost(A, 'pet_ed_a', { visibility: 'public' });
let diaryOk = true;
try {
  await db.query(`CREATE TABLE IF NOT EXISTS pet_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_id UUID, pet_id TEXT, text TEXT, published_post_id UUID)`);
  await db.query(`ALTER TABLE pet_logs ADD COLUMN IF NOT EXISTS published_post_id UUID`);
  await db.query(`INSERT INTO pet_logs (owner_id, pet_id, log_date, type, text, published_post_id) VALUES ($1, 'pet_ed_a', CURRENT_DATE, 'diary', '日记原文', $2)`, [A, P3]);
} catch (e) { diaryOk = false; console.log('（这台的日记表结构不同，跳过日记那两条）', e.message); }
if (diaryOk) {
  r = await edit(A, P3, { text: '想改日记公开出去的' });
  check('E2 从私密日记公开出去的：409「文字以日记为准」，不改', r.status === 409 && /日记/.test(r.body.error || '') && (await row(P3)).text === '原来的话', JSON.stringify(r.body));
  r = await call(detailApi, { method: 'GET', query: { id: P3 }, headers: as(A) });
  const v3 = r.body && (r.body.post || r.body);
  check('E2 详情页给作者带 fromDiary=true（前端据此不给改文字 / 改范围）', v3 && v3.fromDiary === true);
}

section('E3 内容安全');
const P4 = await mkPost(A, 'pet_ed_a');
r = await edit(A, P4, { text: '这里有违规词' });
check('E3 改后的字没过检测：422 人话，一个字都不改', r.status === 422 && /没有通过内容审核/.test(r.body.error || '') && (await row(P4)).text === '原来的话' && !(await row(P4)).edited_at, JSON.stringify(r.body));
r = await edit(A, P4, { text: '苏卡达 出 一只' });
check('E3 像在买卖活体：422 同发帖那句', r.status === 422 && /买卖活体/.test(r.body.error || '') && (await row(P4)).text === '原来的话', JSON.stringify(r.body));
r = await edit(A, P4, { title: '', text: '' });
check('E3 没照片还全删空：400「至少留一句话」', r.status === 400 && /至少留一句话/.test(r.body.error || ''));

section('E4 改范围（后台规矩）');
const vis = (u, id, v) => call(postsApi, { method: 'PATCH', headers: as(u), body: { id, visibility: v } });
process.env.SOCIAL_LAUNCHED = 'true';
const P5 = await mkPost(A, 'pet_ed_a', { visibility: 'family' });
r = await vis(A, P5, 'private'); const s1 = (await row(P5)).visibility;
r = await vis(A, P5, 'public'); const s2 = (await row(P5)).visibility;
r = await vis(A, P5, 'family'); const s3 = (await row(P5)).visibility;
check('E4 自家宝贝、社交开着：家人 → 只有你 → 所有人 → 家人，三档互改', s1 === 'private' && s2 === 'public' && s3 === 'family', [s1, s2, s3].join('→'));
const P6 = await mkPost(A, 'pet_ed_b', { visibility: 'family' });
r = await vis(A, P6, 'public');
check('E4 挂着别人家宝贝的：改公开 403（只能家人 / 只有你），范围不动', r.status === 403 && (await row(P6)).visibility === 'family');
r = await vis(A, P6, 'private');
check('E4   …改成只有你可以', r.status === 200 && (await row(P6)).visibility === 'private');
process.env.SOCIAL_LAUNCHED = 'false';
{
  const soc = readFileSync(ROOT + '/lib/social.js', 'utf8');
  const seg = soc.slice(soc.indexOf('export async function setPostVisibility'), soc.indexOf('export async function editPostText')).replace(/\/\/.*$/gm, ''); // 只看代码，不看注释（注释里引了旧说法）
  check('E4 圈外改公开被拦的原话：「这条先留在原来的范围」（以前说「先帮你存成仅自己可见」，可这条并没有被改成私密）',
    /广场还没正式开放，这条先留在原来的范围/.test(seg) && !/先帮你存成仅自己可见/.test(seg));
}

// ═══ 前端 ═══════════════════════════════════════════════════════════════
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r2) => setTimeout(r2, 0)); };
let LOG, MODAL, SHEET;
const wx = {
  getStorageSync: () => '', setStorageSync: () => {}, showToast: (o) => LOG.toast.push(o.title),
  showModal: (o) => { LOG.modal.push(o); if (o.success && MODAL) o.success(MODAL); },
  showActionSheet: (o) => { LOG.sheet.push(o.itemList); if (o.success && SHEET != null) { const i = typeof SHEET === 'function' ? SHEET(o.itemList) : SHEET; if (i >= 0) o.success({ tapIndex: i }); } },
  navigateTo: (o) => LOG.nav.push(o.url), navigateBack: () => {}, reLaunch: () => {}, previewImage: () => {},
  showLoading: () => {}, hideLoading: () => {}, getWindowInfo: () => ({ statusBarHeight: 20 }),
  hideShareMenu: () => {}, showShareMenu: () => {},
};
const reset = () => { LOG = { toast: [], modal: [], sheet: [], nav: [] }; MODAL = null; SHEET = null; };
reset();
function loadCjs(rel, requireMap, extra = {}) {
  let cfg = null; let comp = null;
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, RegExp, Error, setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent, wx,
    Page: (c) => { cfg = c; }, Component: (c) => { comp = c; }, getApp: () => ({ globalData: {} }) }, extra);
  box.exports = box.module.exports;
  box.require = (p) => { const k = Object.keys(requireMap).find((x) => p.endsWith(x)); if (!k) return {}; return requireMap[k]; };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return { cfg, comp, exports: box.module.exports };
}
const pathSet = function (o) { Object.keys(o).forEach((k) => { const ks = k.replace(/\[(\d+)\]/g, '.$1').split('.'); let t = this.data; for (let i = 0; i < ks.length - 1; i++) { if (typeof t[ks[i]] !== 'object' || !t[ks[i]]) t[ks[i]] = {}; t = t[ks[i]]; } t[ks[ks.length - 1]] = o[k]; }); };
const FAPI = {};
let VIS_CALLS = [], EDIT_CALLS = [], VIS_FAIL = null, EDIT_FAIL = null;
Object.assign(FAPI, {
  setPostVisibility: (id, v) => { VIS_CALLS.push([id, v]); return VIS_FAIL ? Promise.reject(VIS_FAIL) : Promise.resolve({ ok: true, visibility: v }); },
  editPost: (id, f) => { EDIT_CALLS.push([id, f]); return EDIT_FAIL ? Promise.reject(EDIT_FAIL) : Promise.resolve({ ok: true, title: f.title, text: f.text, edited: true }); },
  deletePost: () => Promise.resolve({ ok: true }),
});
const FLAGS = { FAMILY_UI_ENABLED: true, SOCIAL_UI_ENABLED: true };

section('T1 时间线「改谁能看」');
const tl = loadCjs('/components/my-timeline/my-timeline.js', { '/utils/api': FAPI, '/utils/build-flags': FLAGS, '/utils/request': { request: () => Promise.resolve({}) }, '/utils/store': {}, '/utils/track': { track: () => {} }, '/utils/tab-nav': { goTab: () => {} } }).comp;
const mkTl = (posts, slim) => {
  const inst = Object.assign({}, tl.methods, { data: Object.assign(JSON.parse(JSON.stringify(tl.data || {})), { petId: 'A', items: [], slim: !!slim }), setData: pathSet });
  inst._logList = []; inst._postList = posts; inst._logsMore = false; inst._postsMore = false;
  inst._render(false);
  return inst;
};
const now = new Date().toISOString();
reset(); VIS_CALLS = [];
let t = mkTl([{ id: 'f1', status: 'family', createdAt: now, text: '家里人看', images: [] }, { id: 'p1', status: 'public', createdAt: now, text: '公开的', images: [] }, { id: 'v1', status: 'private', createdAt: now, text: '只有我', images: [] }]);
const it = (k) => t.data.items.find((x) => x.key === k);
check('T1 家人可见那条也有「改谁能看」（以前没有）；公开 / 只有你那两条一样；不再出公开 / 私密两颗', ['post-f1', 'post-p1', 'post-v1'].every((k) => it(k).canRange === true && !it(k).canPublish && !it(k).canUnpublish));
SHEET = (list) => list.indexOf('只有你');
MODAL = { confirm: true };
t.onRange({ currentTarget: { dataset: { key: 'post-f1' } } }); await tick();
check('T1 家人可见那条：列出另外两档「只有你 / 所有人（公开到广场）」（说法同发日常）', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['只有你', '所有人（公开到广场）']), JSON.stringify(LOG.sheet));
check('T1   …选「只有你」先问一句，确认后交后台、徽章换成「仅自己」', LOG.modal[0] && LOG.modal[0].title === '改成只有你？' && VIS_CALLS.length === 1 && VIS_CALLS[0][1] === 'private' && it('post-f1').vis === 'private' && it('post-f1').statusText === '仅自己' && it('post-f1').canRange === true && LOG.toast.includes('已设为私密，只有你能看到'));
reset(); VIS_CALLS = [];
SHEET = (list) => list.indexOf('家人'); MODAL = { confirm: true };
t.onRange({ currentTarget: { dataset: { key: 'post-p1' } } }); await tick();
check('T1 公开那条：列「只有你 / 家人」；选家人 → 「家人可见」', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['只有你', '家人']) && VIS_CALLS[0][1] === 'family' && it('post-p1').vis === 'family' && it('post-p1').statusText === '家人可见' && LOG.toast.includes('已改成家人可见'));
reset(); VIS_CALLS = [];
SHEET = (list) => list.indexOf('所有人（公开到广场）'); MODAL = { confirm: true };
VIS_FAIL = Object.assign(new Error('广场还没正式开放，这条先留在原来的范围'), { status: 403 });
t.onRange({ currentTarget: { dataset: { key: 'post-v1' } } }); await tick();
check('T1 被后台拦（圈外改公开）：整条回滚到原来那档、照后台原话说', VIS_CALLS[0][1] === 'public' && it('post-v1').vis === 'private' && it('post-v1').statusText === '仅自己' && it('post-v1').busy === false && LOG.toast.includes('广场还没正式开放，这条先留在原来的范围'));
VIS_FAIL = null;
reset();
const t2 = mkTl([{ id: 'f2', status: 'family', createdAt: now, text: '家', images: [] }], true);
SHEET = -1;
t2.onRange({ currentTarget: { dataset: { key: 'post-f2' } } }); await tick();
check('T1 精简模式：不摆「所有人」', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['只有你']));

section('T2 时间线 ···');
reset();
t = mkTl([{ id: 'f3', status: 'family', createdAt: now, text: '家', images: [] }]);
SHEET = (list) => list.indexOf('改文字');
t.onMore({ currentTarget: { dataset: { key: 'post-f3' } } }); await tick();
check('T2 独立日常 ···：「改文字 / 删除」；点改文字跳详情并打开改文字（edit=1）', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['改文字', '删除']) && LOG.nav[0] === '/pages/post/post?id=f3&edit=1', JSON.stringify(LOG));
{
  const tw = readFileSync(MP + '/components/my-timeline/my-timeline.wxml', 'utf8');
  check('T2 卡上那颗「改谁能看」：独立日常走 onRange，私密日记照旧公开 / 私密两颗', /wx:elif="\{\{item\.canRange\}\}" class="mtl-act pri" catchtap="onRange"/.test(tw) && /<text>改谁能看<\/text>/.test(tw) && /catchtap="onPublish"/.test(tw) && /catchtap="onUnpublish"/.test(tw));
  const tj = readFileSync(MP + '/components/my-timeline/my-timeline.js', 'utf8');
  check('T2 私密日记（kind=log）照旧只有「删除」', /it\.kind === 'post' && it\.postId && it\.editableVis \? \['改文字', '删除'\] : \['删除'\]/.test(tj));
}

section('P1 / P2 详情页');
const postPage = loadCjs('/pages/post/post.js', { '/utils/api': Object.assign({ getPostDetail: () => Promise.resolve({ post: Object.assign({}, POSTV) }), getReportReasons: () => Promise.resolve({}), getComments: () => Promise.resolve({ comments: [] }), getMe: () => Promise.resolve({}), reportSheetItems: (x) => x || [] }, FAPI), '/utils/track': { track: () => {} }, '/utils/haptics': { lightTap: () => {} }, '/utils/social-demo': { demoPost: () => null }, '/utils/build-flags': FLAGS, '/utils/social-slim': { slimOn: () => false } }).cfg;
var POSTV = null;
const mkPg = async (post, query) => {
  POSTV = post;
  const p = Object.assign({}, postPage, { data: JSON.parse(JSON.stringify(postPage.data)), setData: pathSet });
  p.loadComments = () => {}; p.loadFollow = () => {}; p.loadLikers = () => {}; p._checkPetOwner = () => {};
  p.onLoad(Object.assign({ id: post.id }, query || {})); await tick();
  return p;
};
const MINE = { id: 'pp1', mine: true, status: 'family', visibility: 'family', title: '原标题', text: '原来的话', images: [], fromDiary: false };
reset();
let pg = await mkPg(MINE);
SHEET = -1;
pg.onMore();
check('P1 自己的独立日常 ···：「改文字 / 改谁能看 / 删除这条动态」', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['改文字', '改谁能看', '删除这条动态']), JSON.stringify(LOG.sheet));
reset();
pg = await mkPg(Object.assign({}, MINE, { fromDiary: true }));
SHEET = -1; pg.onMore();
check('P1 从私密日记公开出去的：只有「删除这条动态」（文字和范围以日记为准）', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['删除这条动态']));
reset(); EDIT_CALLS = [];
pg = await mkPg(MINE);
pg._openEdit();
check('P2 打开改文字：带出原标题和原文', pg.data.edit.show === true && pg.data.edit.title === '原标题' && pg.data.edit.text === '原来的话');
pg.onEditText({ detail: { value: ' 改好的一句 ' } });
pg.onEditSave(); await tick();
check('P2 保存：交后台（去掉首尾空格）→ 页面就地换字 + 标「改过」、半屏关上', EDIT_CALLS.length === 1 && EDIT_CALLS[0][1].text === '改好的一句' && pg.data.post.text === '改好的一句' && pg.data.post.edited === true && pg.data.edit.show === false && LOG.toast.includes('改好了'));
reset(); EDIT_CALLS = [];
EDIT_FAIL = Object.assign(new Error('这段文字没有通过内容审核，改一改再保存～'), { status: 422 });
pg._openEdit(); pg.onEditText({ detail: { value: '不行的字' } }); pg.onEditSave(); await tick();
check('P2 没过检测：说后台那句人话、半屏留着、原文不变', LOG.toast.includes('这段文字没有通过内容审核，改一改再保存～') && pg.data.edit.show === true && pg.data.edit.busy === false && pg.data.post.text === '改好的一句');
EDIT_FAIL = null;
reset(); MODAL = { confirm: false };
pg.onEditCancel();
check('P2 改了没存就关：先问一句；点「接着改」半屏留着', LOG.modal.length === 1 && LOG.modal[0].title === '改的还没保存' && pg.data.edit.show === true);
reset();
pg = await mkPg(MINE, { edit: '1' });
check('P2 从时间线「改文字」进来（edit=1）：加载完直接打开改文字', pg.data.edit.show === true && pg.data.edit.text === '原来的话');
reset();
pg = await mkPg(Object.assign({}, MINE, { fromDiary: true }), { edit: '1' });
check('P2   …从日记公开出去的那条带 edit=1 也不打开', pg.data.edit.show === false);
reset(); VIS_CALLS = [];
pg = await mkPg(MINE);
SHEET = (list) => list.indexOf('只有你'); MODAL = { confirm: true };
pg._rangeSheet(); await tick();
check('P2 详情页改谁能看：列另外两档 → 确认 → 后台 → 页面换成「只有你」', JSON.stringify(LOG.sheet[0]) === JSON.stringify(['只有你', '所有人（公开到广场）']) && VIS_CALLS[0][1] === 'private' && pg.data.post.status === 'private' && LOG.toast.includes('已设为私密，只有你能看到'));
{
  const pw = readFileSync(MP + '/pages/post/post.wxml', 'utf8');
  check('P2 时间后面「· 改过」；改文字半屏（标题单行 + 正文 + 取消 / 保存）', /<text wx:if="\{\{post\.edited\}\}" class="po-edited"> · 改过<\/text>/.test(pw) && /bindinput="onEditTitle"/.test(pw) && /bindinput="onEditText"/.test(pw) && /bindtap="onEditSave"/.test(pw));
}

section('V1 / V2 访客页');
{
  const vw = readFileSync(MP + '/pages/visitor/visitor.wxml', 'utf8');
  const vj = readFileSync(MP + '/pages/visitor/visitor.js', 'utf8');
  check('V1 没宠物的人：小字 / 按钮读 data（ctaHint / ctaBtn），入口照旧 onCreate', /<text class="v-cta-hint">\{\{ticket \? '做好了，可以回赠给朋友' : ctaHint\}\}<\/text>/.test(vw) && /<view class="v-cta-btn" bindtap="onCreate">\{\{ticket \? '给我家宝贝也挂一块牌' : ctaBtn\}\}<\/view>/.test(vw));
  const noCmt = (x) => x.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/.*$/gm, '');
  check('V1 字是「免费做一个，挂上身份牌 TA 就会动」/「给我家宝贝也做一个」；界面上没写「买牌才能做」', /ctaHint: '免费做一个，挂上身份牌 TA 就会动'/.test(vj) && /ctaBtn: '给我家宝贝也做一个'/.test(vj) && !/买牌才能/.test(noCmt(vw) + noCmt(vj)));
  check('V1 有宠物的人「回赠我的主页」不动', /<button wx:if="\{\{hasOwnPet\}\}" class="v-cta-btn v-cta-share" open-type="share" hover-class="none" data-share="gift">回赠我的主页<\/button>/.test(vw));
  check('V2 「已经有 N 个朋友关注 TA」满 3 个才显示', /stats\.followers >= 3\}\}" class="v-stats-line">已经有 \{\{stats\.followers\}\} 个朋友关注 TA</.test(vw) && !/stats\.followers > 0/.test(vw));
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n全部通过');
process.exit(fails ? 1 : 0);
