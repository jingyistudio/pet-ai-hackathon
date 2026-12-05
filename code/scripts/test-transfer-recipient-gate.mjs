/**
 *
 *          确保可以正常做宠物交接，当宠物店的宠物要交接过去的时候给新主人的时候。」
 *
 * 病根：api/pet/transfer.js 的门只按【来的这个人】判（名下有没有商家待售宠物 / 在不在白名单）。
 *       发邀请的商家过得去，接邀请的新主人两样都没有 → available:false → 交接页「这个入口还没为你打开」。
 *
 * 跑法：node scripts/test-transfer-recipient-gate.mjs   （pglite，零成本、不连线上库、不部署）
 *
 *   ① 商家卖宠（2026-09-28 新流程）：商家长按发出 → 新主人打开看得到 → 长按接下＝当场到新主人名下、商家标记摘掉；
 *      商家回到交接页，后台认得出「已经交到新家人手里了」
 *   ①b 老邀请（09-28 之前发出、没有 instant）：照旧「接下 → 商家确认」，老界面许诺过的最后一下不能被后台偷偷拿掉
 *   ② 主人之间（2026-09-28 起人人都能用，不再有白名单）：普通主人发 → 朋友长按接下 → 当场交完
 *   ②b 有订单没走完：发之前就说清楚；发出之后才有的订单，对方长按时退回「等人接下」，宠物不动
 *   ③ 门没开大：路人发起 / 看别人的宠物 / 收回 / 确认交出 / 拿用过的邀请，照旧挡；总闸关了拿着邀请也挡；
 *      假邀请说「不能用了」而不是「没为你打开」；原主人打开自己的邀请照旧被认出来
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite'); process.exit(0); }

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
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
// 谁在调：测试里用请求头 x-test-user 直接指定（真线上走 callContainer 的 openid）
const authStub = `
export async function requireAuth(req) {
  const id = req.headers && req.headers['x-test-user'];
  if (!id) { const e = new Error('Unauthorized'); e.status = 401; throw e; }
  return { userId: id, openid: 'o-' + id.slice(0, 8) };
}
export async function optionalAuth(req) { try { return await requireAuth(req); } catch (e) { return null; } }
export default { requireAuth, optionalAuth };
`;
const rateStub = 'export async function assertRateLimit() {}\nexport default { assertRateLimit };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/auth.js').href]: authStub,
    [pathToFileURL(ROOT + '/lib/safety-rate-limit.js').href]: rateStub,
  },
} });

process.env.PET_TRANSFER_ENABLED = 'true';
process.env.PET_TRANSFER_ALLOWLIST = '';
const handler = (await import(pathToFileURL(ROOT + '/api/pet/transfer.js').href)).default;

let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);
const q = (text, params) => db.query(text, params || []);

function call(user, { method = 'GET', query = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { let parsed = null; try { parsed = d ? JSON.parse(d) : null; } catch (e) { parsed = d; } resolve({ status: this.statusCode, body: parsed }); return this; },
    };
    const headers = { host: 'localhost' };
    if (user) headers['x-test-user'] = user;
    // POST 的请求体故意走「流」而不是 req.body 对象：线上 express 就是这样，流只能读一次。
    //   门口提前读了一次、下面各分支再读一次的话，第二次会永远等不到 end——这里用超时兜住报错。
    const req = { method, query, headers, url: '/', on() {} };
    if (body) {
      const raw = JSON.stringify(body);
      const listeners = {};
      req.on = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); if (ev === 'end') setTimeout(() => { (listeners.data || []).forEach((f) => f(raw)); fn(); }, 0); return req; };
    }
    const timer = setTimeout(() => resolve({ status: 'hang', body: null }), 3000);
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }))
      .finally(() => clearTimeout(timer));
  });
}

const MERCHANT = '11111111-1111-1111-1111-111111111111'; // 宠物店
const BUYER = '22222222-2222-2222-2222-222222222222';    // 新主人：第一次用、名下一只宠物都没有
const OWNER = '33333333-3333-3333-3333-333333333333';    // 普通主人（不在任何名单里）
const FRIEND = '44444444-4444-4444-4444-444444444444';   // 朋友
const PASSER = '55555555-5555-5555-5555-555555555555';   // 路人
for (const id of [MERCHANT, BUYER, OWNER, FRIEND, PASSER]) await q('INSERT INTO users (id) VALUES ($1)', [id]);
await q(`INSERT INTO pets (id, owner_id, name, species, profile, provision) VALUES
  ('shop-pup', $1, '豆豆', 'dog', '{"birthday":"2026-06-01","health":{"vaccines":[{"name":"犬四联","date":"2026-08-01"}]}}', '{"forMerchant":true}'),
  ('shop-old', $1, '可可', 'dog', '{}', '{"forMerchant":true}'),
  ('home-cat', $2, '图图', 'cat', '{}', '{}'),
  ('home-dog', $2, '旺财', 'dog', '{}', '{}')`, [MERCHANT, OWNER]);
const statusOf = async (id) => ((await q('SELECT status FROM pet_transfers WHERE id=$1', [id])).rows[0] || {}).status;
const ownerOf = async (id) => ((await q('SELECT owner_id FROM pets WHERE id=$1', [id])).rows[0] || {}).owner_id;

// ── ① 商家卖宠 · 新流程 ───────────────────────────────────────
section('① 商家卖宠：商家长按发出 → 新主人长按接下＝当场交完');
let r = await call(MERCHANT, { query: { petId: 'shop-pup' } });
check('商家打开交接页', r.body && r.body.available === true && r.body.merchantSale === true, JSON.stringify(r.body).slice(0, 120));
r = await call(MERCHANT, { method: 'POST', body: { op: 'create', petId: 'shop-pup', scope: { instant: true } } });
const shopToken = r.body && r.body.transfer && r.body.transfer.invitationToken;
check('商家发出（带 instant）', r.status === 200 && !!shopToken && r.body.transfer.scope.instant === true, `status=${r.status}`);

r = await call(BUYER, { query: { token: shopToken } });
check('🔴 新主人打开邀请：不再是「这个入口还没为你打开」', r.body && r.body.available === true, JSON.stringify(r.body));
check('新主人看得到是哪只、是商家卖宠、是一下就交完的新邀请', r.body && r.body.ready === true && r.body.merchantSale === true && r.body.pet && r.body.pet.name === '豆豆' && r.body.transfer.scope.instant === true);
check('新主人这时还看不到健康记录原文（交出去之前封着）', r.body && r.body.pet && !('profile' in r.body.pet) && !('health' in r.body.pet));

r = await call(BUYER, { method: 'POST', body: { op: 'accept', token: shopToken } });
check('🔴 新主人长按接下：当场交完（completed）', r.status === 200 && r.body && r.body.ok === true && r.body.completed === true && r.body.transfer.status === 'completed', `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
const pup = (await q("SELECT owner_id, provision, profile FROM pets WHERE id='shop-pup'")).rows[0];
check('豆豆到了新主人名下', pup && pup.owner_id === BUYER);
check('「商家待售」标记摘掉了（不然新主人收不到提醒）', pup && !(pup.provision && pup.provision.forMerchant));
check('疫苗记录跟着过来了（卖宠强制带健康资料）', pup && pup.profile && pup.profile.health && Array.isArray(pup.profile.health.vaccines) && pup.profile.health.vaccines.length === 1);
const audit = (await q("SELECT actor_id, action FROM pet_transfer_audit WHERE transfer_id=$1 ORDER BY created_at, action", [r.body.transfer.id])).rows;
check('审计记下「完成」是新主人按的', audit.some((a) => a.action === 'completed' && a.actor_id === BUYER), JSON.stringify(audit));

r = await call(MERCHANT, { query: { petId: 'shop-pup' } });
check('商家回到交接页：认得出「已经交到新家人手里了」（说法里还留着「当前主人」给老版本认）', r.status === 403 && /新家人手里/.test(JSON.stringify(r.body)) && /当前主人/.test(JSON.stringify(r.body)), `status=${r.status} ${JSON.stringify(r.body)}`);
r = await call(BUYER, { method: 'POST', body: { op: 'accept', token: shopToken } });
check('同一张邀请不能再接第二次', r.status !== 200 || !(r.body && r.body.ok), `status=${r.status}`);

// ── ①b 老邀请（没有 instant）照旧要商家最后确认 ───────────────────
section('①b 老版本发出的邀请：接下之后照旧等商家确认');
r = await call(MERCHANT, { method: 'POST', body: { op: 'create', petId: 'shop-old', scope: {} } });
const oldToken = r.body && r.body.transfer && r.body.transfer.invitationToken;
r = await call(BUYER, { method: 'POST', body: { op: 'accept', token: oldToken } });
check('老邀请：接下成功但没当场交完', r.status === 200 && r.body && r.body.ok === true && r.body.completed === false, `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
const oldTid = r.body && r.body.transfer && r.body.transfer.id;
check('老邀请：宠物还在商家名下', (await ownerOf('shop-old')) === MERCHANT);
r = await call(BUYER, { query: { token: oldToken } });
check('新主人回来再看：还能看到这一单（等商家确认）', r.body && r.body.available === true && r.body.ready === true);
r = await call(MERCHANT, { method: 'POST', body: { op: 'complete', transferId: oldTid } });
check('商家确认交出（不用等冷静期）', r.status === 200 && r.body && r.body.ok === true, `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
check('可可到了新主人名下', (await ownerOf('shop-old')) === BUYER);

// ── ② 主人之间：人人都能用 ─────────────────────────────────────
section('② 主人之间：不在任何名单里的普通主人发，朋友长按接下');
process.env.PET_TRANSFER_ALLOWLIST = '';
r = await call(OWNER, { query: { petId: 'home-cat' } });
check('🔴 普通主人打开交接页：放行（不再是白名单）', r.body && r.body.available === true && r.body.merchantSale === false, JSON.stringify(r.body).slice(0, 120));
r = await call(OWNER, { method: 'POST', body: { op: 'create', petId: 'home-cat', scope: { instant: true, health: true } } });
const homeToken = r.body && r.body.transfer && r.body.transfer.invitationToken;
const homeTid = r.body && r.body.transfer && r.body.transfer.id;
check('普通主人发出', !!homeToken, `status=${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
r = await call(FRIEND, { query: { token: homeToken } });
check('朋友打开邀请', r.body && r.body.available === true && r.body.ready === true && r.body.merchantSale === false, JSON.stringify(r.body).slice(0, 120));
r = await call(FRIEND, { method: 'POST', body: { op: 'accept', token: homeToken } });
check('朋友长按接下：当场交完', r.status === 200 && r.body && r.body.completed === true, `status=${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
check('图图到了朋友名下', (await ownerOf('home-cat')) === FRIEND);

// ── ②b 有订单没走完 ──────────────────────────────────────────
section('②b 有订单没走完：发之前说清楚；发出后才有的订单，接下时退回、宠物不动');
await q("INSERT INTO orders (order_no, user_id, pet_id, status, amount_total_cents, product_sku, contact) VALUES ('T-1', $1, 'home-dog', 'paid', 100, 'tag', 'x')", [OWNER]);
r = await call(OWNER, { method: 'POST', body: { op: 'create', petId: 'home-dog', scope: { instant: true } } });
check('发起时就挡：说清是订单没走完', r.status === 409 && /订单/.test(JSON.stringify(r.body)), `status=${r.status} ${JSON.stringify(r.body)}`);
await q("UPDATE orders SET status='delivered' WHERE order_no='T-1'");
r = await call(OWNER, { method: 'POST', body: { op: 'create', petId: 'home-dog', scope: { instant: true } } });
const dogToken = r.body && r.body.transfer && r.body.transfer.invitationToken;
const dogTid = r.body && r.body.transfer && r.body.transfer.id;
check('订单送到了就能发', !!dogToken, `status=${r.status}`);
await q("INSERT INTO orders (order_no, user_id, pet_id, status, amount_total_cents, product_sku, contact) VALUES ('T-2', $1, 'home-dog', 'pending_pay', 100, 'tag', 'x')", [OWNER]);
r = await call(FRIEND, { method: 'POST', body: { op: 'accept', token: dogToken } });
check('发出后才有新订单：朋友长按时交不过来，说清原因', r.status === 409 && /订单/.test(JSON.stringify(r.body)), `status=${r.status} ${JSON.stringify(r.body)}`);
check('宠物没动，还在原主人名下', (await ownerOf('home-dog')) === OWNER);
check('邀请退回「等人接下」，没卡在半路', (await statusOf(dogTid)) === 'invited');
await q("UPDATE orders SET status='canceled' WHERE order_no='T-2'");
r = await call(FRIEND, { method: 'POST', body: { op: 'accept', token: dogToken } });
check('处理好之后再长按一次：交完', r.status === 200 && r.body && r.body.completed === true, `status=${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
check('旺财到了朋友名下', (await ownerOf('home-dog')) === FRIEND);

// ── ③ 门没开大 ────────────────────────────────────────────────
section('③ 门没开大');
r = await call(PASSER, { query: { petId: 'home-cat' } });
check('路人看别人宠物的交接页：挡', r.status === 403 || (r.body && r.body.available === false), `status=${r.status}`);
r = await call(PASSER, { method: 'POST', body: { op: 'create', petId: 'home-cat' } });
check('路人发起：挡', r.status === 403 || (r.body && r.body.available === false), `status=${r.status}`);
r = await call(PASSER, { method: 'POST', body: { op: 'cancel', transferId: homeTid } });
check('路人收回别人的交接：挡', !(r.body && r.body.ok), `status=${r.status}`);
r = await call(PASSER, { method: 'POST', body: { op: 'complete', transferId: oldTid } });
check('路人确认交出：挡', !(r.body && r.body.ok), `status=${r.status}`);
r = await call(PASSER, { method: 'POST', body: { op: 'accept', token: homeToken } });
check('路人拿别人已经接下的邀请去接：接不了', r.status !== 200 || !(r.body && r.body.ok), `status=${r.status}`);
r = await call(PASSER, { query: { token: 'not-a-real-invite-token-xxxxxxxx' } });
check('假邀请：说「不能用了」（ready:false），不说「没为你打开」', r.body && r.body.available === true && r.body.ready === false);
r = await call(OWNER, { query: { petId: 'home-cat' } });
check('原主人交完再看自己交出去的那只：认出「已经交到新家人手里了」', r.status === 403 && /新家人手里/.test(JSON.stringify(r.body)), `status=${r.status}`);

await q("INSERT INTO pets (id, owner_id, name, species, provision) VALUES ('shop-kit', $1, '团团', 'cat', '{\"forMerchant\":true}')", [MERCHANT]);
r = await call(MERCHANT, { method: 'POST', body: { op: 'create', petId: 'home-cat' } });
check('商家发别人家的宠物：不是他的，挡（403）', r.status === 403, `status=${r.status}`);
r = await call(MERCHANT, { method: 'POST', body: { op: 'create', petId: 'shop-kit', scope: { instant: true } } });
const kitToken = r.body && r.body.transfer && r.body.transfer.invitationToken;
r = await call(MERCHANT, { query: { token: kitToken } });
check('商家打开自己发的邀请：认出是自己（403「原主人」），页面说「这是你自己发出的邀请」', r.status === 403 && /原主人/.test(JSON.stringify(r.body)), `status=${r.status}`);
r = await call(MERCHANT, { method: 'POST', body: { op: 'accept', token: kitToken } });
check('商家自己长按接自己的邀请：接不了', r.status !== 200 || !(r.body && r.body.ok), `status=${r.status}`);

process.env.PET_TRANSFER_ENABLED = 'false';
r = await call(BUYER, { query: { token: kitToken } });
check('总闸关了：拿着邀请也挡', r.body && r.body.available === false && r.body.reason === 'not_open');
r = await call(MERCHANT, { query: { petId: 'shop-kit' } });
check('总闸关了：商家也挡', r.body && r.body.available === false);
process.env.PET_TRANSFER_ENABLED = 'true';

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
