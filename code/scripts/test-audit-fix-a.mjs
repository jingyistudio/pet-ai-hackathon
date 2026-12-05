/**
 *
 * 跑法：node scripts/test-audit-fix-a.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 * 用 pglite 跑真实 ensureSchema + 真实接口文件；微信接口一律假的、只记账。
 *
 *   6-1 停售 / 改过价的老待付款单不再收钱；待付款超过 24 小时：默认只列名单，开 PENDING_AUTO_CANCEL 才关单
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
// 上面的正则读不到带 \' 转义的那一句（lib/db.js 里 metadata 那列），这里补上（线上照常有这一列）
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
process.env.FAMILY_NOTE_TMPL = process.env.FAMILY_NOTE_TMPL || 'tmpl-family-test'; // 家人类推送单独模板（排 bug 1-4）：测试里配一个假的，才推得出去

// 假微信：只记账（订阅消息 / 查单 / 关单都不出网）
const pushes = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('api.weixin.qq.com') || u.includes('api.mch.weixin.qq.com')) {
    if (u.includes('subscribe/send')) { try { pushes.push(JSON.parse(opts.body)); } catch { pushes.push({}); } }
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  void realFetch;
  throw new Error('测试里不许出网：' + u.slice(0, 60)); // 存储 / 别的服务一律不连
};

const imp = async (p) => import(pathToFileURL(ROOT + p).href);
function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);

// 人：主人 O、家人妈妈 M1、爸爸 M2、路人 S、新主人 N（交接用）
const P = {
  O:  ['a0000000-0000-4000-8000-000000000001', 'oAuditOwnerAbCdEfGhIj01'],
  M1: ['a0000000-0000-4000-8000-000000000002', 'oAuditMomAbCdEfGhIjKl02'],
  M2: ['a0000000-0000-4000-8000-000000000003', 'oAuditDadAbCdEfGhIjKl03'],
  S:  ['a0000000-0000-4000-8000-000000000004', 'oAuditStrangerAbCdEf04'],
  N:  ['a0000000-0000-4000-8000-000000000005', 'oAuditNewOwnerAbCdEf05'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
const H = (w) => ({ 'x-wx-openid': P[w][1] });

// ═══════════════ 6-1 ═══════════════
section('6-1 停售 / 改过价的老待付款单');
{
  const { payBlockOf } = await imp('/lib/orders.js');
  const snap = (items) => ({ productSnapshot: { skuId: items[0].skuId, items } });
  check('6-1 在售、现价 ¥29 的身份牌 → 可以付', payBlockOf(snap([{ skuId: 'nfc-silicone', priceCents: 2900 }])) === null);
  check('6-1 停售的手办 → 不收（discontinued）', (payBlockOf(snap([{ skuId: 'figurine', priceCents: 39900 }])) || {}).code === 'discontinued');
  check('6-1 多件里有一件停售（钥匙扣）→ 整单不收', (payBlockOf(snap([{ skuId: 'nfc-silicone', priceCents: 2900 }, { skuId: 'keychain', priceCents: 3900 }])) || {}).code === 'discontinued');
  check('6-1 老价 ¥49.9 的身份牌 → 不收（price_changed）', (payBlockOf(snap([{ skuId: 'nfc-silicone', priceCents: 4990 }])) || {}).code === 'price_changed');
  check('6-1 找不到的 SKU → 不收', (payBlockOf(snap([{ skuId: 'no-such-sku', priceCents: 100 }])) || {}).code === 'discontinued');
  check('6-1 老单没有 items 明细：只核在售、不比价（实收额可能是预约金）', payBlockOf({ productSnapshot: { skuId: 'nfc-silicone', priceCents: 990 } }) === null);

  // 接口：老待付款单（停售手办）点「去付款」→ 409 + 说人话
  const { handleOrderPay } = await imp('/lib/order-handlers.js');
  const ins = async (no, sku, cents, hoursAgo, itemsCents) => (await db.query(
    `INSERT INTO orders (order_no, user_id, status, pay_type, amount_total_cents, product_sku, product_snapshot, contact, created_at)
     VALUES ($1, $2, 'pending_pay', 'full', $3, $4, $5, '', now() - ($6::int * interval '1 hour')) RETURNING id`,
    [no, P.O[0], cents, sku, JSON.stringify({ skuId: sku, name: sku, items: [{ skuId: sku, priceCents: itemsCents ?? cents, qty: 1 }] }), hoursAgo])).rows[0].id;
  const oldFig = await ins('MM-OLD-FIG', 'figurine', 39900, 24 * 12);
  const r = await call(handleOrderPay, { method: 'POST', headers: H('O'), body: { orderId: oldFig, channel: 'wechat' } });
  check('6-1 接口：停售手办的老待付款单点「去付款」→ 409「这件已经停售了」', r.status === 409 && r.body.code === 'discontinued' && /停售/.test(r.body.error), JSON.stringify(r.body));
  const oldTag = await ins('MM-OLD-TAG', 'nfc-silicone', 4990, 24 * 20, 4990);
  const r2 = await call(handleOrderPay, { method: 'POST', headers: H('O'), body: { orderId: oldTag, channel: 'wechat' } });
  check('6-1 接口：老价 ¥49.9 的身份牌单 → 409 price_changed', r2.status === 409 && r2.body.code === 'price_changed', JSON.stringify(r2.body));

  // 定时任务：待付款超过 24 小时
  const fresh = await ins('MM-FRESH', 'nfc-silicone', 2900, 2);
  const { expireStalePending } = await imp('/api/cron/expire-deposits.js');
  delete process.env.PENDING_AUTO_CANCEL;
  const dry = await expireStalePending(false);
  const dueNos = dry.due.map((d) => d.orderNo).sort().join(',');
  check('6-1 定时任务默认只列名单：两张老单在、2 小时前那张不在、一张都没关', dry.mode === 'dry-run' && dueNos === 'MM-OLD-FIG,MM-OLD-TAG' && dry.canceled.length === 0, dueNos);
  const st = async (id) => (await db.query('SELECT status FROM orders WHERE id = $1', [id])).rows[0].status;
  check('6-1 只报告模式下单子状态没动', (await st(oldFig)) === 'pending_pay');
  process.env.PENDING_AUTO_CANCEL = 'true';
  const forced = await expireStalePending(true);
  check('6-1 开了开关但带 ?dry=1 → 照样只报告', forced.mode === 'dry-run' && (await st(oldFig)) === 'pending_pay');
  const armed = await expireStalePending(false);
  check('6-1 开了开关 → 两张老单关掉（没发起过付款的直接关）、新单不动',
    armed.mode === 'armed' && armed.canceled.length === 2 && (await st(oldFig)) === 'canceled' && (await st(oldTag)) === 'canceled' && (await st(fresh)) === 'pending_pay',
    JSON.stringify(armed.canceled.map((d) => d.orderNo)));
  delete process.env.PENDING_AUTO_CANCEL;
}

// ═══════════════ 共用：一只狗 dog1（主人 O，家人妈妈 M1 / 爸爸 M2）═══════════════
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('dog1', $1, '豆丁丁', 'dog', 'ready', '{}')`, [P.O[0]]);
for (const [who, label, slot] of [['M1', '妈妈', 1], ['M2', '爸爸', 2]]) {
  await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('dog1', $1, $2, $3, 'link')`, [P[who][0], label, slot]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ═══════════════ 3-2 ═══════════════
section('3-2 扫牌通知改由服务器发');
{
  await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ('TAG-A1', 'bound', 'dog1', $1, now())`, [P.O[0]]);
  const tagApi = (await imp('/api/tag/index.js')).default;
  const eventsApi = (await imp('/api/events/index.js')).default;
  const scanNotes = async () => Number((await db.query(`SELECT count(*)::int AS n FROM social_notifications WHERE type = 'tag_scan' AND target_owner_id = $1`, [P.O[0]])).rows[0].n);
  const scanCount = async () => Number((await db.query(`SELECT COALESCE(SUM(agg_count), 0)::int AS n FROM social_notifications WHERE type = 'tag_scan' AND target_owner_id = $1`, [P.O[0]])).rows[0].n);
  pushes.length = 0;
  const r = await call(tagApi, { headers: H('S'), query: { tag: 'TAG-A1' } });
  await sleep(300);
  check('3-2 路人扫已绑的牌：照常回 bound、不是主人', r.status === 200 && r.body.state === 'bound' && r.body.isOwner === false, JSON.stringify(r.body));
  check('3-2 服务器自己记了一条「有人扫了牌」+ 推了一条微信给主人', (await scanNotes()) === 1 && pushes.length === 1 && pushes[0].touser === P.O[1], 'pushes=' + pushes.length);
  const ev = (await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_scan_server' AND user_id = $1`, [P.S[0]])).rows[0].n;
  check('3-2 服务器记的扫牌事件落库（时间是服务器的）', Number(ev) === 1);
  // 同一个路人手机上再传一条 tag_scan 埋点（老版本 1.2.9 / 新版都还会传）→ 只留统计，不再推、不再记问候
  await call(eventsApi, { method: 'POST', headers: H('S'), body: { event: 'tag_scan', payload: { state: 'bound', petId: 'dog1', tagId: 'TAG-A1' } } });
  await sleep(200);
  check('3-2 手机上传的 tag_scan 埋点不再推第二次、不再多记一条问候', pushes.length === 1 && (await scanCount()) <= 1, 'pushes=' + pushes.length);
  // 同一个人当天再扫 → 不重复数
  await call(tagApi, { headers: H('S'), query: { tag: 'TAG-A1' } });
  await sleep(300);
  check('3-2 同一个人当天再扫：不再推、「今天 N 个人扫过」不涨', pushes.length === 1 && (await scanCount()) <= 1);
  // 主人自己扫 → 什么都不记
  const ro = await call(tagApi, { headers: H('O'), query: { tag: 'TAG-A1' } });
  await sleep(300);
  check('3-2 主人自己扫：isOwner、不推不记', ro.body.isOwner === true && pushes.length === 1);
  // 另一个人（妈妈）扫：问候里人数 +1；微信 30 分钟内同一只只推一条
  await call(tagApi, { headers: H('M1'), query: { tag: 'TAG-A1' } });
  await sleep(300);
  check('3-2 第二个人扫：问候人数 +1；同一只 30 分钟内微信只推一条', (await scanCount()) === 2 && pushes.length === 1, 'count=' + (await scanCount()) + ' pushes=' + pushes.length);
}

// ═══════════════ 5-1 / 5-2 / 5-3 / 5-6 家人帖 ═══════════════
const S_ = await imp('/lib/social.js');
await S_.ensureSocial();
const addPost = async (id, author, petId, vis, images = [], also = []) => (await db.query(
  `INSERT INTO pet_posts (id, owner_id, pet_id, text, images, visibility, text_ok, also_pet_ids)
   VALUES ($1, $2, $3, '今天一起去公园', $4, $5, true, $6) RETURNING id`,
  [id, author, petId, JSON.stringify(images), vis, also])).rows[0].id;
const throwsCode = async (fn) => { try { await fn(); return null; } catch (e) { return e.code || e.status || e.message; } };

section('5-1 家人帖不能被改成公开；主人时间线认 family');
{
  const fp = await addPost('b0000000-0000-4000-8000-000000000001', P.M1[0], 'dog1', 'family');
  check('5-1 妈妈（家人）把自己在豆丁丁名下的家人帖改成公开 → 拒（not_pet_owner）', (await throwsCode(() => S_.setPostVisibility({ postId: fp, ownerId: P.M1[0], visibility: 'public' }))) === 'not_pet_owner');
  check('5-1 妈妈改成只有自己 / 家人：照常可以', (await throwsCode(() => S_.setPostVisibility({ postId: fp, ownerId: P.M1[0], visibility: 'private' }))) === null
    && (await throwsCode(() => S_.setPostVisibility({ postId: fp, ownerId: P.M1[0], visibility: 'family' }))) === null);
  const op = await addPost('b0000000-0000-4000-8000-000000000002', P.O[0], 'dog1', 'family');
  process.env.SOCIAL_LAUNCHED = 'true';
  check('5-1 主人自己的帖：照常能公开', (await throwsCode(() => S_.setPostVisibility({ postId: op, ownerId: P.O[0], visibility: 'public' }))) === null);
  delete process.env.SOCIAL_LAUNCHED;
  // 挂在两只身上、其中一只不是作者的 → 也不许公开
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('cat9', $1, '别人家的猫', 'cat', 'ready', '{}')`, [P.S[0]]);
  const two = await addPost('b0000000-0000-4000-8000-000000000003', P.O[0], 'dog1', 'family', [], ['cat9']);
  process.env.SOCIAL_LAUNCHED = 'true';
  check('5-1 一条挂了两只、其中一只不是作者的 → 不许公开', (await throwsCode(() => S_.setPostVisibility({ postId: two, ownerId: P.O[0], visibility: 'public' }))) === 'not_pet_owner');
  delete process.env.SOCIAL_LAUNCHED;
  await S_.setPostVisibility({ postId: fp, ownerId: P.M1[0], visibility: 'family' });
  const mine = await S_.listMyPosts({ viewerId: P.M1[0] });
  const it = (mine.items || []).find((x) => x.id === fp);
  check('5-1 作者的「我的」里，家人帖状态是 family（不再报成 public）', it && it.status === 'family', it && it.status);
}

section('5-2 家人帖不上公开主页照片块');
{
  const pub = await addPost('b0000000-0000-4000-8000-000000000011', P.O[0], 'dog1', 'public', ['https://cdn.example/p-pub.jpg']);
  const fam = await addPost('b0000000-0000-4000-8000-000000000012', P.M1[0], 'dog1', 'family', ['https://cdn.example/p-fam.jpg']);
  const down = await addPost('b0000000-0000-4000-8000-000000000013', P.O[0], 'dog1', 'private', ['https://cdn.example/p-down.jpg']);
  await db.query(`UPDATE pet_posts SET private_reason = 'downgrade' WHERE id = $1`, [down]);
  const got = await S_.getCardPhotos('dog1', [pub, fam, down]);
  check('5-2 公开的照常上照片块', !!got[pub]);
  check('5-2 家人帖（带图、图也过审了）不上', !got[fam]);
  check('5-2 广场没开时系统压成私密的（downgrade）照旧上（老规矩不变）', !!got[down]);
}

section('5-3 交接后新主人看不到原来那家的家人帖；原主人不能再把旧日记公开到 TA 身上');
{
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('dog2', $1, '奶糖', 'dog', 'ready', '{}')`, [P.O[0]]);
  await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ('dog2', $1, '妈妈', 1, 'link')`, [P.M1[0]]);
  const famM = await addPost('b0000000-0000-4000-8000-000000000021', P.M1[0], 'dog2', 'family');
  const famO = await addPost('b0000000-0000-4000-8000-000000000022', P.O[0], 'dog2', 'family');
  const pubO = await addPost('b0000000-0000-4000-8000-000000000023', P.O[0], 'dog2', 'public');
  const { rows: tr } = await db.query(
    `INSERT INTO pet_transfers (pet_id, from_owner_id, to_owner_id, recipient_user_id, status, invitation_token_hash, invitation_token_ciphertext, expires_at, cooling_until)
     VALUES ('dog2', $1, $2, $2, 'cooling_off', 'h-audit-1', 'c', now() + interval '1 day', now() - interval '1 minute') RETURNING id`, [P.O[0], P.N[0]]);
  const { completeTransfer } = await imp('/lib/pet-transfer.js');
  await completeTransfer(tr[0].id, P.O[0]);
  const vis = async (id) => (await db.query('SELECT visibility FROM pet_posts WHERE id = $1', [id])).rows[0].visibility;
  check('5-3 交接完成：新主人是 N', (await db.query(`SELECT owner_id FROM pets WHERE id = 'dog2'`)).rows[0].owner_id === P.N[0]);
  check('5-3 原来那家的家人帖（妈妈的、原主人的）都改成只有作者自己', (await vis(famM)) === 'private' && (await vis(famO)) === 'private');
  check('5-3 原主人公开过的那条不动（和以前一样）', (await vis(pubO)) === 'public');
  const forNew = await S_.listPetPosts({ petId: 'dog2', viewerId: P.N[0] }).catch((e) => ({ err: e.message }));
  const ids = ((forNew && forNew.items) || []).map((x) => x.id);
  check('5-3 新主人看 TA 的日常：看不到原来那家的家人帖', !ids.includes(famM) && !ids.includes(famO), JSON.stringify(forNew).slice(0, 160));
  check('5-3 原主人想把那条改回公开到 TA 身上 → 拒', (await throwsCode(() => S_.setPostVisibility({ postId: famO, ownerId: P.O[0], visibility: 'public' }))) === 'not_pet_owner');
  await db.query(`INSERT INTO pet_logs (id, pet_id, owner_id, text, photos, log_date, type) VALUES ('b0000000-0000-4000-8000-000000000029', 'dog2', $1, '旧日记', '[]', CURRENT_DATE, 'note')`, [P.O[0]]);
  check('5-3 原主人想把旧日记公开到 TA 身上 → 拒', (await throwsCode(() => S_.publishLogToFeed({ logId: 'b0000000-0000-4000-8000-000000000029', ownerId: P.O[0], openid: P.O[1] }))) === 'not_pet_owner');
}

section('5-6 被移出的家人不能再读、再回自己旧家人帖下的评论');
{
  const fp = await addPost('b0000000-0000-4000-8000-000000000031', P.M2[0], 'dog1', 'family');
  await db.query(`INSERT INTO post_comments (post_id, user_id, author_name, text) VALUES ($1, $2, '主人', '谢谢爸爸带它出去')`, [fp, P.O[0]]);
  const before = await S_.listComments({ postId: fp, viewerId: P.M2[0] });
  check('5-6 爸爸还是家人时：看得到自己帖下的评论', before.length === 1);
  await db.query(`UPDATE pet_members SET status = 'removed', ended_at = now() WHERE pet_id = 'dog1' AND user_id = $1`, [P.M2[0]]);
  const after = await S_.listComments({ postId: fp, viewerId: P.M2[0] });
  check('5-6 爸爸被移出以后：一条都看不到', after.length === 0);
  check('5-6 主人照样看得到', (await S_.listComments({ postId: fp, viewerId: P.O[0] })).length === 1);
  await db.query(`UPDATE pet_members SET status = 'active', ended_at = NULL WHERE pet_id = 'dog1' AND user_id = $1`, [P.M2[0]]);
}

section('1-3 换形象连本领动作片一起作废');
{
  const PID = 'pet_DEMO_ddd'; // 豆丁丁：代码里有预置切片（旧样子），换了样子以后不能再回落到它
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile, image_url, skill_gen_count, pending_skill_job, pending_skill_n)
                  VALUES ($1, $2, '豆丁丁', 'dog', 'ready', '{}', 'pets/ddd/old.png', 2, 'job-old', 1)`, [PID, P.O[0]]);
  const { skillClipsForRow } = await imp('/lib/pet-clips.js');
  const row = async () => (await db.query('SELECT * FROM pets WHERE id = $1', [PID])).rows[0];
  check('1-3 换之前：库里没存 → 回落预置切片（4 段）', Object.keys(skillClipsForRow(await row(), null) || {}).length === 4);
  const patchApi = (await imp('/api/pets/[petId].js')).default;
  const patch = (body) => call(patchApi, { method: 'PATCH', headers: H('O'), query: { petId: PID }, body });
  const r1 = await patch({ imageUrl: 'pets/ddd/new.png' });
  const a = await row();
  check('1-3 改资料换了图：本领切片作废（不再回落预置的旧样子）', r1.status === 200 && skillClipsForRow(a, null) === null, JSON.stringify(a.skill_clips));
  check('1-3 在做的那单作废、用掉的段数清零（换了样子要重做，免费 3 段重新给）',
    a.pending_skill_job === null && Number(a.pending_skill_n) === 0 && Number(a.skill_gen_count) === 0, `used=${a.skill_gen_count} job=${a.pending_skill_job}`);
  // 没换图（前端顺手带原图）→ 不动
  await db.query(`UPDATE pets SET skill_clips = $2, skill_gen_count = 1 WHERE id = $1`, [PID, JSON.stringify({ v: 2, clips: { 握手: { webp: 'https://cdn.example/s.webp', gif: 'https://cdn.example/s.gif' } } })]);
  await patch({ name: '豆丁丁', imageUrl: 'pets/ddd/new.png' });
  const b = await row();
  check('1-3 改资料没换图：学会的动作、段数都不动', Object.keys(skillClipsForRow(b, null) || {}).length === 1 && Number(b.skill_gen_count) === 1);
  // 到了形象履历上限（12 张不同的图）→ 不清零，只退作废那单扣的段数
  for (let i = 0; i < 12; i++) await db.query(`INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public) VALUES ($1, $2, 'generated_image', $3, true)`, [PID, P.O[0], 'pets/ddd/h' + i + '.png']);
  await db.query(`UPDATE pets SET skill_gen_count = 3, pending_skill_job = 'job-2', pending_skill_n = 1 WHERE id = $1`, [PID]);
  await patch({ imageUrl: 'pets/ddd/new2.png' });
  const c = await row();
  check('1-3 换图次数到上限：不清零，只把作废那单扣的 1 段退回（3 → 2）', Number(c.skill_gen_count) === 2 && c.pending_skill_job === null && skillClipsForRow(c, null) === null, 'used=' + c.skill_gen_count);
}

section('4-8 / 5-11 家人能为「家人可见」日常传配图');
{
  const uploadApi = (await imp('/api/media/upload.js')).default;
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const up = (who, assetType) => call(uploadApi, { method: 'POST', headers: H(who), body: { petId: 'dog1', dataUrl: png, assetType } });
  const famPost = await up('M1', 'post_image');
  check('4-8 家人传日常配图（post_image）：不再被挡（Forbidden）', famPost.status !== 403 && !/Forbidden/.test(JSON.stringify(famPost.body || '')), `status=${famPost.status}`);
  for (const t of ['generated_image', 'avatar', 'original_photo', 'home_bg']) {
    const r = await up('M1', t);
    check(`4-8 家人传 ${t}（换形象 / 背景）照旧只给主人 → 403`, r.status === 403, `status=${r.status}`);
  }
  const s = await up('S', 'post_image');
  check('4-8 路人传配图 → 403', s.status === 403);
}

section('5-18 / 5-9 家人记一笔：只对新记推；问候页给主人和其他家人各一条');
{
  const healthApi = (await imp('/api/pet/health.js')).default;
  const rec = (who, entry) => call(healthApi, { method: 'POST', headers: H(who), body: { petId: 'dog1', ops: [{ op: 'upsert', kind: 'weights', entry }] } });
  const recNotes = async (to) => Number((await db.query(`SELECT count(*)::int AS n FROM social_notifications WHERE type = 'family_record' AND target_owner_id = $1`, [to])).rows[0].n);
  pushes.length = 0;
  const r1 = await rec('M1', { id: 'w-audit-1', value: 5.2, unit: 'kg', date: '2026-10-13' });
  check('5-9 妈妈新记体重：记上了', r1.status === 200, JSON.stringify(r1.body).slice(0, 120));
  check('5-9 问候页：主人一条、爸爸一条、妈妈自己没有', (await recNotes(P.O[0])) === 1 && (await recNotes(P.M2[0])) === 1 && (await recNotes(P.M1[0])) === 0);
  check('5-9 微信照旧推主人一条', pushes.length === 1 && pushes[0].touser === P.O[1], 'pushes=' + pushes.length);
  await rec('M1', { id: 'w-audit-1', value: 5.4, unit: 'kg', date: '2026-10-13' });
  check('5-18 妈妈改自己记过的那条：不再推、问候不多', pushes.length === 1 && (await recNotes(P.O[0])) === 1, 'pushes=' + pushes.length);
  const inboxApi = (await imp('/api/social/inbox.js')).default;
  const ib = await call(inboxApi, { headers: H('O') });
  const txt = ((ib.body && ib.body.items) || []).map((i) => i.text);
  check('5-9 主人问候页那句：「妈妈给 豆丁丁 记了一笔：体重」', txt.includes('妈妈给 豆丁丁 记了一笔：体重'), JSON.stringify(txt).slice(0, 200));
}

section('4-24 / 5-19 打卡删了再记，当天不再推第二次');
{
  const checkinApi = (await imp('/api/pet/checkin.js')).default;
  const ck = (who, b) => call(checkinApi, { method: 'POST', headers: H(who), body: Object.assign({ petId: 'dog1' }, b) });
  pushes.length = 0;
  const a = await ck('M2', { op: 'check', kind: 'feed' });
  const after1 = pushes.length;
  check('4-24 爸爸今天第一次记喂饭：推了（主人和妈妈各一条）', a.body.created === true && after1 === 2, 'pushes=' + after1);
  await ck('M2', { op: 'remove', entryId: a.body.entryId });
  await sleep(10);
  // 60 秒防连点：把刚才那条的时间挪到两分钟前，模拟隔了一会儿再记
  const b = await ck('M2', { op: 'check', kind: 'feed' });
  await db.query(`UPDATE pet_checkins SET at = now() - interval '2 minutes' WHERE id = $1`, [b.body.entryId]);
  await ck('M2', { op: 'remove', entryId: b.body.entryId });
  await ck('M2', { op: 'check', kind: 'feed' });
  check('4-24 删了再记（两次）：当天不再推第二次', pushes.length === after1, 'pushes=' + pushes.length);
}

section('1-5 移出的家人，问候页不再顶着旧称呼');
{
  await db.query(`INSERT INTO social_notifications (target_owner_id, target_pet_id, type, actor_user_id, subject_id, dedupe_key)
                  VALUES ($1, 'dog1', 'family_checkin', $2, 'walk', 'audit-1-5')`, [P.O[0], P.M2[0]]);
  const inboxApi = (await imp('/api/social/inbox.js')).default;
  const textOf = async () => ((await call(inboxApi, { headers: H('O') })).body.items || []).map((i) => i.text).filter((t) => /遛了弯/.test(t));
  check('1-5 爸爸还在家时：「爸爸带 豆丁丁 遛了弯」', (await textOf()).includes('爸爸带 豆丁丁 遛了弯'), JSON.stringify(await textOf()));
  await db.query(`UPDATE pet_members SET status = 'removed', ended_at = now() WHERE pet_id = 'dog1' AND user_id = $1`, [P.M2[0]]);
  const t2 = await textOf();
  check('1-5 爸爸被移出后：称呼退回「家里人」', t2.includes('家里人带 豆丁丁 遛了弯') && !t2.some((t) => t.startsWith('爸爸')), JSON.stringify(t2));
  await db.query(`UPDATE pet_members SET status = 'active', ended_at = NULL WHERE pet_id = 'dog1' AND user_id = $1`, [P.M2[0]]);
}

section('3-1 藏起来的宠物：拿着牌 / 走丢开着时，只回「联系主人」那一块');
{
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile, bio, image_url) VALUES ('dog3', $1, '团团', 'dog', 'ready', '{}', '爱晒太阳', 'pets/dog3/a.png')`, [P.O[0]]);
  await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ('TAG-H3', 'bound', 'dog3', $1, now())`, [P.O[0]]);
  const { getOwnerContact } = await imp('/lib/owner.js');
  await getOwnerContact(P.O[0]); // 建表
  await db.query(`INSERT INTO owner_contacts (user_id, phone) VALUES ($1, '13800001111') ON CONFLICT (user_id) DO UPDATE SET phone = EXCLUDED.phone`, [P.O[0]]);
  await db.query(`UPDATE pets SET hidden_at = now() WHERE id = 'dog3'`);
  const pubApi = (await imp('/api/pet/public.js')).default;
  const get = (who, query) => call(pubApi, { headers: H(who), query });
  const plain = await get('S', { petId: 'dog3' });
  check('3-1 路人点分享链接（没拿牌）：照旧 404', plain.status === 404);
  const withTag = await get('S', { petId: 'dog3', tag: 'TAG-H3' });
  const b = withTag.body || {};
  check('3-1 拿着牌扫：200、只回联系那一块（tagContact 有、名字有）', withTag.status === 200 && b.contactOnly === true && b.name === '团团' && !!(b.tagContact && b.tagContact.masked), JSON.stringify(b).slice(0, 200));
  check('3-1 照片、简介、本领一样都不给', !/dog3\/a\.png/.test(JSON.stringify(b)) && b.bio === '' && Array.isArray(b.skills) && !b.skills.length && b.idleWebp === '');
  const wrongTag = await get('S', { petId: 'dog3', tag: 'TAG-A1' });
  check('3-1 拿别的牌（绑的不是这只）：404', wrongTag.status === 404);
  await db.query(`UPDATE pets SET profile = $1 WHERE id = 'dog3'`, [JSON.stringify({ lost: { on: true, phone: '13900002222', until: new Date(Date.now() + 86400000).toISOString() } })]);
  const lostOn = await get('S', { petId: 'dog3' });
  check('3-1 走丢求助开着：转发链接进来的人也能看到走丢那块联系方式', lostOn.status === 200 && lostOn.body.contactOnly === true && lostOn.body.lost && lostOn.body.lost.phone === '13900002222');
  const owner = await get('O', { petId: 'dog3' });
  check('3-1 主人自己看：照常整页（不是只回联系那块）', owner.status === 200 && !owner.body.contactOnly && owner.body.bio === '爱晒太阳');
}

section('顺带 · 下单挂的宠物必须是自己的');
{
  const { createOrder } = await imp('/lib/orders.js');
  const o1 = await createOrder(P.S[0], { skuId: 'nfc-silicone', petId: 'dog1' });
  check('路人拿豆丁丁的 id 下单：单照常下，但不挂豆丁丁（卡不住主人交接）', o1 && o1.petId === null, o1 && o1.petId);
  const o2 = await createOrder(P.O[0], { skuId: 'nfc-silicone', petId: 'dog1' });
  check('主人给自己的豆丁丁下单：照常挂上', o2 && o2.petId === 'dog1');
  await db.query(`UPDATE orders SET status = 'canceled' WHERE id = ANY($1::uuid[])`, [[o1.id, o2.id]]);
}

section('2-8 新人两个请求同时建号：拿到同一个人、不留空号');
{
  const { findOrCreateUserByIdentity } = await imp('/lib/users.js');
  const before = Number((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n);
  const [a, b] = await Promise.all([
    findOrCreateUserByIdentity('wx-openid', 'oAuditRaceNewcomer00099', { verified: true }),
    findOrCreateUserByIdentity('wx-openid', 'oAuditRaceNewcomer00099', { verified: true }),
  ]);
  const after = Number((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n);
  check('2-8 两个请求拿到的是同一个号', a && a === b, `${a} / ${b}`);
  check('2-8 只多了一个号（没留空号）', after === before + 1, `${before} → ${after}`);
}

section('2-6 朋友点开邀请卡不扣名额；建好第一只才扣、才算');
{
  const inviteApi = (await imp('/api/invite/index.js')).default;
  const { settleInviteOnFirstPet } = await imp('/lib/invite-settle.js');
  const { findOrCreateUserByIdentity } = await imp('/lib/users.js');
  const X = await findOrCreateUserByIdentity('wx-openid', 'oAuditInviteeXyz000077', { verified: true });
  const quota = async () => Number((await db.query('SELECT COALESCE(invite_quota, 5) AS q FROM users WHERE id = $1', [P.O[0]])).rows[0].q);
  const count = async () => (await call(inviteApi, { headers: H('O') })).body.invitedCount;
  const q0 = await quota();
  const r = await call(inviteApi, { method: 'POST', headers: { 'x-wx-openid': 'oAuditInviteeXyz000077' }, body: { inviterId: P.O[0] } });
  check('2-6 朋友点开：关系记上了', r.body.ok === true && r.body.accepted === true, JSON.stringify(r.body));
  check('2-6 点开那一下：名额不扣、不算「带进来一位」', (await quota()) === q0 && (await count()) === 0);
  check('2-6 建好第一只：这时才扣一个名额、算一位', (await settleInviteOnFirstPet(X)) === true && (await quota()) === q0 - 1 && (await count()) === 1);
  check('2-6 再建第二只（再调一次）：不重复扣', (await settleInviteOnFirstPet(X)) === false && (await quota()) === q0 - 1);
  const src = readFileSync(ROOT + '/api/pets/index.js', 'utf8');
  check('2-6 建档接口：名下 0 只时（第一只）才去结算邀请', /if \(!ownPets\.length\) \{ try \{ await settleInviteOnFirstPet\(userId\)/.test(src));
}

section('3-5 / 6-4 挂牌送的那份：牌和宠物都没领过才送；一块牌只能建一次档');
{
  const T = await imp('/lib/pet-tag.js');
  const { getPetById } = await imp('/lib/pets.js');
  const { tagUsableForEntry } = await imp('/lib/entry-ticket.js');
  const { canGenerateVideo } = await imp('/lib/pet-unlock.js');
  for (const [id, name] of [['g1a', '阿黄'], ['g1b', '阿白']]) {
    await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ($1, $2, $3, 'dog', 'ready', '{}')`, [id, P.O[0], name]);
  }
  await db.query(`INSERT INTO pet_tags (tag_id, status) VALUES ('TAG-G1', 'unbound'), ('TAG-G2', 'unbound')`);
  const gift = async (pid) => (await getPetById(pid)).giftClaimed;
  const gen = async (pid) => { const p = await getPetById(pid); return canGenerateVideo({ unlimited: false, unlocked: p.animUnlocked && p.giftClaimed !== false }); };
  await T.bindTag('TAG-G1', 'g1a', P.O[0]);
  check('3-5 新牌绑阿黄：阿黄领到那份、能生成', (await gift('g1a')) === true && (await gen('g1a')) === true);
  await T.unbindTag('TAG-G1', P.O[0]);
  await T.bindTag('TAG-G1', 'g1b', P.O[0]);
  const pb = await getPetById('g1b');
  check('3-5 同一块牌解绑再绑阿白：阿白绑着牌（已挂牌照旧），但不再送、不能白生成', pb.animUnlocked === true && pb.giftClaimed === false && (await gen('g1b')) === false);
  await T.bindTag('TAG-G2', 'g1a', P.O[0]);
  const g2 = (await db.query(`SELECT gift_pet_id FROM pet_tags WHERE tag_id = 'TAG-G2'`)).rows[0].gift_pet_id;
  check('3-5 阿黄换一块新牌（牌丢了那种）：不再送第二份（新牌也没被用掉）', g2 === null);
  await T.unbindTag('TAG-G2', P.O[0]);
  await T.bindTag('TAG-G2', 'g1b', P.O[0]);
  check('3-5 那块没送过的新牌绑阿白：阿白这才领到', (await gift('g1b')) === true);
  await db.query(`INSERT INTO pet_tags (tag_id, status, entry_used_at) VALUES ('TAG-E1', 'unbound', now()), ('TAG-E2', 'unbound', NULL)`);
  check('3-5 入场券：建过一次档的牌不能再当入场券；没用过的可以', (await tagUsableForEntry('TAG-E1', P.O[0])) === false && (await tagUsableForEntry('TAG-E2', P.O[0])) === true);
  // 存量补记（lib/db.js 启动时跑）：上线那一刻已经绑着牌、两边都没记的 → 记上；已经送过的牌不再记给别的只
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('g9', $1, '老用户的', 'dog', 'ready', '{}')`, [P.O[0]]);
  await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ('TAG-B9', 'bound', 'g9', $1, now())`, [P.O[0]]);
  const backfill = stmts.filter((q) => /^UPDATE (pet_tags g SET gift_pet_id|pets p SET gift_tag_id)/.test(q));
  for (const q of backfill) await db.exec(q);
  for (const q of backfill) await db.exec(q); // 再跑一遍：幂等
  check('3-5 存量补记：上线时已经绑着牌的老用户照旧有那份（跑两遍也一样）', backfill.length === 2 && (await gift('g9')) === true
    && (await db.query(`SELECT gift_pet_id FROM pet_tags WHERE tag_id = 'TAG-G1'`)).rows[0].gift_pet_id === 'g1a', 'stmts=' + backfill.length);
}

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
