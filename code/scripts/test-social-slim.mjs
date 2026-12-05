/**
 *   L1 开关关着：和以前一样——能关注、canFollow=true、公开接口 socialSlim=false、帖子详情不带 canInteract
 *   L2 开关开着：关注按钮不给（关注接口 / 公开接口 canFollow=false），POST 关注 403 social_slim，取关照常
 *   L3 开关开着：公开接口带 socialSlim=true（访客页靠它藏「已关注 / N 个朋友关注 TA」）
 *   L4 开关开着：帖子详情路人 canInteract=false；主人、家人不受影响
 *   L5 开关开着：/api/me 带 socialSlim=true（前端藏广场 / 附近 / 名片夹 / 公开到广场）
 *   N1–N3 开关关着：附近照旧——存位置落库、列表里看得到同网格的宠物、设置读回已开启
 *   N4–N8 开关开着：附近整个关掉——列表空 + closed（不报错）、存位置不收不落库、设置读回已关闭、
 *         点「开启」不收、点「关闭」照做并清掉本人位置、/api/me nearbyEnabled=false
 *   C1 一次性清理（lib/nearby-cleanup.js）：先数、清、再数是 0（脚本默认只数，--yes 才清；这里直接测函数）
 *   R1 退回 v116 前的准备（lib/rollback-family-posts.js）：「家人」帖数得出、改成仅作者、别的档不动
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
const followApi = (await import(pathToFileURL(ROOT + '/api/pet/follow.js').href)).default;
const publicApi = (await import(pathToFileURL(ROOT + '/api/pet/public.js').href)).default;
const meApi = (await import(pathToFileURL(ROOT + '/api/me/index.js').href)).default;
const nearbyApi = (await import(pathToFileURL(ROOT + '/api/nearby/index.js').href)).default;
const NC = await import(pathToFileURL(ROOT + '/lib/nearby-cleanup.js').href);
const RB = await import(pathToFileURL(ROOT + '/lib/rollback-family-posts.js').href);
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
  O: ['f1000000-0000-4000-8000-000000000001', 'oSlimOwnerAbCdEfGhIj01'],
  M: ['f1000000-0000-4000-8000-000000000002', 'oSlimMemberAbCdEfGhI02'],
  S: ['f1000000-0000-4000-8000-000000000003', 'oSlimStrangerAbCdEfG03'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('sl1', $1, '豆丁丁', 'dog', 'ready', '/storage/pets/sl1/a.png')`, [P.O[0]]);
await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('sl1', $1, '妈妈', 1, 'link')`, [P.M[0]]);
const H = (w) => ({ 'x-wx-openid': P[w][1] });
const pub = await call(postsApi, { method: 'POST', headers: H('O'), body: { petId: 'sl1', text: '公开的一条', visibility: 'public', agreePublic: true } });
const postId = pub.body && pub.body.post && pub.body.post.id;
check('准备：主人发了一条公开的', !!postId, JSON.stringify(pub.body).slice(0, 200));

const rel = async (w) => (await call(followApi, { headers: H(w), query: { petId: 'sl1' } })).body;
const follow = (w, on) => call(followApi, { method: 'POST', headers: H(w), body: { petId: 'sl1', following: on } });
const pubPet = (w) => call(publicApi, { headers: w ? H(w) : {}, query: { petId: 'sl1' } });
const detail = (w) => call(detailApi, { headers: H(w), query: { id: postId } });

// L1 开关关着
let r = await rel('S');
check('L1 关着：路人 canFollow=true', r && r.relationship && r.relationship.canFollow === true, JSON.stringify(r && r.relationship));
let f = await follow('S', true);
check('L1 关着：能关注', f.status === 200 && f.body.relationship.isFollowing === true, String(f.status));
let pp = await pubPet('S');
check('L1 关着：公开接口 socialSlim=false、canFollow=true', pp.status === 200 && pp.body.socialSlim === false && pp.body.relationship.canFollow === true, JSON.stringify({ s: pp.body.socialSlim, r: pp.body.relationship }));
let d = await detail('S');
check('L1 关着：帖子详情不带 canInteract', d.status === 200 && d.body.post.canInteract === undefined);

// N1–N3 附近（开关关着）
const GH = 'wtw3s';
const nb = (w, { method = 'GET', action = '', body } = {}) => call(nearbyApi, { method, headers: H(w), query: action ? { action } : {}, body });
const locOf = async (w) => (await db.query('SELECT location_geohash FROM users WHERE id = $1', [P[w][0]])).rows[0].location_geohash;
let nr = await nb('O', { method: 'POST', action: 'location', body: { geohash: GH, label: '上海' } });
check('N1 关着：存位置落库', nr.status === 200 && nr.body.ok === true && (await locOf('O')) === GH, JSON.stringify(nr.body));
await nb('S', { method: 'POST', action: 'location', body: { geohash: GH } });
nr = await nb('S');
check('N2 关着：同网格的路人列表里看得到 TA', nr.status === 200 && (nr.body.items || []).some((i) => i.petId === 'sl1') && !nr.body.closed, JSON.stringify(nr.body).slice(0, 200));
nr = await nb('O', { action: 'settings' });
check('N3 关着：设置读回已开启、有位置', nr.body.enabled === true && nr.body.hasLocation === true && !nr.body.closed);

process.env.SOCIAL_SLIM = '1';

// L2
r = await rel('S');
check('L2 开着：路人 canFollow=false', r.relationship.canFollow === false, JSON.stringify(r.relationship));
f = await follow('M', true);
check('L2 开着：POST 关注 → 403 social_slim', f.status === 403 && f.body.code === 'social_slim', JSON.stringify(f));
f = await follow('S', false);
check('L2 开着：取关照常（能清掉旧关系）', f.status === 200 && f.body.relationship.isFollowing === false, JSON.stringify(f.body && f.body.relationship));

// L3
pp = await pubPet('S');
check('L3 开着：公开接口 socialSlim=true、canFollow=false', pp.body.socialSlim === true && pp.body.relationship.canFollow === false, JSON.stringify({ s: pp.body.socialSlim, r: pp.body.relationship }));

// L4
d = await detail('S');
check('L4 开着：路人看帖子详情 canInteract=false', d.status === 200 && d.body.post.canInteract === false, JSON.stringify(d.body && d.body.post && d.body.post.canInteract));
d = await detail('M');
check('L4 开着：家人照常能互动', d.status === 200 && d.body.post.canInteract === undefined);
d = await detail('O');
check('L4 开着：主人照常能互动', d.status === 200 && d.body.post.canInteract === undefined);

// N4–N8 附近（开关开着）
nr = await nb('S');
check('N4 开着：列表空 + closed、不报错、不引着去定位', nr.status === 200 && Array.isArray(nr.body.items) && nr.body.items.length === 0 && nr.body.closed === true && nr.body.needLocation === false, JSON.stringify(nr.body));
nr = await nb('M', { method: 'POST', action: 'location', body: { geohash: GH, label: '上海' } });
check('N5 开着：存位置不收、不落库', nr.status === 200 && nr.body.ok === false && nr.body.closed === true && (await locOf('M')) === null, JSON.stringify(nr.body));
nr = await nb('O', { action: 'settings' });
check('N6 开着：设置读回已关闭（还如实说存着位置）', nr.body.enabled === false && nr.body.closed === true && nr.body.hasLocation === true, JSON.stringify(nr.body));
await db.query('UPDATE users SET nearby_enabled = false WHERE id = $1', [P.M[0]]); // 列默认 true，先关上，才看得出「开启」收没收
nr = await nb('M', { method: 'POST', action: 'settings', body: { enabled: true } });
const mOn = (await db.query('SELECT nearby_enabled FROM users WHERE id = $1', [P.M[0]])).rows[0].nearby_enabled;
check('N7 开着：点「开启」不收', nr.status === 200 && nr.body.enabled === false && nr.body.closed === true && mOn !== true, JSON.stringify({ b: nr.body, mOn }));
nr = await nb('O', { method: 'POST', action: 'settings', body: { enabled: false } });
check('N7 开着：点「关闭」照做、清掉本人的位置', nr.status === 200 && (await locOf('O')) === null);
check('N7 开着：别人存的位置没被顺手清（那要她点头，走一次性清理）', (await locOf('S')) === GH);

// L5
const me = await call(meApi, { headers: H('O') });
check('L5 开着：/api/me 带 socialSlim=true', me.status === 200 && me.body.socialSlim === true, String(me.status) + ' ' + JSON.stringify(me.body && me.body.socialSlim));
check('N8 开着：/api/me nearbyEnabled=false', me.body.nearbyEnabled === false);
delete process.env.SOCIAL_SLIM;
const me2 = await call(meApi, { headers: H('O') });
check('L5 关着：/api/me socialSlim=false', me2.status === 200 && me2.body.socialSlim === false);

// C1 一次性清理（默认不会跑；这里直接测函数）
const c0 = await NC.countNearbyLocations();
check('C1 先数：还存着位置的 1 人（路人那条）', c0.withLocation === 1, JSON.stringify(c0));
const cl = await NC.clearNearbyLocations();
const c1 = await NC.countNearbyLocations();
check('C1 清掉 1 人、再数是 0；用户本身还在', cl.cleared === 1 && c1.withLocation === 0 && (await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n >= 3, JSON.stringify({ cl, c1 }));

// R1 退回准备
const fam = await call(postsApi, { method: 'POST', headers: H('M'), body: { petId: 'sl1', text: '妈妈的家人帖', visibility: 'family' } });
const r0 = await RB.countFamilyPosts();
check('R1 数得出「家人」帖', fam.status === 200 && r0.family === 1, JSON.stringify(r0));
const rh = await RB.hideFamilyPosts();
const vis = (await db.query('SELECT visibility, private_reason FROM pet_posts WHERE id = $1', [fam.body.post.id])).rows[0];
const pubVis = (await db.query('SELECT visibility FROM pet_posts WHERE id = $1', [postId])).rows[0].visibility;
check('R1 改成仅作者（private + user）、再数是 0', rh.hidden === 1 && vis.visibility === 'private' && vis.private_reason === 'user' && (await RB.countFamilyPosts()).family === 0, JSON.stringify(vis));
check('R1 别的档不动（那条公开的还是公开）', pubVis === 'public');

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
