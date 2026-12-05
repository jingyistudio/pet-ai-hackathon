/**
 * 「我帮看的」点进去打得开 + 小助手用量表不存原文钥匙 + 「不带 AI 近况」存得住（2026-09-19 · L6-care · 后端）
 *
 * 跑法：node scripts/test-care-watch-0919.mjs   （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * pglite 跑真实 ensureSchema + 真实接口文件：api/pet/watch.js · api/me/index.js · api/pet/boarding.js · api/pet/boarding-assistant.js，
 *   真实 lib/boarding.js 发卡。出网只接住两处：api.weixin.qq.com（内容安全）、豆包。🔴 不连线上库。
 *
 *   ① care-1：新卡 → 朋友放进「我帮看的」→ /api/me 回来的 token 是原文（不是 'h1_' 摘要），拿它能打开卡、能问小助手
 *   ② care-1：老卡（库里还是原文、没升级）→ 直接在货架里 → 回原文、打得开；朋友放进货架时顺手升级了的老卡也一样
 *   ③ care-1：只剩摘要、没有密文的一行 / 密文坏了的一行 → 这一行不显示，/api/me 照样 200、别的照常
 *   ④ care-1：摘要本身绝不能当钥匙开门
 *   ⑤ care-6：小助手「今天问了几次」按卡的摘要记，不存原文；注销时按 boarding_tokens.token 删得掉；
 *      新容器起来清掉还存着原文的旧行（含恰好以 h1 开头的原文），摘要行不动
 *   ⑥ care-4：cleanBoarding 收 recapOff 布尔值；选了「不带」连近况原文也不存；没传就不带这个键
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

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-me-boarding-out）——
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
delete process.env.ADMIN_OPENIDS;
delete process.env.WECHAT_APP_SECRET;
delete process.env.WX_APP_SECRET;

// —— 假出网：内容安全一律放行；豆包回一句固定的 ——
const realFetch = globalThis.fetch;
const jsonRes = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const s = String(url);
  if (s.indexOf('api.weixin.qq.com') >= 0) {
    if (new URL(s).pathname === '/wxa/msg_sec_check') return jsonRes({ errcode: 0, errmsg: 'ok', result: { suggest: 'pass', label: 100 } });
    return jsonRes({ errcode: 0, errmsg: 'ok' });
  }
  if (s.indexOf('/chat/completions') >= 0) return jsonRes({ choices: [{ message: { content: '{"reply":"早晚各一顿就好","urgent":false}' } }] });
  return realFetch(url, opts);
};

const imp = async (p) => (await import(pathToFileURL(ROOT + p).href));
const watchApi = (await imp('/api/pet/watch.js')).default;
const meApi = (await imp('/api/me/index.js')).default;
const cardApi = (await imp('/api/pet/boarding.js')).default;
const askApi = (await imp('/api/pet/boarding-assistant.js')).default;
const { createOrReuseBoardingToken, resolveBoardingToken, boardingTokenKey } = await imp('/lib/boarding.js');
const { cleanProfile } = await imp('/lib/pet-profile.js');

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
const brief = (r) => `status=${r.status} ${JSON.stringify(r.body).slice(0, 240)}`;

// —— 造数据：主人（四只）+ 帮看的朋友 ——
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const OWNER = U(11), FRIEND = U(12);
const O = { owner: 'oWatchOwnerAbCdEfGhIjKlMnOp11', friend: 'oWatchFriendAbCdEfGhIjKlMnO12' };
await db.query('INSERT INTO users (id, display_name) VALUES ($1, $2), ($3, $4)', [OWNER, '小林', FRIEND, '阿宁']);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2), ($3, 'wx-openid', $4)`, [OWNER, O.owner, FRIEND, O.friend]);
const card = { feeding: '早晚各一顿', owner: { phone: '13800000000' } };
for (const [id, name] of [['w1', '团子'], ['w2', '老卡'], ['w3', '老卡二'], ['w4', '只剩摘要'], ['w5', '密文坏了']]) {
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ($1, $2, $3, 'cat', 'ready', $4::jsonb)`, [id, OWNER, name, JSON.stringify({ boarding: card })]);
}
const asFriend = { 'x-wx-openid': O.friend };
const ip = (n) => ({ 'x-forwarded-for': '10.19.0.' + n });
const shelf = async () => {
  const r = await call(meApi, { headers: asFriend });
  return { r, list: (r.body && r.body.watching) || [] };
};

// ① 新卡
const T1 = (await createOrReuseBoardingToken('w1', OWNER, 7)).token;
let r = await call(watchApi, { method: 'POST', body: { token: T1 }, headers: asFriend });
check('① 朋友放进「我帮看的」', r.status === 200 && r.body.ok === true, brief(r));
const stored = (await db.query('SELECT token FROM boarding_watchers WHERE watcher_id = $1', [FRIEND])).rows.map((x) => x.token);
check('① 货架里存的是摘要（不存原文，这一条不变）', stored.length === 1 && stored[0] === boardingTokenKey(T1), JSON.stringify(stored));
let sh = await shelf();
const row1 = sh.list.find((x) => x.petId === 'w1');
check('① /api/me 200', sh.r.status === 200, brief(sh.r));
check('① 回来的 token 是原文，不是摘要', row1 && row1.token === T1 && !String(row1.token).startsWith('h1_'), JSON.stringify(row1 || null));
check('① 拿它 resolveBoardingToken 不是 null', !!(row1 && await resolveBoardingToken(row1.token)));
r = await call(cardApi, { query: { token: row1 && row1.token }, headers: ip(1) });
check('① 拿它打开照护卡：不是「收回啦」', r.status === 200 && r.body.ready === true && !r.body.expired, brief(r));

// ② 老卡：库里还是原文、没升级（token_hash / token_ciphertext 都空）
const LEGACY = 'LegacyRawTokenAbcdefghijklmnop12';
await db.query(`INSERT INTO boarding_tokens (token, pet_id, owner_id, status, expires_at) VALUES ($1, 'w2', $2, 'active', now() + interval '3 days')`, [LEGACY, OWNER]);
await db.exec(`INSERT INTO boarding_watchers (watcher_id, token, pet_id) VALUES ('${FRIEND}', '${LEGACY}', 'w2')`);
sh = await shelf();
const row2 = sh.list.find((x) => x.petId === 'w2');
check('② 没升级的老卡：回原文', row2 && row2.token === LEGACY, JSON.stringify(row2 || null));
r = await call(cardApi, { query: { token: LEGACY }, headers: ip(2) });
check('② 打得开（顺手升级成摘要 + 密文）', r.status === 200 && r.body.ready === true, brief(r));
sh = await shelf();
const row2b = sh.list.find((x) => x.petId === 'w2');
check('② 升级之后再看货架：还在、还是原文', row2b && row2b.token === LEGACY, JSON.stringify(row2b || null));
const LEGACY2 = 'LegacyRawTokenQrstuvwxyzABCDEF34';
await db.query(`INSERT INTO boarding_tokens (token, pet_id, owner_id, status, expires_at) VALUES ($1, 'w3', $2, 'active', now() + interval '3 days')`, [LEGACY2, OWNER]);
r = await call(watchApi, { method: 'POST', body: { token: LEGACY2 }, headers: asFriend });
sh = await shelf();
const row3 = sh.list.find((x) => x.petId === 'w3');
check('② 朋友放进货架时老卡被升级：回原文、打得开', r.body.ok === true && row3 && row3.token === LEGACY2 && !!(await resolveBoardingToken(row3.token)), JSON.stringify(row3 || null));

// ③ 解不出来的行：只剩摘要 / 密文坏了 → 这一行不显示，别的照常
const DIGEST_ONLY = boardingTokenKey('NeverIssuedRawTokenXYZ1234567890');
await db.query(`INSERT INTO boarding_tokens (token, token_hash, pet_id, owner_id, status, expires_at) VALUES ($1, $1, 'w4', $2, 'active', now() + interval '3 days')`, [DIGEST_ONLY, OWNER]);
await db.exec(`INSERT INTO boarding_watchers (watcher_id, token, pet_id) VALUES ('${FRIEND}', '${DIGEST_ONLY}', 'w4')`);
const BAD = boardingTokenKey('BadCipherRawTokenXYZ123456789012');
await db.query(`INSERT INTO boarding_tokens (token, token_hash, token_ciphertext, pet_id, owner_id, status, expires_at) VALUES ($1, $1, 'v1.bad.bad.bad', 'w5', $2, 'active', now() + interval '3 days')`, [BAD, OWNER]);
await db.exec(`INSERT INTO boarding_watchers (watcher_id, token, pet_id) VALUES ('${FRIEND}', '${BAD}', 'w5')`);
sh = await shelf();
check('③ /api/me 照样 200', sh.r.status === 200, brief(sh.r));
check('③ 只剩摘要的那一行不显示（绝不回摘要）', !sh.list.some((x) => x.petId === 'w4') && !sh.list.some((x) => String(x.token).startsWith('h1_')), JSON.stringify(sh.list.map((x) => x.petId)));
check('③ 密文坏了的那一行不显示', !sh.list.some((x) => x.petId === 'w5'));
check('③ 别的照常（团子、两张老卡都在）', ['w1', 'w2', 'w3'].every((id) => sh.list.some((x) => x.petId === id)), JSON.stringify(sh.list.map((x) => x.petId)));

// ④ 摘要本身不能当钥匙
check('④ 摘要当钥匙开不了门', (await resolveBoardingToken(boardingTokenKey(T1))) === null);

// ⑤ care-6：小助手用量表
await db.exec(`CREATE TABLE IF NOT EXISTS boarding_assistant_usage (token TEXT NOT NULL, day DATE NOT NULL, count INT NOT NULL DEFAULT 0, PRIMARY KEY (token, day))`);
await db.query(`INSERT INTO boarding_assistant_usage (token, day, count) VALUES ($1, CURRENT_DATE, 3), ($2, CURRENT_DATE - 1, 5), ($3, CURRENT_DATE, 1)`,
  ['OldRawPlaintextTokenAbcdefgh1234', 'h1ProbablyRawTokenStartingWithH1', boardingTokenKey('SomeOtherCard')]);
r = await call(askApi, { method: 'POST', body: { token: T1, messages: [{ role: 'user', content: '一天喂几顿' }] }, headers: Object.assign({}, asFriend, ip(5)) });
check('⑤ 小助手照常答', r.status === 200 && r.body.ok === true, brief(r));
const usage = (await db.query('SELECT token, count FROM boarding_assistant_usage ORDER BY token')).rows;
check('⑤ 计数按卡的摘要记，不存原文', usage.some((x) => x.token === boardingTokenKey(T1) && x.count === 1) && !usage.some((x) => x.token === T1), JSON.stringify(usage));
check('⑤ 新容器起来清掉还存着原文的旧行（含恰好以 h1 开头的原文）', !usage.some((x) => !String(x.token).startsWith('h1_')), JSON.stringify(usage));
check('⑤ 摘要行不动（别的卡的计数还在）', usage.some((x) => x.token === boardingTokenKey('SomeOtherCard') && x.count === 1), JSON.stringify(usage));
// 注销账号那条语句（api/account/index.js 原样）现在对得上
const acct = readFileSync(ROOT + '/api/account/index.js', 'utf8');
check('⑤ 注销那条仍按 boarding_tokens.token 删（本条不改它）', /DELETE FROM boarding_assistant_usage\s+WHERE token IN \(SELECT token FROM boarding_tokens WHERE owner_id/.test(acct));
const del = await db.query(`DELETE FROM boarding_assistant_usage WHERE token IN (SELECT token FROM boarding_tokens WHERE owner_id = $1::uuid) RETURNING token`, [OWNER]);
check('⑤ 注销时删得掉这张卡的计数', del.rows.some((x) => x.token === boardingTokenKey(T1)), JSON.stringify(del.rows));

// ⑥ care-4：cleanBoarding
const p1 = cleanProfile({ boarding: { feeding: '自由采食', recap: '最近很乖', recapOff: true } });
check('⑥ recapOff: true 存得住，近况原文也不存', p1.boarding && p1.boarding.recapOff === true && p1.boarding.recap === '', JSON.stringify(p1.boarding));
const p2 = cleanProfile({ boarding: { feeding: '自由采食', recap: '最近很乖', recapOff: false } });
check('⑥ recapOff: false 存得住，近况照存', p2.boarding.recapOff === false && p2.boarding.recap === '最近很乖', JSON.stringify(p2.boarding));
const p3 = cleanProfile({ boarding: { feeding: '自由采食', recap: '最近很乖' } });
check('⑥ 老版本没传：不带这个键（别替它写成 false）', !('recapOff' in p3.boarding) && p3.boarding.recap === '最近很乖', JSON.stringify(p3.boarding));
const p4 = cleanProfile({ boarding: { feeding: '自由采食', recapOff: 'yes' } });
check('⑥ 不是布尔值不收', !('recapOff' in p4.boarding), JSON.stringify(p4.boarding));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
