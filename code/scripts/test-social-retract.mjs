/**
 * 社交 / 日常 / 审核后台 一批修复的端到端验收（2026-09-19 · 修复线 L9）
 *
 * 跑法：node scripts/test-social-retract.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实的这几个接口：
 *   api/logs.js、api/logs/publish.js、api/posts/index.js、api/posts/admin.js、api/posts/comments.js、
 *   api/posts/report.js、api/social/inbox.js —— 业务代码一行不抄，全部加载真文件。
 * 🔴 不连线上库、不出网：lib/db.js → pglite；lib/init.js → 空；存储 → 内存；内容安全 / 图审 → 一律通过的替身。
 *
 *   social-2  删「公开过的日记」/ 在广场删掉那条动态 → 公开桶里的照片副本真的删掉、日记回链清掉、能重新公开；
 *             修之前留下的死回链：翻「我的记录」时顺手收掉，冷启动回填也能收；广场上「设为私密」的那条能直接翻回公开；
 *             管理员下架的不清（「恢复显示」还要用）。
 *   social-1  /api/logs 带回公开动态的真实状态；/api/posts?mine=1&ownPetId= 只取这一只、按游标翻到底；不带参数老样子。
 *   social-6  后台看得到被举报的评论原文、能删；「举报不成立」带 scope=post 时不连带关掉评论举报。
 *   social-7  放行图片只放 review/fail/pending，不放 risky。
 *   social-8  「举报 TA」在后台列得出来、能标处理完。
 *   social-12 同一个人第二次留言会重新点亮圆点、问候页各显示各的一句；评论删了那条问候跟着撤；老数据照旧显示。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-pet-hide）——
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
  return __db.query(text, values).then(r => ({ rows: r.rows, rowCount: r.affectedRows != null && !r.rows.length ? r.affectedRows : r.rows.length }));
}
tag.query = (text, params) => __db.query(text, params || []).then(r => ({ rows: r.rows, rowCount: r.affectedRows != null && !r.rows.length ? r.affectedRows : r.rows.length }));
export const sql = tag;
export async function ensureSchema() {}
export async function exec(t) { return __db.exec(t); }
export default { sql, ensureSchema, exec };
`;
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
// 存储 → 内存（公开 url = https://cdn.test/<key>）。测试直接看 Map 里的 key 还在不在。
const storageStub = `
const store = globalThis.__MEMSTORE__;
const BASE = 'https://cdn.test';
export function activeProvider() { return 'mem'; }
export async function put(key, data) { store.set(key, data); return { key, url: BASE + '/' + key }; }
export async function get(key) { return store.has(key) ? store.get(key) : null; }
export async function del(key) { store.delete(key); return true; }
export function publicUrl(key) { return BASE + '/' + key; }
export function signedUrl(key) { return Promise.resolve(BASE + '/' + key); }
export async function putFromUrl() { throw new Error('offline'); }
export default { activeProvider, put, get, del, publicUrl, signedUrl, putFromUrl };
`;
const secStub = `
export function isConfigured() { return true; }
export function hasWxApiAuth() { return false; }
export function lastSecCheck() { return { state: 'ok', at: null }; }
export async function checkText() { return { pass: true }; }
export async function checkTexts() { return { pass: true }; }
export async function mediaCheckAsync() { return { ok: true }; }
export default { isConfigured, hasWxApiAuth, lastSecCheck, checkText, checkTexts, mediaCheckAsync };
`;
const modStub = `
export async function fireImageModeration() {}
export async function isPublicImageApproved() { return true; }
export async function moderatePublicImage() { return { ok: true }; }
export async function registerAndCheck() { return {}; }
export async function getModerationStatus() { return null; }
export async function cleanupSourcePhoto() {}
export async function dropModerationRow() {}
export default { fireImageModeration, isPublicImageApproved, moderatePublicImage, registerAndCheck, getModerationStatus, cleanupSourcePhoto, dropModerationRow };
`;
const MEM = new Map();
globalThis.__MEMSTORE__ = MEM;
globalThis.__PGLITE__ = db;
const u = (p) => pathToFileURL(ROOT + p).href;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: u('/lib/db.js'),
  extra: {
    [u('/lib/init.js')]: initStub,
    [u('/lib/storage/provider.js')]: storageStub,
    [u('/lib/wechat-sec.js')]: secStub,
    [u('/lib/moderation.js')]: modStub,
  },
} });

process.env.ADMIN_KEY = 'test-admin-key';
delete process.env.ADMIN_OPENIDS;
process.env.SOURCE_GATE = 'off';
process.env.SOCIAL_LAUNCHED = 'true'; // 广场已开：不走「圈外降级私密」那道闸（那道闸有自己的测试）

const S = await import(u('/lib/social.js'));
const logsApi = (await import(u('/api/logs.js'))).default;
const publishApi = (await import(u('/api/logs/publish.js'))).default;
const postsApi = (await import(u('/api/posts/index.js'))).default;
const adminApi = (await import(u('/api/posts/admin.js'))).default;
const commentsApi = (await import(u('/api/posts/comments.js'))).default;
const reportApi = (await import(u('/api/posts/report.js'))).default;
const inboxApi = (await import(u('/api/social/inbox.js'))).default;

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const section = (t) => console.log(`\n── ${t} ──`);
const one = async (q, p = []) => (await db.query(q, p)).rows[0];

// —— 造人：主人 + 朋友 ——
const OWNER = '00000000-0000-4000-8000-0000000000a1';
const FRIEND = '00000000-0000-4000-8000-0000000000b2';
const O_OPENID = 'oTestOwnerAbCdEfGhIjKlMnOpQrS1';
const F_OPENID = 'oTestFriendAbCdEfGhIjKlMnOpQr2';
await db.query('INSERT INTO users (id) VALUES ($1), ($2)', [OWNER, FRIEND]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2), ($3, 'wx-openid', $4)`,
  [OWNER, O_OPENID, FRIEND, F_OPENID]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status) VALUES ('pa', $1, '豆豆', 'dog', 'ready'), ('pb', $1, '团子', 'cat', 'ready')`, [OWNER]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status) VALUES ('pf', $1, '可乐', 'dog', 'ready')`, [FRIEND]);
const asOwner = { 'x-wx-openid': O_OPENID };
const asFriend = { 'x-wx-openid': F_OPENID };
const ADMIN = { 'x-admin-key': 'test-admin-key' };

await S.ensureSocial();

// 写一条带私照的日记，返回 id。私照 key 直接放进内存存储（前端上传那一步不在这里测）。
let seq = 0;
async function makeLog(petId, text) {
  seq += 1;
  const key = `pets/${petId}/private/diary-${seq}.jpg`;
  MEM.set(key, Buffer.from('jpg-' + seq));
  const r = await one(
    `INSERT INTO pet_logs (pet_id, owner_id, log_date, type, text, photos) VALUES ($1, $2, '2026-09-10', 'other', $3, $4::jsonb) RETURNING id`,
    [petId, OWNER, text, JSON.stringify([key])]
  );
  return r.id;
}
async function publish(logId) {
  return call(publishApi, { method: 'POST', body: { logId, agreeSensitive: true }, headers: asOwner });
}
const copyKey = (petId, logId) => `pets/${petId}/post_image-${logId}-0-from-log.jpg`;
const linkOf = async (logId) => (await one('SELECT published_post_id FROM pet_logs WHERE id = $1', [logId]) || {}).published_post_id || null;

// ───────────────────────────────────────────────────────────────────────────────
section('social-2 ①：在「我的记录」删掉一条公开过的日记');
const L1 = await makeLog('pa', '第一条');
let r = await publish(L1);
check('日记公开出去了', r.status === 200 && r.body.postId && !r.body.already, JSON.stringify(r.body));
const P1 = r.body.postId;
check('公开桶里多了一份照片副本', MEM.has(copyKey('pa', L1)));
check('副本在 media_assets 里登记了', !!(await one('SELECT 1 AS x FROM media_assets WHERE blob_url = $1', ['https://cdn.test/' + copyKey('pa', L1)])));
r = await call(logsApi, { method: 'DELETE', query: { id: L1 }, headers: asOwner });
check('删日记 → 200', r.status === 200 && r.body.deleted === 1, JSON.stringify(r.body));
check('🔒 公开桶里的照片副本真的删掉了（修之前一直留在网上）', !MEM.has(copyKey('pa', L1)));
check('副本的 media_assets 登记也清了', !(await one('SELECT 1 AS x FROM media_assets WHERE blob_url = $1', ['https://cdn.test/' + copyKey('pa', L1)])));
check('那条公开动态标成作者删除', (await one('SELECT removed_by FROM pet_posts WHERE id = $1', [P1])).removed_by === 'author');
check('私密原图也照旧删了', !MEM.has('pets/pa/private/diary-1.jpg'));

// ───────────────────────────────────────────────────────────────────────────────
section('social-2 ②：在广场 / 详情页删掉那条动态');
const L2 = await makeLog('pa', '第二条');
r = await publish(L2);
const P2 = r.body.postId;
r = await call(postsApi, { method: 'DELETE', query: { id: P2 }, headers: asOwner });
check('删动态 → ok', r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
check('日记上的回链清掉了（修之前一直标「已公开」）', (await linkOf(L2)) === null);
check('🔒 照片副本删掉了', !MEM.has(copyKey('pa', L2)));
r = await call(logsApi, { query: { petId: 'pa' }, headers: asOwner });
const l2v = (r.body.logs || []).find((x) => x.id === L2);
check('「我的记录」里这条回到「仅自己」', l2v && l2v.publishedPostId === null && !l2v.publishedPostStatus, JSON.stringify(l2v));
r = await publish(L2);
check('还能重新公开（修之前回 already、再也公开不了）', r.status === 200 && r.body.postId && r.body.postId !== P2 && !r.body.already, JSON.stringify(r.body));
check('重新公开后副本又在了', MEM.has(copyKey('pa', L2)));
const P2b = r.body.postId;
r = await call(postsApi, { method: 'DELETE', query: { id: P2 }, headers: asOwner });
check('再删一次早就删掉的旧帖：不会误伤新帖的图（按回链锁住）', MEM.has(copyKey('pa', L2)) && (await linkOf(L2)) === P2b);

// ───────────────────────────────────────────────────────────────────────────────
section('social-2 ③：修之前留下的死回链');
const L3 = await makeLog('pa', '第三条');
r = await publish(L3);
const P3 = r.body.postId;
await db.query(`UPDATE pet_posts SET removed_by = 'author' WHERE id = $1`, [P3]); // 模拟老代码：只软删帖
check('（造数据）死回链 + 副本都还在', (await linkOf(L3)) === P3 && MEM.has(copyKey('pa', L3)));
r = await call(logsApi, { query: { petId: 'pa' }, headers: asOwner });
const l3v = (r.body.logs || []).find((x) => x.id === L3);
check('翻「我的记录」时顺手收掉：这条按「没公开过」返回', l3v && l3v.publishedPostId === null, JSON.stringify(l3v));
check('库里回链也清了', (await linkOf(L3)) === null);
check('🔒 副本也删了', !MEM.has(copyKey('pa', L3)));

const L3b = await makeLog('pb', '冷启动回填');
r = await publish(L3b);
await db.query(`UPDATE pet_posts SET removed_by = 'author' WHERE id = $1`, [r.body.postId]);
const bf = await S.backfillRetractDeletedLogLinks({ limit: 50 });
check('冷启动回填：找得到、撤得掉', bf.retracted >= 1 && (await linkOf(L3b)) === null && !MEM.has(copyKey('pb', L3b)), JSON.stringify(bf));
const bf2 = await S.backfillRetractDeletedLogLinks({ limit: 50 });
check('回填幂等：第二轮什么都不剩', bf2.scanned === 0, JSON.stringify(bf2));

// ───────────────────────────────────────────────────────────────────────────────
section('social-1 / social-2：/api/logs 带回公开动态的真实状态');
const L4 = await makeLog('pa', '第四条');
r = await publish(L4);
const P4 = r.body.postId;
r = await call(logsApi, { query: { petId: 'pa' }, headers: asOwner });
check('公开着 → publishedPostStatus=public', ((r.body.logs || []).find((x) => x.id === L4) || {}).publishedPostStatus === 'public');
r = await call(postsApi, { method: 'PATCH', body: { id: P4, visibility: 'private' }, headers: asOwner });
check('在广场上设为私密', r.status === 200, JSON.stringify(r.body));
r = await call(logsApi, { query: { petId: 'pa' }, headers: asOwner });
check('→ publishedPostStatus=private（修之前一律「已公开」）', ((r.body.logs || []).find((x) => x.id === L4) || {}).publishedPostStatus === 'private');
r = await publish(L4);
check('再点「公开到广场」：直接把那条翻回公开，还是同一条', r.status === 200 && r.body.postId === P4 && r.body.reopened === true, JSON.stringify(r.body));
check('帖子确实公开了', (await one('SELECT visibility FROM pet_posts WHERE id = $1', [P4])).visibility === 'public');
r = await call(adminApi, { method: 'POST', body: { postId: P4, op: 'hide' }, headers: ADMIN });
r = await call(logsApi, { query: { petId: 'pa' }, headers: asOwner });
const l4v = (r.body.logs || []).find((x) => x.id === L4);
check('管理员下架 → removed，回链留着', l4v && l4v.publishedPostStatus === 'removed' && l4v.publishedPostId === P4);
check('管理员下架那条路【不】清副本（「恢复显示」还要用）', MEM.has(copyKey('pa', L4)));
r = await call(logsApi, { method: 'DELETE', query: { id: L4 }, headers: asOwner });
check('主人删掉被下架的那条日记：副本清掉、帖子改记为作者删除（管理员再恢复也不会把删掉的内容放出去）',
  !MEM.has(copyKey('pa', L4)) && (await one('SELECT removed_by FROM pet_posts WHERE id = $1', [P4])).removed_by === 'author');

await db.query(`UPDATE pet_posts SET visibility = 'private', private_reason = 'downgrade', removed_by = NULL WHERE id = $1`, [P2b]);
const st2b = await S.ownerPostStatuses({ ownerId: OWNER, postIds: [P2b] });
check('广场没开时系统压成私密的（名片上访客照样看得到）→ 报 downgrade，不报 private（界面不能标「仅自己」）', st2b[String(P2b)] === 'downgrade', JSON.stringify(st2b));
await db.query(`UPDATE pet_posts SET visibility = 'public', private_reason = NULL WHERE id = $1`, [P2b]);

const L5 = await makeLog('pa', '锁');
r = await publish(L5);
const x5 = await S.retractLogPublication({ logId: L5, ownerId: OWNER, onlyIfPostId: '00000000-0000-4000-8000-00000000dead' });
check('onlyIfPostId 对不上 → 什么都不动', x5.retracted === false && MEM.has(copyKey('pa', L5)) && (await linkOf(L5)) === r.body.postId);

// ───────────────────────────────────────────────────────────────────────────────
section('social-1：我的动态按这一只 + 游标翻页');
for (let i = 0; i < 33; i++) {
  await db.query(
    `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility, created_at)
     VALUES ('pb', $1, $2, '[]'::jsonb, '[]'::jsonb, true, 'pass', 'public', now() - ($3 || ' minutes')::interval)`,
    [OWNER, '团子 ' + i, String(1000 + i)]
  );
}
r = await call(postsApi, { query: { mine: '1' }, headers: asOwner });
check('不带参数 = 老样子：跨宠物最近 30 条、没有 nextBefore', r.body.items.length === 30 && !('nextBefore' in r.body));
const seen = new Set();
let before = null; let pages = 0; let wrongPet = 0;
do {
  r = await call(postsApi, { query: Object.assign({ mine: '1', ownPetId: 'pb' }, before ? { before } : {}), headers: asOwner });
  (r.body.items || []).forEach((p) => { if (p.petId !== 'pb') wrongPet++; seen.add(p.id); });
  before = r.body.nextBefore; pages++;
} while (before && pages < 10);
const pbTotal = (await one(`SELECT count(*)::int AS n FROM pet_posts WHERE pet_id = 'pb' AND owner_id = $1 AND (removed_by IS NULL OR removed_by <> 'author')`, [OWNER])).n;
check(`ownPetId=pb 翻到底：一条不漏（共 ${pbTotal} 条）、没混进别的宠物、分了 2 页`, seen.size === pbTotal && wrongPet === 0 && pages === 2, `seen=${seen.size} pages=${pages}`);
check('翻页游标是微秒精度', /\.\d{6}Z\|/.test((await call(postsApi, { query: { mine: '1', ownPetId: 'pb' }, headers: asOwner })).body.nextBefore || ''));

// ───────────────────────────────────────────────────────────────────────────────
section('social-12：同一个人第二次留言');
const PO = (await one(
  `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility)
   VALUES ('pa', $1, '晒太阳', '[]'::jsonb, '[]'::jsonb, true, 'pass', 'public') RETURNING id`, [OWNER])).id;
r = await call(commentsApi, { method: 'POST', body: { postId: PO, text: '好可爱' }, headers: asFriend });
check('朋友第一次留言', r.status === 200 && r.body.ok, JSON.stringify(r.body));
const C1 = r.body.comment.id;
r = await call(inboxApi, { query: { view: 'unread' }, headers: asOwner });
check('主人圆点亮了', r.body.n >= 1, JSON.stringify(r.body));
await call(inboxApi, { method: 'POST', body: { action: 'read', kind: 'all' }, headers: asOwner });
r = await call(inboxApi, { query: { view: 'unread' }, headers: asOwner });
check('看过之后圆点灭了', r.body.n === 0, JSON.stringify(r.body));
await new Promise((ok) => setTimeout(ok, 20));
r = await call(commentsApi, { method: 'POST', body: { postId: PO, text: '下次一起玩' }, headers: asFriend });
const C2 = r.body.comment.id;
r = await call(inboxApi, { query: { view: 'unread' }, headers: asOwner });
check('🔴 第二次留言重新点亮圆点（修之前只 +1、不亮）', r.body.n === 1, JSON.stringify(r.body));
const nrows = (await db.query(`SELECT comment_id FROM social_notifications WHERE type = 'comment' AND subject_id = $1`, [String(PO)])).rows;
check('两句各占一行、各带评论 id', nrows.length === 2 && nrows.every((x) => !!x.comment_id));
r = await call(inboxApi, { headers: asOwner });
const texts = (r.body.items || []).filter((x) => x.type === 'comment').map((x) => x.text);
check('问候页两句都在、各显示各的', texts.some((t) => t.indexOf('好可爱') >= 0) && texts.some((t) => t.indexOf('下次一起玩') >= 0), JSON.stringify(texts));
check('新的那句是新的（isNew）', (r.body.items || []).some((x) => x.type === 'comment' && x.text.indexOf('下次一起玩') >= 0 && x.isNew));
r = await call(commentsApi, { method: 'DELETE', query: { id: C2 }, headers: asFriend });
check('朋友删掉第二句', r.status === 200 && r.body.ok);
check('那条问候跟着撤了', !(await one('SELECT 1 AS x FROM social_notifications WHERE comment_id = $1', [C2])));
r = await call(inboxApi, { query: { view: 'unread' }, headers: asOwner });
check('圆点也灭了', r.body.n === 0, JSON.stringify(r.body));
// 老数据：修之前落库的行没有 comment_id，按（动态, 说话的人）反查正文，照旧显示。
//   修之前的那句评论本身也没有新行 —— 直接写进库里模拟（比 C1 早一天）。
await db.query(
  `INSERT INTO post_comments (post_id, user_id, author_name, text, created_at)
   VALUES ($1, $2, '可乐', '修之前说的那句', now() - interval '1 day')`, [PO, FRIEND]);
await db.query(
  `INSERT INTO social_notifications (target_owner_id, target_pet_id, type, actor_user_id, subject_id, dedupe_key, created_at)
   VALUES ($1, 'pa', 'comment', $2, $3, $4, now() - interval '1 day')`, [OWNER, FRIEND, String(PO), `comment|${FRIEND}|${PO}`]);
r = await call(inboxApi, { headers: asOwner });
const cTexts = (r.body.items || []).filter((x) => x.type === 'comment').map((x) => x.text);
check('老数据那行照旧显示正文（修之前说的那句）', cTexts.some((t) => t.indexOf('修之前说的那句') >= 0), JSON.stringify(cTexts));
check('🔴 修之后的新留言只显示一次（老行不会跟着变成最新那句，复核补）', cTexts.filter((t) => t.indexOf('好可爱') >= 0).length === 1, JSON.stringify(cTexts));
check('问候页翻页游标是微秒精度或没有下一页', !r.body.nextCursor || /\.\d{6}Z\|/.test(r.body.nextCursor));

// ───────────────────────────────────────────────────────────────────────────────
section('social-6：被举报的评论');
r = await call(reportApi, { method: 'POST', body: { postId: PO, commentId: C1, reason: '骚扰辱骂/网暴', detail: '评论：好可爱' }, headers: asOwner });
check('主人举报这条评论', r.status === 200, JSON.stringify(r.body));
r = await call(adminApi, { query: { view: 'reports' }, headers: ADMIN });
let item = (r.body.items || []).find((x) => x.id === PO);
check('后台列得出这条帖', !!item);
check('看得到被举报的评论原文 / 谁写的 / 几次', item && item.commentReports.length === 1 && item.commentReports[0].text === '好可爱'
  && item.commentReports[0].authorName === '可乐' && item.commentReports[0].reportCount === 1, JSON.stringify(item && item.commentReports));
check('只算帖子本身的举报数 = 0；老字段 reportCount 仍是全部（老后台页照常）', item && item.postReportCount === 0 && item.reportCount === 1);
check('后端报出认得哪些处理动作', Array.isArray(r.body.ops) && r.body.ops.includes('remove_comment') && r.body.ops.includes('resolve_pet'));
await call(reportApi, { method: 'POST', body: { postId: PO, reason: '广告导流' }, headers: asFriend });
r = await call(adminApi, { method: 'POST', body: { postId: PO, op: 'dismiss', scope: 'post' }, headers: ADMIN });
const openLeft = (await one(`SELECT count(*)::int AS n FROM post_reports WHERE post_id = $1 AND status = 'open'`, [PO])).n;
check('「举报不成立」带 scope=post：只关帖子本身的，评论举报还开着', r.status === 200 && openLeft === 1, 'open=' + openLeft);
r = await call(adminApi, { method: 'POST', body: { op: 'remove_comment', commentId: 'not-a-uuid' }, headers: ADMIN });
check('删评论：id 不像样 → 400（别把数据库报错甩出去）', r.status === 400);
r = await call(adminApi, { method: 'POST', body: { op: 'remove_comment', commentId: C1 }, headers: ADMIN });
check('删这条评论 → ok', r.status === 200 && r.body.commentRemoved, JSON.stringify(r.body));
check('评论标成管理员删除', (await one('SELECT removed_by FROM post_comments WHERE id = $1', [C1])).removed_by === 'admin');
check('它的举报关掉了', (await one(`SELECT count(*)::int AS n FROM post_reports WHERE comment_id = $1 AND status = 'open'`, [C1])).n === 0);
check('帖子本身没被动（被骚扰的人的帖）', !(await one('SELECT removed_by FROM pet_posts WHERE id = $1', [PO])).removed_by);
check('给主人的那条问候也撤了', !(await one('SELECT 1 AS x FROM social_notifications WHERE comment_id = $1', [C1])));
r = await call(adminApi, { query: { view: 'reports' }, headers: ADMIN });
check('处理完后这条帖从「被举报」里消失', !(r.body.items || []).some((x) => x.id === PO));
// 老后台页不带 scope：保持「全部关掉」
const PO2 = (await one(
  `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility)
   VALUES ('pa', $1, '散步', '[]'::jsonb, '[]'::jsonb, true, 'pass', 'public') RETURNING id`, [OWNER])).id;
r = await call(commentsApi, { method: 'POST', body: { postId: PO2, text: '哈哈' }, headers: asFriend });
await call(reportApi, { method: 'POST', body: { postId: PO2, commentId: r.body.comment.id, reason: '其它违规' }, headers: asOwner });
await call(reportApi, { method: 'POST', body: { postId: PO2, reason: '其它违规' }, headers: asFriend });
await call(adminApi, { method: 'POST', body: { postId: PO2, op: 'dismiss' }, headers: ADMIN });
check('老后台页（不带 scope）点「举报不成立」：照旧全部关掉', (await one(`SELECT count(*)::int AS n FROM post_reports WHERE post_id = $1 AND status = 'open'`, [PO2])).n === 0);

// ───────────────────────────────────────────────────────────────────────────────
section('social-8：「举报 TA」（举报一个人）');
r = await call(reportApi, { method: 'POST', body: { targetType: 'pet', petId: 'pf', reason: '骚扰辱骂/网暴' }, headers: asOwner });
check('举报 → ok', r.status === 200, JSON.stringify(r.body));
r = await call(adminApi, { query: { view: 'reports' }, headers: ADMIN });
check('后台 petReports 里有它', (r.body.petReports || []).some((x) => x.petId === 'pf' && x.reportCount === 1 && x.petName === '可乐'));
r = await call(adminApi, { method: 'POST', body: { op: 'resolve_pet' }, headers: ADMIN });
check('resolve_pet 不带 petId → 400', r.status === 400);
r = await call(adminApi, { method: 'POST', body: { op: 'resolve_pet', petId: 'pf' }, headers: ADMIN });
check('处理完了 → ok', r.status === 200 && r.body.resolved === 1, JSON.stringify(r.body));
r = await call(adminApi, { query: { view: 'reports' }, headers: ADMIN });
check('后台不再列它', !(r.body.petReports || []).some((x) => x.petId === 'pf'));
r = await call(adminApi, { method: 'POST', body: { op: 'hide' }, headers: ADMIN });
check('按帖处理的动作不带 postId 还是 400', r.status === 400);
r = await call(adminApi, { method: 'POST', body: { postId: PO, op: 'hide' } });
check('不带管理员钥匙 → 403', r.status === 403);

// ───────────────────────────────────────────────────────────────────────────────
section('social-7：放行图片');
async function imgPost(status) {
  const url = 'https://cdn.test/pets/pa/post_image-x-' + status + '.jpg';
  await db.query(`INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status) VALUES ('pa', $1, 'post_image', $2, true, $3)`, [OWNER, url, status]);
  return (await one(
    `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility, source)
     VALUES ('pa', $1, '图', $2::jsonb, '[]'::jsonb, true, 'pending', 'public', 'user') RETURNING id`, [OWNER, JSON.stringify([url])])).id;
}
const PR = await imgPost('review');
const PK = await imgPost('risky');
r = await call(adminApi, { query: { view: 'pending' }, headers: ADMIN });
check('两条都在「待审 / 未过」，状态 reviewing', ['reviewing', 'reviewing'].join() === [PR, PK].map((id) => ((r.body.items || []).find((x) => x.id === id) || {}).status).join());
r = await call(adminApi, { method: 'POST', body: { postId: PR, op: 'approve_images' }, headers: ADMIN });
check('review 的放行了', r.status === 200 && r.body.updated === 1 && r.body.riskyLeft === 0, JSON.stringify(r.body));
r = await call(adminApi, { method: 'POST', body: { postId: PK, op: 'approve_images' }, headers: ADMIN });
check('🔒 risky（微信明确判违规）不放行，报回 riskyLeft', r.status === 200 && r.body.updated === 0 && r.body.riskyLeft === 1, JSON.stringify(r.body));
r = await call(adminApi, { query: { view: 'pending' }, headers: ADMIN });
check('放行的那条离开队列，risky 的还在', !(r.body.items || []).some((x) => x.id === PR) && (r.body.items || []).some((x) => x.id === PK));

// ───────────────────────────────────────────────────────────────────────────────
section('social-14：心心名单翻页（复核补）');
{
  const likersApi = (await import(u('/api/posts/likers.js'))).default;
  const PL = (await one(
    `INSERT INTO pet_posts (pet_id, owner_id, text, images, tags, text_ok, moderation_status, visibility, source)
     VALUES ('pa', $1, '点心心', '[]'::jsonb, '[]'::jsonb, true, 'pass', 'public', 'user') RETURNING id`, [OWNER])).id;
  // 25 个人点心心：第 20、21、22 个落在同一毫秒、微秒不同（.123456 / .123400 / .123100），正好压在第一页的边界上。
  const ids = [];
  for (let i = 0; i < 25; i++) ids.push('00000000-0000-4000-8000-1' + String(i).padStart(11, '0'));
  await db.query(`INSERT INTO users (id) SELECT unnest($1::uuid[])`, [ids]);
  for (let i = 0; i < 25; i++) {
    let at;
    if (i < 19) at = `2026-09-10T10:00:${String(59 - i).padStart(2, '0')}.000000Z`;
    else if (i === 19) at = '2026-09-10T09:00:00.123456Z';
    else if (i === 20) at = '2026-09-10T09:00:00.123400Z';
    else if (i === 21) at = '2026-09-10T09:00:00.123100Z';
    else at = `2026-09-10T08:00:${String(59 - i).padStart(2, '0')}.000000Z`;
    await db.query('INSERT INTO post_likes (post_id, user_id, created_at) VALUES ($1, $2, $3::timestamptz)', [PL, ids[i], at]);
  }
  const seen = [];
  let before = '';
  let pages = 0;
  let firstCursor = '';
  do {
    r = await call(likersApi, { query: before ? { postId: PL, before } : { postId: PL }, headers: asOwner });
    if (r.status !== 200) break;
    (r.body.items || []).forEach((x) => seen.push(x.likedAt));
    if (!firstCursor) firstCursor = r.body.nextCursor || '';
    before = r.body.nextCursor || '';
    pages += 1;
  } while (before && pages < 5);
  check('心心名单：接口正常', r.status === 200, JSON.stringify(r.body).slice(0, 200));
  check('心心名单：游标带 6 位小数（微秒）', /\.\d{6}Z~/.test(firstCursor), firstCursor);
  check('🔴 心心名单：同一毫秒压在页边界的几个人一个不漏（共 25）', seen.length === 25, 'got ' + seen.length);
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全过');
process.exit(fails ? 1 : 0);
