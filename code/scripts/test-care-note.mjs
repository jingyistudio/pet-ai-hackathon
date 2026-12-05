/**
 *
 * 跑法：node scripts/test-care-note.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * pglite 跑真实 ensureSchema + 真实接口文件：api/pet/care-note.js · api/pet/boarding.js · api/pet/boarding-assistant.js ·
 *   api/me/index.js · api/social/inbox.js。出网只接住两处：api.weixin.qq.com（内容安全）、豆包（卡上小助手）。🔴 不连线上库。
 *
 *   ② 挡住的：什么都没点也没写 → 400；内容安全判违规 → 拒；内容安全没审成（skipped）→ 拒；
 *   ③ 卡作废 / 过期 / 宠物已经交给新主人 → expired，什么都没写进去
 *   ④ 限频：同一张卡一分钟第 7 次 → 429
 *   ⑤ 卡上看得到：这张卡生效以来、没被隐藏的；更早那张卡的、别的主人名下的都不混进来
 *   ⑥ 主人：看全部（带 hidden）、隐藏 / 恢复一条；不是主人 403、没登录 401、不是这只的记录 404
 *   ⑦ 「我的」页：托人照看中那一行带上「今天记了几笔」（隐藏的不算）；站内消息按天合并成一句
 *   ⑧ 照护卡本身：带 health（还剩几天、这几天要做的、在吃的药、医院）+ notes；体重 / 不舒服 / 便便不带
 *   ⑩ 换新卡以后：新卡看不到旧卡那几天的，旧卡再记被拒，主人那边的记录都还在
 *
 * ⚠️ 边界：SOURCE_GATE=off（测试里没有微信网关戳，来源闸另有 test:security 管）；pglite 单连接串行。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';
import vm from 'node:vm';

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
process.env.ARK_API_KEY = 'test-ark-key'; // 卡上小助手没钥匙会直接回「还没准备好」，这里给个假的，请求被下面的假 fetch 接住
delete process.env.ADMIN_OPENIDS;
delete process.env.WECHAT_APP_SECRET;
delete process.env.WX_APP_SECRET;

// —— 假出网：内容安全（SEC.mode 控制放行 / 判违规 / 没审成）+ 豆包（记下 system 提示，好查事实块里有什么）——
const SEC = { mode: 'pass', calls: [] };
const ARK = { calls: [] };
const realFetch = globalThis.fetch;
const jsonRes = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const s = String(url);
  if (s.indexOf('api.weixin.qq.com') >= 0) {
    const u = new URL(s);
    const b = JSON.parse(opts.body || '{}');
    if (u.pathname === '/wxa/msg_sec_check') {
      SEC.calls.push(b);
      if (SEC.mode === 'down') return jsonRes({ errcode: 48001, errmsg: 'api unauthorized' });
      const risky = SEC.mode === 'risky';
      return jsonRes({ errcode: 0, errmsg: 'ok', result: { suggest: risky ? 'risky' : 'pass', label: risky ? 20001 : 100 } });
    }
    return jsonRes({ errcode: 0, errmsg: 'ok' });
  }
  if (s.indexOf('/chat/completions') >= 0) {
    ARK.calls.push(JSON.parse(opts.body || '{}'));
    return jsonRes({ choices: [{ message: { content: '{"reply":"今天的饭都吃完啦，放心","urgent":false}' } }] });
  }
  return realFetch(url, opts);
};

const imp = async (p) => (await import(pathToFileURL(ROOT + p).href));
const noteApi = (await imp('/api/pet/care-note.js')).default;
const cardApi = (await imp('/api/pet/boarding.js')).default;
const askApi = (await imp('/api/pet/boarding-assistant.js')).default;
const meApi = (await imp('/api/me/index.js')).default;
const inboxApi = (await imp('/api/social/inbox.js')).default;
const { createOrReuseBoardingToken, revokeBoardingTokens, boardingTokenKey } = await imp('/lib/boarding.js');
const careNotes = await imp('/lib/care-notes.js');

// —— 假 req / res（同 test-pet-hide）——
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
const brief = (r) => `status=${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;

// —— 日期：和后端一样按北京时间算「今天」——
const TODAY = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const plus = (n) => { const [y, mo, d] = TODAY.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, d) + n * 86400000).toISOString().slice(0, 10); };
const md = (ymd) => `${+ymd.slice(5, 7)}月${+ymd.slice(8, 10)}日`;

// —— 造数据 ——
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const OWNER = U(1), FRIEND = U(2), NEW_OWNER = U(3), OTHER_OWNER = U(4);
const O = { owner: 'oCareOwnerAbCdEfGhIjKlMnOpQr1', friend: 'oCareFriendAbCdEfGhIjKlMnOpQ2', other: 'oCareOtherOwAbCdEfGhIjKlMnOp4' };
await db.query('INSERT INTO users (id) VALUES ($1), ($2), ($3), ($4)', [OWNER, FRIEND, NEW_OWNER, OTHER_OWNER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2), ($3, 'wx-openid', $4), ($5, 'wx-openid', $6)`,
  [OWNER, O.owner, FRIEND, O.friend, OTHER_OWNER, O.other]);
const card = { feeding: '一天两顿', careLine: '疫苗/驱虫：做卡那天的旧快照', owner: { phone: '13800000000' } };
const health = {
  vaccines: [
    { id: 'v1', name: '狂犬', date: plus(-400), next: plus(-35) },   // 去年那针：同名只看最新 → 不该出现
    { id: 'v2', name: '狂犬', date: plus(-30), next: plus(335) },    // 最新那针：离下次还远，不进「这几天要做的」
    { id: 'v3', name: '六联', date: plus(-360), next: plus(5) },     // 卡到期前要到期 → 进
  ],
  deworming: [{ id: 'd1', name: '体内驱虫', date: plus(-87), next: plus(3) }],
  cares: [{ id: 'c1', name: '洗澡', date: plus(-10), next: plus(20) }], // 卡到期之后才到期 → 健康要点里有，这几天要做的里没有
  medications: [{ id: 'm1', name: '阿莫西林', dosage: '半片', cycle: '每天两次' }],
  allergies: '鸡肉', history: '去年做过绝育', vetName: '安安宠物医院', vetPhone: '0571-88888888',
  weights: [{ id: 'w1', value: 12, date: plus(-3) }],             // 下面三类照护卡不带
  symptoms: [{ id: 's1', tags: ['呕吐'], date: plus(-2) }],
  poops: [{ id: 'p1', date: plus(-1), shape: 'soft' }],
};
const pet = (id, owner, name, profile) => db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ($1, $2, $3, 'dog', 'ready', $4::jsonb)`,
  [id, owner, name, JSON.stringify(profile || { boarding: card })]);
await pet('cn1', OWNER, '豆豆', { boarding: card, health });
await pet('cnB', OWNER, '小挡');
await pet('cnR', OWNER, '小频');
await pet('cn3', OWNER, '要交出去的');
await pet('cn4', OWNER, '卡作废的');
await pet('cn2', OTHER_OWNER, '别家的');

const asOwner = { 'x-wx-openid': O.owner };
const asFriend = { 'x-wx-openid': O.friend };
const ip = (n) => ({ 'x-forwarded-for': '10.9.0.' + n });
const post = (b, headers = {}) => call(noteApi, { method: 'POST', body: b, headers });
const countNotes = async (petId) => (await db.query('SELECT count(*)::int AS n FROM care_notes WHERE pet_id = $1', [petId])).rows[0].n;

// ① 朋友记一笔
const T1 = (await createOrReuseBoardingToken('cn1', OWNER, 7)).token;
const longText = '今天很乖，晚上散步二十分钟回来就睡了'.repeat(4);
let r = await post({ token: T1, items: { ate: 'all', poop: 'soft', walked: true, med: true, mood: 'good', hack: 'x', ate2: 'none' }, text: longText, label: '朋友' }, Object.assign({}, asFriend, ip(1)));
check('① 朋友记一笔 → ok', r.status === 200 && r.body.ok === true && r.body.note, brief(r));
const n1 = (r.body && r.body.note) || {};
check('① 点选项只认白名单（5 个，不认识的键丢掉）', JSON.stringify(Object.keys(n1.items || {}).sort()) === JSON.stringify(['ate', 'med', 'mood', 'poop', 'walked']), JSON.stringify(n1.items));
check('① 那句话截到 60 字、称呼照存', Array.from(n1.text || '').length === 60 && n1.label === '朋友', `len=${Array.from(n1.text || '').length}`);
check('① 界面上的一行字后端拼好了', n1.itemsText === '吃完了 · 便便偏软 · 遛过了 · 喂过药了 · 精神很好', n1.itemsText);
check('① 那句话送了内容安全（带对方 openid，只用这一下）；预设称呼没送', SEC.calls.length === 1 && SEC.calls[0].openid === O.friend && SEC.calls[0].content === n1.text, JSON.stringify(SEC.calls[0] || null).slice(0, 160));
let rows = (await db.query('SELECT * FROM care_notes WHERE pet_id = $1', ['cn1'])).rows;
check('① 库里：记在这位主人名下、带卡的摘要、没有任何微信身份', rows.length === 1 && rows[0].owner_id === OWNER && rows[0].token_key === boardingTokenKey(T1)
  && rows[0].author_kind === 'sitter' && JSON.stringify(rows[0]).indexOf(O.friend) < 0 && !Object.keys(rows[0]).some((k) => /openid|user/i.test(k)), JSON.stringify(Object.keys(rows[0] || {})));
r = await post({ token: T1, items: { ate: 'some' }, label: '家人' }, ip(1));
check('① 只有点选项 + 预设称呼也能记（第二笔）', r.status === 200 && r.body.ok === true && r.body.note.label === '家人' && SEC.calls.length === 1, brief(r));
let notif = (await db.query(`SELECT * FROM social_notifications WHERE type = 'care_note' AND target_pet_id = 'cn1'`)).rows;
check('① 主人收到站内消息（按天合并成一条，记了 2 笔）', notif.length === 1 && notif[0].target_owner_id === OWNER && Number(notif[0].agg_count) === 2 && !notif[0].actor_user_id, JSON.stringify(notif[0] || null).slice(0, 160));
const ev = (await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'care_note_created' AND pet_id = 'cn1'`)).rows[0].n;
check('① 埋点 care_note_created 两条', ev === 2, `n=${ev}`);

// ② 挡住的（用另一只，别把 cn1 那张卡的限频额度用光）
const TB = (await createOrReuseBoardingToken('cnB', OWNER, 7)).token;
r = await post({ token: TB, items: { bogus: 1, ate: 'lots' }, text: '   ' }, ip(2));
check('② 什么都没点、也没写 → 400 empty', r.status === 400 && r.body.reason === 'empty', brief(r));
SEC.mode = 'risky';
r = await post({ token: TB, items: { ate: 'some' }, text: '一句不太好的话' }, ip(2));
check('② 内容安全判违规 → 拒，没写进去', r.status === 200 && r.body.ok === false && r.body.reason === 'security' && (await countNotes('cnB')) === 0, brief(r));
SEC.mode = 'down';
r = await post({ token: TB, items: { ate: 'some' }, text: '今天很好' }, ip(2));
check('② 内容安全没审成（skipped）→ 也拒（公开入口宁可拒）', r.status === 200 && r.body.ok === false && r.body.reason === 'security' && (await countNotes('cnB')) === 0, brief(r));
const secBefore = SEC.calls.length;
r = await post({ token: TB, items: { poop: 'normal' }, label: '邻居' }, ip(2));
check('② 审核挂着时：只有点选项 + 预设称呼照样能记（不送审）', r.status === 200 && r.body.ok === true && SEC.calls.length === secBefore, brief(r));
r = await post({ token: TB, items: { poop: 'normal' }, label: '隔壁王阿姨' }, ip(2));
check('② 自己写的称呼要送审（审核挂着 → 拒）', r.status === 200 && r.body.ok === false && r.body.reason === 'security' && SEC.calls.length === secBefore + 1, brief(r));
SEC.mode = 'pass';

// ③ 卡失效 / 宠物交出去了
const T4 = (await createOrReuseBoardingToken('cn4', OWNER, 7)).token;
await revokeBoardingTokens('cn4', OWNER);
r = await post({ token: T4, items: { ate: 'all' } }, ip(3));
check('③ 卡被主人作废 → expired', r.status === 200 && r.body.ok === false && r.body.reason === 'expired', brief(r));
const T4b = (await createOrReuseBoardingToken('cn4', OWNER, 7)).token;
await db.query(`UPDATE boarding_tokens SET expires_at = now() - interval '1 minute' WHERE pet_id = 'cn4' AND status = 'active'`);
r = await post({ token: T4b, items: { ate: 'all' } }, ip(3));
check('③ 卡过期 → expired', r.status === 200 && r.body.reason === 'expired' && (await countNotes('cn4')) === 0, brief(r));
const T3 = (await createOrReuseBoardingToken('cn3', OWNER, 7)).token;
await db.query(`UPDATE pets SET owner_id = $1 WHERE id = 'cn3'`, [NEW_OWNER]);
r = await post({ token: T3, items: { ate: 'all' } }, ip(3));
check('③ 宠物已经交给新主人、卡还是旧主人发的 → expired，不落进新主人名下', r.status === 200 && r.body.reason === 'expired' && (await countNotes('cn3')) === 0, brief(r));
r = await post({ token: 'no-such-token', items: { ate: 'all' } }, ip(3));
check('③ 乱写的 token → expired', r.status === 200 && r.body.reason === 'expired', brief(r));
r = await post({ items: { ate: 'all' } }, ip(3));
check('③ 不带 token → 400', r.status === 400, brief(r));

// ④ 限频：同一张卡一分钟最多 6 次（跨了分钟边界就换张卡重来一次）
let codes = null;
for (let attempt = 0; attempt < 2 && !codes; attempt++) {
  await revokeBoardingTokens('cnR', OWNER);
  const TR = (await createOrReuseBoardingToken('cnR', OWNER, 7)).token;
  const b0 = Math.floor(Date.now() / 60000);
  const got = [];
  for (let i = 0; i < 7; i++) {
    const x = await post({ token: TR, items: { ate: 'all' } }, ip(4));
    got.push(x.status === 200 && x.body && x.body.ok ? 'ok' : x.status);
  }
  if (Math.floor(Date.now() / 60000) === b0) codes = got;
}
check('④ 同一张卡一分钟第 7 次 → 429（前 6 次都记上）', codes && codes.slice(0, 6).every((c) => c === 'ok') && codes[6] === 429, JSON.stringify(codes));

// ⑤ 卡上看得到的范围
await db.query(`INSERT INTO care_notes (pet_id, owner_id, token_key, author_label, items, text, created_at)
  VALUES ('cn1', $1, 'old-card-key', '朋友', '{"ate":"none"}'::jsonb, '上一张卡那几天记的', now() - interval '10 days')`, [OWNER]);
await db.query(`INSERT INTO care_notes (pet_id, owner_id, token_key, author_label, items, text)
  VALUES ('cn1', $1, 'prev-owner-key', '朋友', '{}'::jsonb, '上一任主人那时候记的')`, [OTHER_OWNER]);
r = await call(noteApi, { query: { token: T1 }, headers: ip(5) });
let texts = ((r.body && r.body.items) || []).map((x) => x.text || x.itemsText);
check('⑤ 卡上：这张卡生效以来的两笔都在，新的在前', r.status === 200 && r.body.ok && r.body.items.length === 2 && r.body.items[0].label === '家人', brief(r));
check('⑤ 卡上：更早那张卡的、别的主人名下的都不混进来', !texts.some((t) => /上一张卡|上一任主人/.test(t)), JSON.stringify(texts));
check('⑤ 卡上：不带 hidden 字段、不带任何身份', r.body.items.every((x) => !('hidden' in x)) && JSON.stringify(r.body).indexOf(O.friend) < 0);

// ⑥ 主人
r = await call(noteApi, { query: { petId: 'cn1' }, headers: asOwner });
check('⑥ 主人看全部：3 笔（含上一张卡那笔），别的主人名下的不给', r.status === 200 && r.body.items.length === 3 && r.body.items.every((x) => x.hidden === false)
  && !r.body.items.some((x) => /上一任主人/.test(x.text)), brief(r));
const target = r.body.items.find((x) => x.label === '家人');
r = await call(noteApi, { query: { petId: 'cn1' }, headers: asFriend });
check('⑥ 不是主人看 → 403', r.status === 403, brief(r));
r = await call(noteApi, { query: { petId: 'cn1' } });
check('⑥ 没登录看 → 401', r.status === 401, brief(r));
r = await call(noteApi, { method: 'POST', body: { petId: 'cn1', hide: target.id }, headers: asFriend });
check('⑥ 不是主人隐藏 → 403', r.status === 403, brief(r));
r = await call(noteApi, { method: 'POST', body: { petId: 'cn1', hide: target.id }, headers: asOwner });
check('⑥ 主人隐藏一条 → ok', r.status === 200 && r.body.ok && r.body.hidden === true, brief(r));
r = await call(noteApi, { query: { token: T1 }, headers: ip(5) });
check('⑥ 隐藏以后卡上就看不到了', r.body.items.length === 1 && r.body.items[0].id !== target.id, brief(r));
r = await call(noteApi, { query: { petId: 'cn1' }, headers: asOwner });
check('⑥ 主人那边还在，标着隐藏', r.body.items.find((x) => x.id === target.id).hidden === true);
r = await call(noteApi, { method: 'POST', body: { petId: 'cn1', hide: '00000000-0000-4000-8000-00000000abcd' }, headers: asOwner });
check('⑥ 隐藏一条不存在的 → 404', r.status === 404, brief(r));
const prevOwnerNote = (await db.query(`SELECT id FROM care_notes WHERE owner_id = $1`, [OTHER_OWNER])).rows[0].id;
r = await call(noteApi, { method: 'POST', body: { petId: 'cn1', hide: prevOwnerNote }, headers: asOwner });
check('⑥ 别的主人名下那条，现在的主人动不了 → 404', r.status === 404, brief(r));

// ⑦ 「我的」页 + 站内消息
r = await call(meApi, { headers: asOwner });
let row = ((r.body && r.body.boardingOut) || []).find((x) => x.petId === 'cn1');
check('⑦ 托人照看中：豆豆今天记了 1 笔（隐藏的那笔不算、10 天前的不算、别的主人名下的不算）', row && row.notesToday === 1, JSON.stringify(row || r.body).slice(0, 200));
await call(noteApi, { method: 'POST', body: { petId: 'cn1', show: target.id }, headers: asOwner });
r = await call(meApi, { headers: asOwner });
row = ((r.body && r.body.boardingOut) || []).find((x) => x.petId === 'cn1');
check('⑦ 恢复之后变回 2 笔', row && row.notesToday === 2, JSON.stringify(row || null));
r = await call(inboxApi, { headers: asOwner });
const item = ((r.body && r.body.items) || []).find((x) => x.type === 'care_note' && x.petId === 'cn1');
check('⑦ 问候页：「朋友今天给 豆豆 记了 2 笔」，不点名', item && item.text === '朋友今天给 豆豆 记了 2 笔' && !item.actor, JSON.stringify(item || r.body).slice(0, 200));

// ⑧ 照护卡本身
r = await call(cardApi, { query: { token: T1 }, headers: ip(8) });
const h = (r.body && r.body.health) || {};
check('⑧ 照护卡 ready，带 health + notes', r.status === 200 && r.body.ready === true && !!r.body.health && Array.isArray(r.body.notes), brief(r));
check('⑧ 疫苗：同名只看最新那针，快到期的排前面，还剩几天是现算的', h.vaccines && h.vaccines.length === 2 && h.vaccines[0].name === '六联' && h.vaccines[0].days === 5
  && h.vaccines[0].due === '还有 5 天' && h.vaccines[1].name === '狂犬' && h.vaccines[1].next === plus(335), JSON.stringify(h.vaccines));
check('⑧ 驱虫 / 护理都在', h.deworming && h.deworming[0].days === 3 && h.cares && h.cares[0].name === '洗澡' && h.cares[0].days === 20);
const todoTexts = (h.todo || []).map((x) => x.text);
check('⑧ 这几天要做的：卡到期前要到期的（近的在前）+ 在吃的药；卡到期以后的不列', JSON.stringify(todoTexts) === JSON.stringify([`体内驱虫 · ${md(plus(3))}到期`, `六联 · ${md(plus(5))}到期`, '阿莫西林 半片 · 每天两次']), JSON.stringify(todoTexts));
check('⑧ 过敏 / 病史 / 医院电话都在', h.allergies === '鸡肉' && h.history === '去年做过绝育' && h.vet && h.vet.phone === '0571-88888888' && h.vet.name === '安安宠物医院');
const hs = JSON.stringify(h);
check('⑧ 体重 / 不舒服 / 便便一个都不带（对外范围不扩大）', !('weights' in h) && !('symptoms' in h) && !('poops' in h) && hs.indexOf('呕吐') < 0 && hs.indexOf('soft') < 0, Object.keys(h).join(','));
check('⑧ 老版本小程序用的 careLine 照留', r.body.boarding && r.body.boarding.careLine === card.careLine);
check('⑧ 卡上的照看记录：两笔、不带任何身份', r.body.notes.length === 2 && JSON.stringify(r.body.notes).indexOf(O.friend) < 0, JSON.stringify(r.body.notes).slice(0, 160));

// ⑨ 卡上小助手
r = await call(askApi, { method: 'POST', body: { token: T1, messages: [{ role: 'user', content: '今天喂过饭没有' }] }, headers: Object.assign({}, asFriend, ip(9)) });
const sys = (((ARK.calls[ARK.calls.length - 1] || {}).messages || [])[0] || {}).content || '';
check('⑨ 小助手照常答', r.status === 200 && r.body.ok === true, brief(r));
check('⑨ 事实块里带上「这几天的照看记录」：点选内容、那句话、称呼', sys.indexOf('【这几天的照看记录') >= 0 && sys.indexOf('吃完了 · 便便偏软') >= 0
  && sys.indexOf('今天很乖') >= 0 && sys.indexOf('家人记：吃了一些') >= 0, sys.slice(sys.indexOf('【这几天'), sys.indexOf('【这几天') + 160));
check('⑨ 不带任何身份、不带上一张卡和别的主人名下的', sys.indexOf(O.friend) < 0 && sys.indexOf('上一张卡') < 0 && sys.indexOf('上一任主人') < 0);
check('⑨ 护理记录也进了事实块（原来小助手读不到洗澡这类）', sys.indexOf('护理：洗澡') >= 0);

// ⑩ 换新卡
await revokeBoardingTokens('cn1', OWNER);
const T1b = (await createOrReuseBoardingToken('cn1', OWNER, 7)).token;
r = await call(noteApi, { query: { token: T1b }, headers: ip(10) });
check('⑩ 新卡看不到旧卡那几天的', r.status === 200 && r.body.ok && r.body.items.length === 0, brief(r));
r = await post({ token: T1, items: { ate: 'all' } }, ip(10));
check('⑩ 旧卡再记 → expired', r.status === 200 && r.body.reason === 'expired', brief(r));
r = await call(noteApi, { query: { petId: 'cn1' }, headers: asOwner });
check('⑩ 主人那边的记录都还在（3 笔）', r.status === 200 && r.body.items.length === 3, brief(r));

const server = readFileSync(ROOT + '/server.js', 'utf8');
check('⑪ server.js 路由表登记了 /api/pet/care-note', /'\/api\/pet\/care-note'\s*:\s*'api\/pet\/care-note\.js'/.test(server));
const surface = readFileSync(ROOT + '/lib/public-surface.js', 'utf8');
check('⑪ 不在公网白名单里（只从小程序网关来）', surface.indexOf('/api/pet/care-note') < 0);
const fe = ROOT + '/miniprogram/utils/care-note.js';
if (existsSync(fe)) {
  const box = { module: { exports: {} } };
  box.exports = box.module.exports;
  vm.runInNewContext(readFileSync(fe, 'utf8'), Object.assign(box, { require: () => ({}) }));
  const f = box.module.exports;
  const same = (k) => JSON.stringify(f[k]) === JSON.stringify(careNotes[k]);
  const keys = ['ITEM_CHOICES', 'ITEM_FLAGS', 'ITEM_ORDER', 'ITEM_LABELS', 'LABEL_PRESETS', 'MAX_TEXT', 'MAX_LABEL'];
  const bad = keys.filter((k) => !same(k));
  check('⑪ 前端 utils/care-note.js 的点选项、称呼、字数和后端逐字相同', !bad.length, bad.join(','));
} else {
  console.log('（⑪ 前端 utils/care-note.js 还没有，跳过对照）');
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
