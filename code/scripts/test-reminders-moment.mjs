/**
 *
 * 跑法：node scripts/test-reminders-moment.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实 api/cron/send-reminders.js。
 * 🔴 不连线上库、不真发微信：lib/wx-subscribe.js 被替身顶掉，只记下「本来会发给谁、发了什么」。
 *    「今天是几号」写死在测试里（globalThis.__MOMENT_TODAY__）：lib/calendar-moments.js 被一层薄壳包住，
 *    壳里照调真的那一份，只是把日期换成测试给的——不然这份测试在不同日子跑，结果会不一样。
 *
 *   ① 2026-09-23（中秋国庆那几天）：来过的猫狗主人收到一条；一家两只只收一条、说给最近更新的那只；
 *      通知那句 ≤20 字、落到做照护卡那页、带是哪一只；站内落一行 kind='moment'
 *   ② 六条护栏：30 天没来的、商家待售的、没被领走的、被藏起来的、只养异宠的，都不进这一段；
 *   ③ 生日排在节日前面；接下来几天要过生日的，这几天先不说别的（名额留给生日）
 *   ④ 没 openid 只留站内那条；没票（43101）标 no_sub；被拒（41030）不标、明天再试
 *   ⑤ 第一晚没走通、第二晚补上，复用同一行、站内不攒两条
 *   ⑥ 同一天再跑一次，一条都不重复
 *   ⑦ 今天不是什么日子（2026-10-01）：一条都不发，也不碰库
 *   ⑧ 回执：这一段「看过几个 = 各出口加起来」
 *
 * ⚠️ 边界：pglite 单连接串行；验的是查询口径和应用层逻辑，不是真库的性能与并发。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-reminders-lapse）——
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
const subStub = `
globalThis.__SENT__ = globalThis.__SENT__ || [];
export async function sendSubscribeMessage(o) {
  globalThis.__SENT__.push(o);
  if (o.openid === 'o-nosub') return { ok: false, reason: 'wx_error', errcode: 43101 };
  if (o.openid === 'o-reject') return { ok: false, reason: 'no_channel', errcode: 41030, errmsg: 'invalid page' };
  if (/^o-flaky/.test(o.openid) && !(globalThis.__CHANNEL_OK__ || {})[o.openid]) return { ok: false, reason: 'no_channel' };
  return { ok: true, source: 'stub' };
}
export default { sendSubscribeMessage };
`;
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
const copyStub = 'export async function reminderOpenerSafe() { return "测试招呼"; }\nexport default { reminderOpenerSafe };\n';
// 日期壳：照调真的 lib/calendar-moments.js（URL 带 ?real 就不会再被这层替掉），只把「今天」换成测试给的
const REAL = pathToFileURL(ROOT + '/lib/calendar-moments.js').href;
const momentWrap = `
import * as real from '${REAL}?real';
const day = (t) => globalThis.__MOMENT_TODAY__ || t;
export function momentCandidates(pets, today) { return real.momentCandidates(pets, day(today)); }
export function buildMoment(pet, occ, today) { return real.buildMoment(pet, occ, day(today)); }
export default { momentCandidates, buildMoment };
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/wx-subscribe.js').href]: subStub,
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/reminder-copy.js').href]: copyStub,
    [REAL]: momentWrap,
  },
} });

process.env.CRON_KEY = 'test-cron-key';
const cron = (await import(pathToFileURL(ROOT + '/api/cron/send-reminders.js').href)).default;
const { MOMENT_TEXTS } = await import(REAL + '?real');

function call(handler, { method = 'GET', query = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query, headers: { host: 'localhost' }, url: '/' };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

// —— 造数据 ——
//   每只都：昨天刚建档 + 记过一针疫苗（没有下次日期）→ 「默认养护日程」「到期」「成长」「一周没来」几段都不会插进来，
//   这份测试只看节日那一段。例外是 M（故意让「到期」那段今晚先推一条）。
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const q = (text, params) => db.query(text, params || []);
const cnToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const QUIET = { health: { vaccines: [{ name: '猫三联', date: '2026-08-01' }] } };
async function mkUser(n, openid) {
  await q(`INSERT INTO users (id, created_at) VALUES ($1, now() - interval '100 days')`, [U(n)]);
  if (openid) await q(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [U(n), openid]);
}
async function mkPet(id, ownerN, { species = 'cat', breed = null, profile = QUIET, provision = {}, status = 'ready', updatedDaysAgo = 1, hidden = false } = {}) {
  await q(`INSERT INTO pets (id, owner_id, name, species, breed, profile, provision, status, created_at, updated_at, hidden_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, now() - interval '1 day', now() - ($9 || ' days')::interval,
                   CASE WHEN $10 THEN now() ELSE NULL END)`,
    [id, U(ownerN), '宝宝' + id, species, breed, JSON.stringify(profile), JSON.stringify(provision), status, String(updatedDaysAgo), hidden]);
}
async function visit(n, daysAgo) {
  await q(`INSERT INTO events (event_name, user_id, created_at) VALUES ('app_open', $1, now() - ($2 || ' days')::interval)`, [U(n), String(daysAgo)]);
}
await db.exec(`CREATE TABLE IF NOT EXISTS pet_reminders (
  id BIGSERIAL PRIMARY KEY,
  pet_id TEXT NOT NULL, owner_id UUID NOT NULL, dedupe_key TEXT NOT NULL,
  kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  topics JSONB DEFAULT '[]'::jsonb, page TEXT,
  created_at TIMESTAMPTZ DEFAULT now(), read_at TIMESTAMPTZ,
  pushed_at TIMESTAMPTZ, push_channel TEXT,
  UNIQUE (pet_id, dedupe_key)
)`);

// A 一家两只、昨天来过：狗最近更新 → 节日那条说给狗
await mkUser(1, 'o-a'); await mkPet('ma-dog', 1, { species: 'dog', breed: '柯基', updatedDaysAgo: 1 }); await mkPet('ma-cat', 1, { updatedDaysAgo: 2 }); await visit(1, 1);
// B 70 天没来
await mkUser(2, 'o-b'); await mkPet('mb', 2); await visit(2, 70);
// C 名下只有商家待售的
await mkUser(3, 'o-c'); await mkPet('mc', 3, { provision: { batch: 'b', forMerchant: true } }); await visit(3, 1);
// D 被管理员藏起来的
await mkUser(4, 'o-d'); await mkPet('md', 4, { hidden: true }); await visit(4, 1);
// E 还没被领走的（provisioned）
await mkUser(5, 'o-e'); await mkPet('me', 5, { status: 'provisioned' }); await visit(5, 1);
// F 只养兔子
await mkUser(6, 'o-f'); await mkPet('mf', 6, { species: '兔子' }); await visit(6, 1);
// G 一天前刚收过一条到期提醒
await mkUser(7, 'o-g'); await mkPet('mg', 7); await visit(7, 1);
await q(`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, pushed_at, push_channel)
         VALUES ('mg', $1, 'due:x', 'due', 't', 'b', now() - interval '1 day', 'wechat')`, [U(7)]);
// H 这周已经收过两条节日提醒（6 天前、4 天前）→ 一周两条满了
await mkUser(8, 'o-h'); await mkPet('mh', 8); await visit(8, 1);
await q(`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, pushed_at, push_channel)
         VALUES ('mh', $1, 'moment:x1:2026-09-17', 'moment', 't', 'b', now() - interval '6 days', 'wechat'),
                ('mh', $1, 'moment:x2:2026-09-19', 'moment', 't', 'b', now() - interval '4 days', 'wechat')`, [U(8)]);
// H2 这周只收过一条（5 天前）→ 还能再收一条
await mkUser(16, 'o-h2'); await mkPet('mh2', 16); await visit(16, 1);
await q(`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, pushed_at, push_channel)
         VALUES ('mh2', $1, 'moment:bailu:2026-09-07', 'moment', 't', 'b', now() - interval '5 days', 'wechat')`, [U(16)]);
// I 没 openid
await mkUser(9, null); await mkPet('mi', 9); await visit(9, 1);
// J 没票
await mkUser(10, 'o-nosub'); await mkPet('mj', 10); await visit(10, 1);
// K 今天（9/23）过 3 岁生日 → 生日排在中秋国庆前面
await mkUser(11, 'o-k'); await mkPet('mk', 11, { breed: '布偶', profile: { ...QUIET, birthday: '2023-09-23' } }); await visit(11, 1);
// L 9/26 过生日 → 这几天先不说中秋国庆
await mkUser(12, 'o-l'); await mkPet('ml', 12, { profile: { ...QUIET, birthday: '2023-09-26' } }); await visit(12, 1);
// M 今晚「到期」那段先给他推了一条（狂犬今天到时间）→ 节日那条让掉
await mkUser(13, 'o-m'); await mkPet('mm', 13, { species: 'dog', profile: { health: { vaccines: [{ name: '狂犬疫苗', date: '2025-09-23', next: cnToday }] } } }); await visit(13, 1);
// N 通道时好时坏：第一晚没走通
await mkUser(14, 'o-flaky-n'); await mkPet('mn', 14); await visit(14, 1);
// Q 微信拒了（41030）
await mkUser(15, 'o-reject'); await mkPet('mq', 15); await visit(15, 1);

const MOMENT_LINES = new Set(Object.values(MOMENT_TEXTS).flatMap((t) => Object.values(t.line)));
const isMoment = (s) => { const v = ((s.data || {}).thing6 || {}).value || ''; return MOMENT_LINES.has(v) || /^我\d+岁啦/.test(v); };
const momentSent = () => (globalThis.__SENT__ || []).filter(isMoment);
const invariant = (b) => b.momentScanned === b.momentPushed + b.momentNone + b.momentHeld + b.momentDone + b.momentRecent
  + b.momentCapped + b.momentNoOpenid + b.momentNoSub + b.momentRejected + b.momentNoChannel;
const exits = (b) => JSON.stringify({ scanned: b.momentScanned, pushed: b.momentPushed, none: b.momentNone, held: b.momentHeld, done: b.momentDone,
  recent: b.momentRecent, capped: b.momentCapped, noOpenid: b.momentNoOpenid, noSub: b.momentNoSub, rejected: b.momentRejected, noChannel: b.momentNoChannel });

// ═══ 第一晚：2026-09-23 ═══
globalThis.__MOMENT_TODAY__ = '2026-09-23';
globalThis.__SENT__ = [];
let r = await call(cron, { query: { key: 'test-cron-key' } });
check('第一晚跑通 → 200', r.status === 200, r.status === 'throw' ? String(r.body).slice(0, 600) : '');
let b = r.body || {};
let ms = momentSent();
const to = ms.map((s) => s.openid).sort();

console.log('\n── ① 中秋国庆 ──');
const a = ms.filter((s) => s.openid === 'o-a');
check('A 一家两只只收一条', a.length === 1, String(a.length));
check('  说给最近更新的那只（狗）、到做照护卡那页、带是哪一只',
  a[0] && a[0].data.thing5.value === '宝宝ma-dog' && a[0].page === 'pkg-shop/boarding/boarding?petId=ma-dog', a[0] && a[0].page);
check('  那一句是「中秋国庆要出门？我的照护卡先写好」、≤20 字',
  a[0] && a[0].data.thing6.value === '中秋国庆要出门？我的照护卡先写好' && a[0].data.thing6.value.length <= 20);
const rowA = (await q(`SELECT * FROM pet_reminders WHERE owner_id = $1 AND kind = 'moment'`, [U(1)])).rows;
check('  站内落一行 kind=moment、去重键带中秋那天、标 wechat',
  rowA.length === 1 && rowA[0].dedupe_key === 'moment:shuangjie:2026-09-25' && rowA[0].push_channel === 'wechat' && rowA[0].pet_id === 'ma-dog',
  JSON.stringify(rowA.map((x) => [x.pet_id, x.dedupe_key, x.push_channel])));

console.log('\n── ② 六条护栏 ──');
for (const [n, who] of [['o-b', 'B 70 天没来'], ['o-c', 'C 商家待售'], ['o-d', 'D 被藏起来'], ['o-e', 'E 没被领走'], ['o-f', 'F 只养兔子'],
  ['o-g', 'G 一天前刚收过一条'], ['o-h', 'H 这周已经收过两条节日提醒'], ['o-m', 'M 今晚已经收到到期那条']]) {
  check(`${who} → 不发节日那条`, !to.includes(n));
}
check('M 今晚确实先收到了到期那条（让掉是因为它，不是别的）', (globalThis.__SENT__ || []).some((s) => s.openid === 'o-m' && /狂犬/.test(s.data.thing6.value)));
const notScanned = (await q(`SELECT count(*)::int AS n FROM pet_reminders WHERE kind = 'moment' AND owner_id = ANY($1::uuid[])`, [[2, 3, 4, 5, 6].map(U)])).rows[0].n;
check('B C D E F 一行都没落（根本没进这一段）', notScanned === 0);
check('H2 这周只收过一条（5 天前）：还能再收一条（一周两条）', ms.filter((s) => s.openid === 'o-h2').length === 1);

console.log('\n── ③ 生日 ──');
const k = ms.filter((s) => s.openid === 'o-k');
check('K 今天 3 岁：收到的是生日那句，不是中秋国庆', k.length === 1 && k[0].data.thing6.value === '我3岁啦，谢谢你一直陪着我' && k[0].page === 'pages/pet/pet?petId=mk',
  k[0] && k[0].data.thing6.value);
check('L 9/26 过生日：这几天先不说中秋国庆', !to.includes('o-l'));

console.log('\n── ④ 没 openid / 没票 / 被拒 ──');
const rowI = (await q(`SELECT * FROM pet_reminders WHERE owner_id = $1 AND kind = 'moment'`, [U(9)])).rows;
check('I 没 openid：只落站内那一行、不标记', rowI.length === 1 && rowI[0].pushed_at === null);
const rowJ = (await q(`SELECT * FROM pet_reminders WHERE owner_id = $1 AND kind = 'moment'`, [U(10)])).rows;
check('J 没票：标 no_sub', rowJ.length === 1 && rowJ[0].push_channel === 'no_sub');
const rowQ = (await q(`SELECT * FROM pet_reminders WHERE owner_id = $1 AND kind = 'moment'`, [U(15)])).rows;
check('Q 微信拒了：不标、留着明天再试', rowQ.length === 1 && rowQ[0].pushed_at === null);

console.log('\n── ⑧ 回执（第一晚）──');
check('看过几个 = 各出口加起来', invariant(b), exits(b));
check('各出口的数对得上：发 3（A、K、H2）· 让给生日 1（L）· 近期收过 2（G、H）· 今晚已收 1（M）· 没 openid 1 · 没票 1 · 被拒 1 · 没走通 1（N）',
  b.momentPushed === 3 && b.momentHeld === 1 && b.momentRecent === 2 && b.momentCapped === 1 && b.momentNoOpenid === 1
  && b.momentNoSub === 1 && b.momentRejected === 1 && b.momentNoChannel === 1 && b.momentScanned === 11, exits(b));
check('回执 sent 把这一段算进去', b.sent >= b.momentPushed + 1);

// ═══ 第二晚（同一个日子再跑一次，N 的通道好了）═══
console.log('\n── ⑤⑥ 第二次跑 ──');
globalThis.__SENT__ = [];
globalThis.__CHANNEL_OK__ = { 'o-flaky-n': true };
r = await call(cron, { query: { key: 'test-cron-key' } });
b = r.body || {};
ms = momentSent();
check('N 第二次补上了', ms.filter((s) => s.openid === 'o-flaky-n').length === 1);
const rowN = (await q(`SELECT * FROM pet_reminders WHERE owner_id = $1 AND kind = 'moment'`, [U(14)])).rows;
check('  复用第一晚那一行，站内没攒两条', rowN.length === 1 && rowN[0].push_channel === 'wechat', String(rowN.length));
check('A、K 不重复', !ms.some((s) => s.openid === 'o-a' || s.openid === 'o-k'));
check('第二次：看过几个 = 各出口加起来', invariant(b), exits(b));

// ═══ 今天不是什么日子 ═══
console.log('\n── ⑦ 平常日子 ──');
globalThis.__MOMENT_TODAY__ = '2026-10-01';
globalThis.__SENT__ = [];
const before = (await q(`SELECT count(*)::int AS n FROM pet_reminders WHERE kind = 'moment'`)).rows[0].n;
r = await call(cron, { query: { key: 'test-cron-key' } });
b = r.body || {};
const after = (await q(`SELECT count(*)::int AS n FROM pet_reminders WHERE kind = 'moment'`)).rows[0].n;
check('10/1 不在任何窗口里：一条都不发、一行都不落', momentSent().length === 0 && after === before && b.momentPushed === 0);
check('  每个人都走「今天没什么日子」那个出口', b.momentNone === b.momentScanned && invariant(b), exits(b));

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
