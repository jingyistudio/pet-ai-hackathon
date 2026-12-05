/**
 *
 * 跑法：node scripts/test-tag-landing-fastjump-1111.mjs   （需要 @electric-sql/pglite；没装会自动跳过）
 * 用 pglite 跑真实 ensureSchema + 真实接口文件（api/tag/landing.js、api/pet/public.js、api/tag/index.js）；微信接口一律假的、只记账。
 *
 *   L  落地页：已绑 → 302 到访客页（path / 三个参数对）；没绑 / 废牌 / 挂失 / 找不到 / 微信里打开 → 跟原来一字不差；
 *      跳访客页的链接生成失败 → 退回领取页；缓存键带宠物，绑定变了不跳错页；每次记一条只有 tagId + 路线的事件。
 *   N  访客页接口补记「有人扫了 TA」：对的牌 + 登录 + 不是主人 → 记一条、主人收到；同一次扫牌（老路线领取页已记）不重复；
 *      同一天再来不重复提醒；主人自己 / 牌不对 / 没登录 → 都不记。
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
await db.exec("ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'");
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
delete process.env.WECHAT_URL_LINK_ENV_VERSION;

// 假微信：订阅消息只记账；generate_urllink 记下请求体、回一条假链接（failVisitor=true 时跳访客页那条回错）
const pushes = [];
const mints = [];
let failVisitor = false;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('api.weixin.qq.com') || u.includes('api.mch.weixin.qq.com')) {
    if (u.includes('subscribe/send')) { try { pushes.push(JSON.parse(opts.body)); } catch { pushes.push({}); } }
    if (u.includes('wxa/generate_urllink')) {
      const b = JSON.parse(opts.body);
      mints.push({ raw: opts.body, ...b });
      if (failVisitor && b.path === 'pages/visitor/visitor') return new Response(JSON.stringify({ errcode: 40165, errmsg: 'invalid weapp pagepath' }), { status: 200 });
      return new Response(JSON.stringify({ errcode: 0, url_link: 'https://wxaurl.cn/fake' + mints.length }), { status: 200 });
    }
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error('测试里不许出网：' + u.slice(0, 60));
};

const imp = async (p) => import(pathToFileURL(ROOT + p).href);
function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      writeHead(c, h) { this.statusCode = c; Object.assign(this._h, h || {}); return this; },
      json(d) { resolve({ status: this.statusCode, body: d, headers: this._h }); return this; },
      end(t) { resolve({ status: this.statusCode, body: t == null ? null : String(t), headers: this._h }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 人：主人 O、路人 S、另一个路人 M
const P = {
  O: ['b0000000-0000-4000-8000-000000000001', 'oLandOwnerAbCdEfGhIj01'],
  S: ['b0000000-0000-4000-8000-000000000002', 'oLandStrangerAbCdEf02'],
  M: ['b0000000-0000-4000-8000-000000000003', 'oLandSecondAbCdEfGh03'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
const H = (w) => ({ 'x-wx-openid': P[w][1] });
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('dogA', $1, '豆豆', 'dog', 'ready', '{}')`, [P.O[0]]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('dogB', $1, '五仁', 'cat', 'ready', '{}')`, [P.O[0]]);
const tagRow = (id, status, petId, ownerId) => db.query(
  `INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ($1, $2, $3, $4, CASE WHEN $2 = 'bound' THEN now() ELSE NULL END)`,
  [id, status, petId, ownerId]);

const landing = (await imp('/api/tag/landing.js')).default;
const IPHONE = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1' };
const OLD_CLAIM_BODY = (tag) => JSON.stringify({ path: 'pages/claim/claim', query: `token=${encodeURIComponent(tag)}&from=tagqr`, env_version: 'release', is_expire: true, expire_type: 1, expire_interval: 1 });
const routes = async (tag) => (await db.query(`SELECT payload FROM events WHERE event_name = 'tag_landing_route' AND payload->>'tagId' = $1 ORDER BY created_at, id`, [tag])).rows.map((r) => r.payload);

// ═══════════════ L 落地页 ═══════════════
section('L 落地页');
{
  await tagRow('TAG-BOUND-A', 'bound', 'dogA', P.O[0]);
  const n0 = mints.length;
  const r = await call(landing, { query: { tagId: 'TAG-BOUND-A' }, headers: IPHONE });
  const mt = mints[n0] || {};
  const q = new URLSearchParams(mt.query || '');
  check('L1 已绑的牌 → 302 到生成的链接', r.status === 302 && /^https:\/\/wxaurl\.cn\/fake/.test(r.headers.Location || ''), JSON.stringify({ s: r.status, loc: r.headers.Location }));
  check('L1 生成请求的 path 是访客页', mt.path === 'pages/visitor/visitor', mt.path);
  check('L1 query 三个参数都在、跟领取页 _goBound 拼的一样（petId / from=nfc / tag）',
    q.get('petId') === 'dogA' && q.get('from') === 'nfc' && q.get('tag') === 'TAG-BOUND-A' && mt.query === 'petId=dogA&from=nfc&tag=TAG-BOUND-A', mt.query);
  check('L1 其余参数照旧（release、一天有效）', mt.env_version === 'release' && mt.is_expire === true && mt.expire_type === 1 && mt.expire_interval === 1);
  // 领取页 _goBound 的真源码拼法（1.4.2 = 当前 miniprogram/pages/claim/claim.js）：照它拼一条，比对一字不差
  const claimSrc = readFileSync(ROOT + '/miniprogram/pages/claim/claim.js', 'utf8');
  check('L1 小程序领取页 _goBound 拼法没变（petId= / &from=nfc / &tag=）',
    /_goBound\(petId\)\s*\{[\s\S]{0,200}'&tag='\s*\+\s*encodeURIComponent\(this\.data\.token\)[\s\S]{0,200}'\/pages\/visitor\/visitor\?petId='\s*\+\s*encodeURIComponent\(petId\)\s*\+\s*'&from=nfc'\s*\+\s*tag/.test(claimSrc));

  await tagRow('TAG-UNBOUND', 'unbound', null, null);
  let k = mints.length;
  const ru = await call(landing, { query: { tagId: 'TAG-UNBOUND' }, headers: IPHONE });
  check('L2 没绑的牌 → 照旧领取页，生成请求一字不差', ru.status === 302 && mints[k] && mints[k].raw === OLD_CLAIM_BODY('TAG-UNBOUND'), mints[k] && mints[k].raw);

  await tagRow('TAG-ORPHAN', 'bound', null, P.O[0]);
  k = mints.length;
  const ro = await call(landing, { query: { tagId: 'TAG-ORPHAN' }, headers: IPHONE });
  check('L3 废牌（绑着但宠物没了）→ 照旧领取页，一字不差', ro.status === 302 && mints[k] && mints[k].raw === OLD_CLAIM_BODY('TAG-ORPHAN'));

  await tagRow('TAG-LOST', 'lost', null, P.O[0]);
  k = mints.length;
  const rl = await call(landing, { query: { tagId: 'TAG-LOST' }, headers: IPHONE });
  check('L4 挂失的牌 → 照旧领取页（领取页显示「已停用」），一字不差', rl.status === 302 && mints[k] && mints[k].raw === OLD_CLAIM_BODY('TAG-LOST'));

  k = mints.length;
  const rn = await call(landing, { query: { tagId: 'NO-SUCH-TAG' }, headers: IPHONE });
  check('L5 找不到的牌 → 404 原文案、不生成链接', rn.status === 404 && /这张牌没找到，换一张再试/.test(rn.body || '') && mints.length === k);

  k = mints.length;
  const rw = await call(landing, { query: { tagId: 'TAG-BOUND-A' }, headers: { 'user-agent': 'Mozilla/5.0 (iPhone) MicroMessenger/8.0.50' } });
  check('L6 在微信里打开 → 文案不变、不生成链接', rw.status === 200 && (rw.body || '').includes('用手机自带的<strong>相机</strong>对准这块牌上的码<br>就能打开 TA 的名片') && mints.length === k);

  // 跳访客页的链接生成失败 → 退回领取页
  await tagRow('TAG-BOUND-FAIL', 'bound', 'dogB', P.O[0]);
  failVisitor = true;
  k = mints.length;
  const rf = await call(landing, { query: { tagId: 'TAG-BOUND-FAIL' }, headers: IPHONE });
  failVisitor = false;
  check('L7 访客页链接生成失败 → 退回领取页 302（先试了访客页、再生成领取页那条，一字不差）',
    rf.status === 302 && mints[k] && mints[k].path === 'pages/visitor/visitor' && mints[k + 1] && mints[k + 1].raw === OLD_CLAIM_BODY('TAG-BOUND-FAIL'), JSON.stringify(mints.slice(k).map((x) => x.path)));

  // 缓存：绑定变化后不跳错页
  await tagRow('TAG-CACHE', 'bound', 'dogA', P.O[0]);
  k = mints.length;
  const c1 = await call(landing, { query: { tagId: 'TAG-CACHE' }, headers: IPHONE });
  const c2 = await call(landing, { query: { tagId: 'TAG-CACHE' }, headers: IPHONE });
  check('L8 同一块牌 10 分钟内再扫 → 用缓存、不再生成', c1.headers.Location === c2.headers.Location && mints.length === k + 1);
  await db.query(`UPDATE pet_tags SET status = 'unbound', pet_id = NULL, last_owner_id = owner_id WHERE tag_id = 'TAG-CACHE'`);
  const c3 = await call(landing, { query: { tagId: 'TAG-CACHE' }, headers: IPHONE });
  check('L8 解绑以后马上扫 → 去领取页（不拿缓存里那条访客页链接）', c3.status === 302 && c3.headers.Location !== c1.headers.Location && mints[mints.length - 1].path === 'pages/claim/claim');
  await db.query(`UPDATE pet_tags SET status = 'bound', pet_id = 'dogB', bound_at = now() WHERE tag_id = 'TAG-CACHE'`);
  const c4 = await call(landing, { query: { tagId: 'TAG-CACHE' }, headers: IPHONE });
  const last = mints[mints.length - 1];
  check('L8 换绑到另一只以后马上扫 → 跳新那只的访客页', c4.status === 302 && last.path === 'pages/visitor/visitor' && new URLSearchParams(last.query).get('petId') === 'dogB');

  await sleep(200);
  const rA = await routes('TAG-BOUND-A'); const rU = await routes('TAG-UNBOUND'); const rF = await routes('TAG-BOUND-FAIL');
  check('L9 记了走哪条路：已绑 visitor / 没绑 claim / 生成失败 claim_fallback',
    rA[0] && rA[0].route === 'visitor' && rU[0] && rU[0].route === 'claim' && rF[0] && rF[0].route === 'claim_fallback', JSON.stringify([rA, rU, rF]));
  const anyPersonal = (await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_landing_route' AND (user_id IS NOT NULL OR pet_id IS NOT NULL)`)).rows[0].n;
  check('L9 这条事件不带任何个人信息（没有看的人、没有宠物，只有 tagId + 路线）',
    anyPersonal === 0 && Object.keys(rA[0] || {}).sort().join(',') === 'route,tagId');
}

// ═══════════════ N 访客页接口补记「有人扫了 TA」═══════════════
section('N 访客页接口补记「有人扫了 TA」');
{
  const pub = (await imp('/api/pet/public.js')).default;
  const tagApi = (await imp('/api/tag/index.js')).default;
  const rows = async (who) => Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_scan_server' AND user_id = $1`, [P[who][0]])).rows[0].n);
  const notes = async () => Number((await db.query(`SELECT COALESCE(SUM(agg_count), 0)::int AS n FROM social_notifications WHERE type = 'tag_scan' AND target_owner_id = $1`, [P.O[0]])).rows[0].n);
  await tagRow('TAG-N-A', 'bound', 'dogA', P.O[0]);
  await tagRow('TAG-N-B', 'bound', 'dogB', P.O[0]);
  pushes.length = 0;

  const r1 = await call(pub, { headers: H('S'), query: { petId: 'dogA', tag: 'TAG-N-A' } });
  await sleep(400);
  check('N1 路人带对的牌打开访客页 → 照常 200、拿到拨号入口所需的 viaTag 结果不受影响', r1.status === 200 && r1.body && r1.body.name === '豆豆', JSON.stringify(r1.body && r1.body.error));
  check('N1 记了一条「有人扫了 TA」+ 主人问候里 +1 + 推了一条微信', (await rows('S')) === 1 && (await notes()) === 1 && pushes.length === 1 && pushes[0].touser === P.O[1], `rows=${await rows('S')} notes=${await notes()} pushes=${pushes.length}`);

  await call(pub, { headers: H('S'), query: { petId: 'dogA', tag: 'TAG-N-A' } });
  await sleep(300);
  check('N2 同一个人马上又打开一次（同一次扫牌）→ 不多记、不多提醒', (await rows('S')) === 1 && (await notes()) === 1 && pushes.length === 1);

  await db.query(`UPDATE events SET created_at = created_at - interval '10 minutes' WHERE event_name = 'tag_scan_server' AND user_id = $1`, [P.S[0]]);
  await call(pub, { headers: H('S'), query: { petId: 'dogA', tag: 'TAG-N-A' } });
  await sleep(300);
  check('N3 同一个人同一天过一阵再扫 → 算一次新扫牌（跟 GET /api/tag 一样多一条事件），但不再提醒主人', (await rows('S')) === 2 && (await notes()) === 1 && pushes.length === 1, `rows=${await rows('S')} notes=${await notes()}`);

  const before = await notes();
  const ro = await call(pub, { headers: H('O'), query: { petId: 'dogA', tag: 'TAG-N-A' } });
  await sleep(300);
  check('N4 主人自己看 → 不记', ro.status === 200 && (await rows('O')) === 0 && (await notes()) === before);

  await call(pub, { headers: H('M'), query: { petId: 'dogA', tag: 'TAG-N-B' } });
  await sleep(300);
  check('N5 牌不对（TAG-N-B 绑的是另一只）→ 不记', (await rows('M')) === 0 && (await notes()) === before);

  const totalAnon0 = Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_scan_server'`)).rows[0].n);
  await call(pub, { query: { petId: 'dogA', tag: 'TAG-N-A' } });
  await sleep(300);
  const totalAnon1 = Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_scan_server'`)).rows[0].n);
  check('N6 没登录 → 不记', totalAnon1 === totalAnon0 && (await notes()) === before);

  await call(pub, { headers: H('M'), query: { petId: 'dogA' } });
  await sleep(300);
  check('N7 不带牌（普通分享链接打开）→ 不记', (await rows('M')) === 0);

  // 老路线：领取页 GET /api/tag（已经记了一次）→ 马上访客页带牌拉资料 → 全程只记一次、只提醒一次
  const rt = await call(tagApi, { headers: H('M'), query: { tag: 'TAG-N-A' } });
  await sleep(400);
  const afterTag = { rows: await rows('M'), notes: await notes() };
  await call(pub, { headers: H('M'), query: { petId: 'dogA', tag: 'TAG-N-A' } });
  await sleep(400);
  check('N8 老路线（领取页 → 访客页）：GET /api/tag 照旧回 bound、记一条、问候 +1', rt.status === 200 && rt.body.state === 'bound' && afterTag.rows === 1 && afterTag.notes === before + 1, JSON.stringify(afterTag));
  check('N8 老路线：访客页那一下不重复记、不重复提醒（事件仍 1 条、问候仍 +1）', (await rows('M')) === 1 && (await notes()) === before + 1, `rows=${await rows('M')} notes=${await notes()}`);
  check('N8 主人微信 30 分钟内同一只只推一条（老规矩不变）', pushes.length === 1);

  // nfcToken（主人自己的 NFC 分享卡）这套凭据：这次不管，不记
  const { rows: nt } = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'nfc_tokens'`);
  if (nt.length) {
    try { await db.query(`INSERT INTO nfc_tokens (token, pet_id) VALUES ('NFC-TOK-1', 'dogB')`); } catch (e) { /* 表结构不一样就跳过这一条 */ }
    const k0 = Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_scan_server'`)).rows[0].n);
    await call(pub, { headers: H('S'), query: { nfcToken: 'NFC-TOK-1' } });
    await sleep(300);
    const k1 = Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_scan_server'`)).rows[0].n);
    check('N9 NFC 分享卡（nfcToken）打开 → 这次不动，不记', k1 === k0);
  }
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
