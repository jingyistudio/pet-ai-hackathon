/**
 * 家人分工打卡「今天谁做了什么」—— 端到端（2026-10-07 · 入场券批 F · 测试 13 / 12 的打卡那半）
 *
 * 跑法：node scripts/test-pet-checkins.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 * 用 pglite 跑真实 ensureSchema + 真实 api/pet/checkin.js + api/social/inbox.js。
 * 🔴 不连线上库、不真发微信：把全局 fetch 换成记账的假货，只数「本来要推几条」。
 *
 *   K1  门：主人、家人进得来；路人 404
 *   K2  格子按物种：狗＝喂饭 / 遛弯 / 喂药（有在吃的药才有）；猫没药＝喂饭 / 铲屎
 *   K3  点一下：显示「你」/ 主人那边看到「妈妈」；第二个人再点同一项＝再记一条（G1：一天能记好几条）
 *   K4  两个家人同时点同一项 → 两条都记上（G1）；同一个人 60 秒内连点算一次
 *   K5  删只能删自己记的（op:remove 按 entry id；老体验版 op:undo 删自己最新那条）
 *   K6  不在格子里的项（狗的铲屎）不收
 *   K7  主人改打卡项、家人那边跟着变；家人改不了；null 回到默认
 *   K8  问候页：主人看到「妈妈给 豆丁丁 喂了饭」；家人看到「主人带 豆丁丁 遛了弯」
 *   K9  微信推送一人一只一天最多一条；做的人自己不推
 *   K10 第二天清零（换一天就是空的）；按天按人数得出「几个人在记」
 *   K11 服务端落了 family_checkin 埋点
 *   G1  （2026-10-12）老字段 done/who/at/mine 还在（取最新那条，1.3.0–1.3.2 不坏）；最近 7 天主人和家人能看、路人 404；
 *       问候页每记一条出一条、删了那条跟着收；老库带唯一约束的表跑一遍新的建表语句后能存多条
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
process.env.FAMILY_NOTE_TMPL = process.env.FAMILY_NOTE_TMPL || 'tmpl-family-test'; // 家人类推送单独模板（排 bug 1-4）：测试里配一个假的，才推得出去

// 假微信：只记账
const pushes = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('api.weixin.qq.com')) {
    if (u.includes('subscribe/send')) { try { pushes.push(JSON.parse(opts.body)); } catch { pushes.push({}); } }
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(url, opts);
};

const checkinApi = (await import(pathToFileURL(ROOT + '/api/pet/checkin.js').href)).default;
const inboxApi = (await import(pathToFileURL(ROOT + '/api/social/inbox.js').href)).default;
const { cstDay } = await import(pathToFileURL(ROOT + '/lib/social-notify.js').href);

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

const P = {
  O:  ['c0000000-0000-4000-8000-000000000001', 'oCheckinOwnerAbCdEfGh01'],
  M1: ['c0000000-0000-4000-8000-000000000002', 'oCheckinMomAbCdEfGhIj02'],
  M2: ['c0000000-0000-4000-8000-000000000003', 'oCheckinDadAbCdEfGhIj03'],
  S:  ['c0000000-0000-4000-8000-000000000004', 'oCheckinStrangerAbCdE04'],
};
for (const [id, openid] of Object.values(P)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('dog1', $1, '豆丁丁', 'dog', 'ready', $2)`,
  [P.O[0], JSON.stringify({ health: { medications: [{ id: 'm1', name: '驱虫药' }] } })]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status) VALUES ('cat1', $1, '咪咪', 'cat', 'ready')`, [P.O[0]]);
for (const [who, label, slot] of [['M1', '妈妈', 1], ['M2', '爸爸', 2]]) {
  for (const pet of ['dog1', 'cat1']) {
    await db.query(`INSERT INTO pet_members (pet_id, user_id, label, slot, via) VALUES ($1, $2, $3, $4, 'link')`, [pet, P[who][0], label, slot]);
  }
}
const H = (w) => ({ 'x-wx-openid': P[w][1] });
const get = (w, petId = 'dog1') => call(checkinApi, { headers: H(w), query: { petId } });
const post = (w, b) => call(checkinApi, { method: 'POST', headers: H(w), body: { petId: 'dog1', ...b } });
const item = (r, kind) => (r.body.items || []).find((i) => i.kind === kind) || {};

// K1
check('K1 主人进得来', (await get('O')).status === 200);
check('K1 家人进得来', (await get('M1')).status === 200);
check('K1 路人 404', (await get('S')).status === 404);

// K2
const g = await get('O');
check('K2 狗＝喂饭 / 遛弯 / 喂药', JSON.stringify(g.body.items.map((i) => i.kind)) === '["feed","walk","med"]', JSON.stringify(g.body.items.map((i) => i.kind)));
check('K2 主人多带设置', g.body.settings && g.body.settings.isDefault === true);
const gc = await get('O', 'cat1');
check('K2 猫没药＝喂饭 / 铲屎（喂药不出现）', JSON.stringify(gc.body.items.map((i) => i.kind)) === '["feed","litter"]', JSON.stringify(gc.body.items.map((i) => i.kind)));
check('K2 家人那份不带设置', !(await get('M1')).body.settings);

// K3 + K9
pushes.length = 0;
const c1 = await post('M1', { op: 'check', kind: 'feed' });
check('K3 妈妈点喂饭 → 记上了，自己那边显示「你」，回 entryId', c1.body.created === true && !!c1.body.entryId && item(c1, 'feed').who === '你' && item(c1, 'feed').mine === true);
check('K3 主人那边显示「妈妈」', item(await get('O'), 'feed').who === '妈妈');
const c2 = await post('M2', { op: 'check', kind: 'feed' });
const f2 = item(c2, 'feed');
check('K3 爸爸再点同一项 → 再记一条：今天 2 次，最新那条是爸爸（自己那边显示「你」）', c2.body.created === true && f2.count === 2 && f2.who === '你' && f2.entries[1].who === '妈妈', JSON.stringify(f2));
check('G1 老字段还在（done / who / at / mine 取最新那条）', f2.done === true && typeof f2.at === 'string' && f2.mine === true);
check('K9 妈妈记一次 → 推给主人和爸爸两条；爸爸再记 → 主人今天已经收过、妈妈今天第一次收（共 3 条）', pushes.length === 3 && !pushes.slice(0, 2).some((p) => p.touser === P.M1[1]) && pushes[2].touser === P.M1[1], String(pushes.length));
await post('O', { op: 'check', kind: 'walk' });
check('K9 主人再记一项 → 妈妈、爸爸今天都收过了，不再推', pushes.length === 3, String(pushes.length));
const [vO, vM, vD] = await Promise.all([get('O'), get('M1'), get('M2')]);
const who = (r) => ['feed', 'walk'].map((k) => item(r, k).entries.map((e) => e.who + (e.mine ? '*' : '')).join(',')).join(' / ');
check('G1 称呼按看的人换：主人「爸爸,妈妈 / 你*」、妈妈「爸爸,你* / 主人」、爸爸「你*,妈妈 / 主人」（* = 自己记的）',
  who(vO) === '爸爸,妈妈 / 你*' && who(vM) === '爸爸,你* / 主人' && who(vD) === '你*,妈妈 / 主人', [who(vO), who(vM), who(vD)].join(' | '));

// K4
const [x, y] = await Promise.all([post('M1', { op: 'check', kind: 'med' }), post('M2', { op: 'check', kind: 'med' })]);
const n = Number((await db.query(`SELECT count(*)::int AS n FROM pet_checkins WHERE pet_id='dog1' AND kind='med'`)).rows[0].n);
check('K4 两人同时点喂药 → 两条都记上', n === 2 && x.body.created && y.body.created, String(n));
const d1 = await post('M1', { op: 'check', kind: 'med' });
const n2 = Number((await db.query(`SELECT count(*)::int AS n FROM pet_checkins WHERE pet_id='dog1' AND kind='med'`)).rows[0].n);
check('K4 妈妈 60 秒内又点一下 → 算一次（dup，回刚才那条，不新建）', d1.body.created === false && d1.body.dup === true && d1.body.entryId === x.body.entryId && n2 === 2);

// K5
check('K5 别人记的删不了（妈妈删爸爸那条）', (await post('M1', { op: 'remove', entryId: y.body.entryId })).body.removed === false);
check('K5 乱填的 entryId 不收', (await post('M1', { op: 'remove', entryId: 'x' })).body.removed === false);
const rm = await post('M2', { op: 'remove', entryId: y.body.entryId });
check('K5 自己记的能删（爸爸删自己那条）→ 喂药剩 1 次、是妈妈', rm.body.removed === true && item(rm, 'med').count === 1 && item(rm, 'med').entries[0].who === '妈妈');
const u = await post('M1', { op: 'undo', kind: 'med' });
check('K5 老体验版 op:undo＝删自己今天这件最新那条 → 喂药没了', u.body.undone === true && item(u, 'med').done === false && item(u, 'med').count === 0);

// K6
const bad = await post('M1', { op: 'check', kind: 'litter' });
check('K6 狗的铲屎不收', bad.body.code === 'bad_kind');

// K7
check('K7 家人改不了打卡项', (await post('M1', { op: 'kinds', kinds: ['feed'] })).status === 403);
const k1 = await post('O', { op: 'kinds', kinds: ['feed', 'walk'] });
check('K7 主人改成喂饭 / 遛弯', JSON.stringify(k1.body.items.map((i) => i.kind)) === '["feed","walk"]' && k1.body.settings.isDefault === false);
check('K7 家人那边跟着变', JSON.stringify((await get('M1')).body.items.map((i) => i.kind)) === '["feed","walk"]');
const k2 = await post('O', { op: 'kinds', kinds: null });
check('K7 null 回到按物种默认', k2.body.settings.isDefault === true && k2.body.items.length === 3);

// K8 问候页
const ib = await call(inboxApi, { headers: H('O') });
const texts = ((ib.body && ib.body.items) || []).map((i) => i.text);
check('K8 主人问候页有「妈妈给 豆丁丁 喂了饭」', texts.includes('妈妈给 豆丁丁 喂了饭'), JSON.stringify(texts));
const ib2 = await call(inboxApi, { headers: H('M2') });
const t2 = ((ib2.body && ib2.body.items) || []).map((i) => i.text);
check('K8 爸爸问候页有「主人带 豆丁丁 遛了弯」', t2.includes('主人带 豆丁丁 遛了弯'), JSON.stringify(t2));
check('K8 主人自己打的卡不出现在主人问候页', !texts.some((t) => t.includes('遛了弯')));
check('K8 撤回的喂药不留在问候页', !texts.some((t) => t.includes('喂了药')) && !t2.some((t) => t.includes('喂了药')));
check('G1 问候页每记一条出一条（主人那边：妈妈、爸爸各喂了一次饭 → 两条）', texts.filter((t) => t.includes('喂了饭')).length === 2, JSON.stringify(texts));

// G1 最近 7 天
const wk = (w) => call(checkinApi, { headers: H(w), query: { petId: 'dog1', view: 'week' } });
const wO = await wk('O');
const todayRow = wO.body.days && wO.body.days[0];
const feedToday = todayRow && todayRow.items.find((i) => i.kind === 'feed');
check('G1 最近 7 天：主人看得到，7 天、今天在最前，今天喂饭 2 条（按时间先后：妈妈、爸爸）',
  wO.status === 200 && wO.body.days.length === 7 && todayRow.day === wO.body.today && feedToday.entries.length === 2 && feedToday.entries[0].who === '妈妈' && feedToday.entries[1].who === '爸爸',
  JSON.stringify(feedToday));
const wM = await wk('M1');
const feedM = wM.body.days[0].items.find((i) => i.kind === 'feed');
check('G1 最近 7 天：家人看得到（自己那条显示「你」）', wM.status === 200 && feedM.entries[0].who === '你');
check('G1 最近 7 天：路人 404', (await wk('S')).status === 404);
check('G1 最近 7 天不算连续天数、不打分（回包里没有 streak / score / rate）', !/streak|score|rate/i.test(JSON.stringify(wO.body)));

// K10
const today = cstDay();
const statN = Number((await db.query(`SELECT count(DISTINCT by_user)::int AS n FROM pet_checkins WHERE pet_id='dog1' AND day=$1::date`, [today])).rows[0].n);
check('K10 按天按人数得出今天几个人在记（妈妈 + 爸爸 + 主人 = 3；G1 起爸爸那次喂饭也是一条）', statN === 3, String(statN));
await db.query(`UPDATE pet_checkins SET day = day - 1 WHERE pet_id='dog1'`);
const next = await get('O');
check('K10 换一天 → 格子全空', next.body.items.every((i) => !i.done && i.count === 0));
const wY = await wk('O');
check('G1 换一天以后，昨天的记录在「最近 7 天」第二天里', (wY.body.days[1].items.find((i) => i.kind === 'feed') || {}).entries.length === 2);

// K11
const ev = Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name='family_checkin'`)).rows[0].n);
check('K11 服务端落了 family_checkin 埋点', ev >= 3, String(ev));

// G1 老库迁移：带 UNIQUE (pet_id, day, kind) 的老表，跑一遍现在的建表语句后能存多条
{
  const old = new PGlite();
  await old.exec(`CREATE TABLE pet_checkins (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), pet_id TEXT NOT NULL, day DATE NOT NULL, kind TEXT NOT NULL, by_user UUID, at TIMESTAMPTZ DEFAULT now(), UNIQUE (pet_id, day, kind))`);
  let blocked = false;
  await old.exec(`INSERT INTO pet_checkins (pet_id, day, kind) VALUES ('p', '2026-10-12', 'feed')`);
  try { await old.exec(`INSERT INTO pet_checkins (pet_id, day, kind) VALUES ('p', '2026-10-12', 'feed')`); } catch (e) { blocked = true; }
  for (const st of stmts.filter((q) => /pet_checkins/.test(q))) await old.exec(st);
  await old.exec(`INSERT INTO pet_checkins (pet_id, day, kind) VALUES ('p', '2026-10-12', 'feed')`);
  const cnt = Number((await old.query(`SELECT count(*)::int AS n FROM pet_checkins`)).rows[0].n);
  const idx = (await old.query(`SELECT indexname FROM pg_indexes WHERE tablename = 'pet_checkins'`)).rows.map((r) => r.indexname);
  check('G1 老库：迁移前同一天同一件第二条被挡，迁移后能存（2 条）、(pet_id, day) 索引在', blocked && cnt === 2 && idx.includes('idx_pet_checkins_pet_day'), JSON.stringify({ blocked, cnt, idx }));
}

globalThis.fetch = realFetch;
console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
