/**
 *   P1 主人发一条「家人」档，同时是豆丁丁和咪咪的：pet_id＝排第一的豆丁丁，also_pet_ids＝[咪咪]
 *   P2 不是自己的宝贝（别人家的）塞进来会被悄悄丢掉，不报错
 *   P3 只一起养咪咪的家人（爸爸）：咪咪的日常列表里有这条；豆丁丁的列表里没有（他不是豆丁丁的家人）
 *   P4 爸爸打开这条详情看得到、能点心心（家人那档：任意一只的家人都算）
 *   P5 路人：两只的列表里都没有、详情 404
 *   P6 老前端不带 alsoPetIds：和以前一样只属于一只（also_pet_ids 空）
 *   P7 问候：咪咪的家人（爸爸）也收到一条「家里人发了日常」，主人自己不收
 * 🔴 不连线上库、不真调微信：fetch 换成假货（文字审核一律 pass）。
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
delete process.env.ARK_API_KEY;
delete process.env.PET_REPLY_ENABLED;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('weixin.qq.com')) {
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', result: { suggest: 'pass', label: 100 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(url, opts);
};
const postsApi = (await import(pathToFileURL(ROOT + '/api/posts/index.js').href)).default;
const detailApi = (await import(pathToFileURL(ROOT + '/api/posts/detail.js').href)).default;
const likeApi = (await import(pathToFileURL(ROOT + '/api/posts/like.js').href)).default;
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
  O: ['f2000000-0000-4000-8000-000000000001', 'oMultiOwnerAbCdEfGh01'],
  D: ['f2000000-0000-4000-8000-000000000002', 'oMultiDadAbCdEfGhIj02'],
  S: ['f2000000-0000-4000-8000-000000000003', 'oMultiStrangerAbCdE03'],
  X: ['f2000000-0000-4000-8000-000000000004', 'oMultiOtherAbCdEfGh04'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('mp_ddd', $1, '豆丁丁', 'dog', 'ready', '/storage/pets/a.png')`, [P.O[0]]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('mp_mimi', $1, '咪咪', 'cat', 'ready', '/storage/pets/b.png')`, [P.O[0]]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('mp_other', $1, '别人家', 'cat', 'ready', '/storage/pets/c.png')`, [P.X[0]]);
// 爸爸只一起养咪咪
await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('mp_mimi', $1, '爸爸', 1, 'link')`, [P.D[0]]);
const H = (w) => ({ 'x-wx-openid': P[w][1] });
const ids = (r) => ((r && r.body && r.body.items) || []).map((x) => x.id);

// P1 / P2
const r1 = await call(postsApi, { method: 'POST', headers: H('O'), body: { petId: 'mp_ddd', alsoPetIds: ['mp_mimi', 'mp_other', 'mp_ddd'], text: '两个一起晒太阳', visibility: 'family' } });
const postId = r1.body && r1.body.post && r1.body.post.id;
check('P1 发出去了', r1.status === 200 && !!postId, JSON.stringify(r1.body).slice(0, 200));
const row = (await db.query('SELECT pet_id, also_pet_ids FROM pet_posts WHERE id = $1', [postId])).rows[0];
check('P1 pet_id＝排第一的豆丁丁、also＝[咪咪]', row && row.pet_id === 'mp_ddd' && JSON.stringify(row.also_pet_ids) === '["mp_mimi"]', JSON.stringify(row));
check('P2 别人家的宝贝、重复的那只都被悄悄丢掉', row && row.also_pet_ids.indexOf('mp_other') < 0);

// P3
const dadMimi = await call(postsApi, { headers: H('D'), query: { petId: 'mp_mimi' } });
check('P3 爸爸看咪咪的日常：有这条', ids(dadMimi).includes(postId), JSON.stringify(ids(dadMimi)));
const v = (dadMimi.body.items || []).find((x) => x.id === postId);
check('P3 回包带 alsoPetIds（前端在右上角多标一只）', v && Array.isArray(v.alsoPetIds) && v.alsoPetIds[0] === 'mp_mimi' && v.petId === 'mp_ddd', JSON.stringify(v && { p: v.petId, a: v.alsoPetIds }));
const dadDdd = await call(postsApi, { headers: H('D'), query: { petId: 'mp_ddd' } });
check('P3 爸爸看豆丁丁的列表：没有（他不是豆丁丁的家人）', !ids(dadDdd).includes(postId), JSON.stringify(ids(dadDdd)));
const ownerMimi = await call(postsApi, { headers: H('O'), query: { petId: 'mp_mimi' } });
check('P3 主人看咪咪的日常也有这条', ids(ownerMimi).includes(postId));

// P4
const det = await call(detailApi, { headers: H('D'), query: { id: postId } });
check('P4 爸爸打开详情看得到', det.status === 200 && det.body && det.body.post && det.body.post.id === postId, String(det.status) + ' ' + JSON.stringify(det.body).slice(0, 160));
const lk = await call(likeApi, { method: 'POST', headers: H('D'), body: { postId, on: true } });
check('P4 爸爸能点心心', lk.status === 200, String(lk.status) + ' ' + JSON.stringify(lk.body).slice(0, 160));

// P5
const sMimi = await call(postsApi, { headers: H('S'), query: { petId: 'mp_mimi' } });
const sDdd = await call(postsApi, { headers: H('S'), query: { petId: 'mp_ddd' } });
check('P5 路人：两只的列表里都没有这条「家人」档', !ids(sMimi).includes(postId) && !ids(sDdd).includes(postId));
const sDet = await call(detailApi, { headers: H('S'), query: { id: postId } });
check('P5 路人：详情打不开', sDet.status !== 200 || !(sDet.body && sDet.body.post), String(sDet.status));
const sLk = await call(likeApi, { method: 'POST', headers: H('S'), body: { postId, on: true } });
check('P5 路人：点不了心心', sLk.status !== 200, String(sLk.status));

// P6
const r6 = await call(postsApi, { method: 'POST', headers: H('O'), body: { petId: 'mp_ddd', text: '老前端发的', visibility: 'family' } });
const row6 = (await db.query('SELECT also_pet_ids FROM pet_posts WHERE id = $1', [r6.body.post.id])).rows[0];
check('P6 老前端不带 alsoPetIds：also 为空', row6 && Array.isArray(row6.also_pet_ids) && row6.also_pet_ids.length === 0, JSON.stringify(row6));
const dadMimi2 = await call(postsApi, { headers: H('D'), query: { petId: 'mp_mimi' } });
check('P6 那条只属于豆丁丁：咪咪的列表里没有', !ids(dadMimi2).includes(r6.body.post.id));

// P7
const notes = (await db.query(`SELECT target_owner_id, target_pet_id FROM social_notifications WHERE type = 'family_post' AND subject_id = $1`, [String(postId)])).rows;
check('P7 爸爸收到一条（记在咪咪名下）', notes.some((n) => String(n.target_owner_id) === P.D[0] && n.target_pet_id === 'mp_mimi'), JSON.stringify(notes));
check('P7 主人自己发的，自己不收', !notes.some((n) => String(n.target_owner_id) === P.O[0]));

// P8 爸爸自己也养了一只；他一起养咪咪。发「所有人」档时挂不上咪咪（不能借多选把帖子公开到别人家宝贝的页上），发「家人」档可以
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('mp_dad', $1, '旺财', 'dog', 'ready', '/storage/pets/d.png')`, [P.D[0]]);
const r8a = await call(postsApi, { method: 'POST', headers: H('D'), body: { petId: 'mp_dad', alsoPetIds: ['mp_mimi'], text: '公开的', visibility: 'public', agreePublic: true } });
const row8a = (await db.query('SELECT also_pet_ids FROM pet_posts WHERE id = $1', [r8a.body.post.id])).rows[0];
check('P8 家人发「所有人」档：别人家那只挂不上', row8a && row8a.also_pet_ids.length === 0, JSON.stringify(row8a));
const r8b = await call(postsApi, { method: 'POST', headers: H('D'), body: { petId: 'mp_dad', alsoPetIds: ['mp_mimi'], text: '家里看的', visibility: 'family' } });
const row8b = (await db.query('SELECT also_pet_ids FROM pet_posts WHERE id = $1', [r8b.body.post.id])).rows[0];
check('P8 家人发「家人」档：挂得上', row8b && JSON.stringify(row8b.also_pet_ids) === '["mp_mimi"]', JSON.stringify(row8b));
const oMimi = await call(postsApi, { headers: H('O'), query: { petId: 'mp_mimi' } });
check('P8 主人在咪咪的日常里看得到爸爸那条「家人」档', ids(oMimi).includes(r8b.body.post.id));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
