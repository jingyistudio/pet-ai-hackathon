/**
 * 家人一起养 · 到期提醒也发给家人 —— 验收（2026-09-30 · 第二期 2e · CARE_SHARING_PLAN §3「提醒」+ §10.2）
 *
 * 跑法：node scripts/test-family-reminders.mjs   （pglite 跑真 SQL；微信发送换成替身，绝不真发）
 *
 *   ① 疫苗快到了：主人和开着提醒的家人各收一条（家人那条落点也是这只）
 *   ② 第二晚：不重复发给同一个人
 *   ③ 家人自己关了提醒：不发；陌生人关不了别人的
 *   ④ 家人没点过「允许」（43101）：不记，下一晚他有票了照样收到
 *   ⑤ 家人今晚已经收到自己家那只的：让掉，明晚再收
 *   ⑥ 谁点了「已经做了」（记了一条新的、下次日期往后挪）：两边都不再推这件
 *   ⑦ 被移除的家人：不再收
 *   ⑧ 回执：famScanned 等于各出口之和
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-quota-free-tier / test-handoff-flow）——
const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
let m; const stmts = [];
while ((m = re.exec(body))) stmts.push((m[2] ?? m[3] ?? m[4]).trim());
for (const s of stmts) await db.exec(s);

// —— 用 loader 把 lib/db.js 换成 pglite 版；顺手顶掉会出网的发送和会塞种子数据的启动准备 ——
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
  if (o.openid === 'o-nosub' || o.openid === 'o-nosub2') return { ok: false, reason: 'wx_error', errcode: 43101 };
  // ⑬⑭ 用：「时好时坏」的通道——globalThis.__CHANNEL_OK__[openid] 为真之前一律「哪条路都没走通」
  if (/^o-flaky/.test(o.openid) && !(globalThis.__CHANNEL_OK__ || {})[o.openid]) return { ok: false, reason: 'no_channel' };
  // ⑨ 用：微信答复了但拒了（41030 页面不存在——真实 wx-subscribe 会归成 no_channel 且带 errcode）/ 哪条路都没走通（没有 errcode）
  if (o.openid === 'o-reject') return { ok: false, reason: 'no_channel', errcode: 41030, errmsg: 'invalid page' };
  if (o.openid === 'o-down') return { ok: false, reason: 'no_channel' };
  return { ok: true, source: 'stub' };
}
export default { sendSubscribeMessage };
`;
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
// 成长提醒现生成招呼会调豆包 + 内容安全（出网）→ 顶掉，给一句固定的（⑨ 那几只本来就不该现生成，这是保险）
const copyStub = 'export async function reminderOpenerSafe() { return "测试招呼"; }\nexport default { reminderOpenerSafe };\n';
// 2026-09-22 加了「节气 / 节假日 / 生日」那一段：它按【今天的真实日期】判断，放着不管的话，
//   这份测试赶上节气、节日前后跑就会多出几条推送、数就乱了。这里一律当「今天不是什么日子」；
//   那一段自己的验收在 scripts/test-reminders-moment.mjs（日期写死在测试里）。
const momentStub = 'export function momentCandidates() { return { list: [], hold: null }; }\nexport function buildMoment() { return null; }\nexport default { momentCandidates, buildMoment };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/wx-subscribe.js').href]: subStub,
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/reminder-copy.js').href]: copyStub,
    [pathToFileURL(ROOT + '/lib/calendar-moments.js').href]: momentStub,
  },
} });

process.env.CRON_KEY = 'test-cron-key';
process.env.ADMIN_KEY = 'test-admin-key';
delete process.env.ADMIN_OPENIDS;

const cron = (await import(pathToFileURL(ROOT + '/api/cron/send-reminders.js').href)).default;
// 2026-09-16 加了「默认养护日程」那一段之后：它和「一周没来」都落在宠物主页那一页，
//   openid 和 page 都分不开，只能靠句子分。下面凡是只想数「一周没来」的地方都先滤掉它。
const { ROUTINE_ITEMS, RECORD_PROMPT } = await import(pathToFileURL(ROOT + '/lib/routine-care.js').href);
const ROUTINE_LINES = new Set([...ROUTINE_ITEMS.cat, ...ROUTINE_ITEMS.dog, RECORD_PROMPT].map((i) => i.line));
const notRoutine = (s) => !ROUTINE_LINES.has(((s.data || {}).thing6 || {}).value);

// —— 假 req / res（handler 只用得到这几样）——
function call(handler, { method = 'GET', query = {}, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/' };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}


let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const U = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const q = (text, params) => db.query(text, params || []);
async function mkUser(n, openid) {
  await q('INSERT INTO users (id) VALUES ($1)', [U(n)]);
  if (openid) await q(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [U(n), openid]);
}
const ymd = (d) => new Date(Date.now() + 8 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);
const health = (next) => ({ vaccines: [{ id: 'v1', name: '狂犬', date: ymd(-360), next }] });
await mkUser(1, 'o-owner'); await mkUser(2, 'o-mom'); await mkUser(3, 'o-nosub'); await mkUser(4, null); await mkUser(5, 'o-dad');
await q(`INSERT INTO pets (id, owner_id, name, species, profile) VALUES ('p1', $1, '豆豆', 'dog', $2::jsonb)`, [U(1), JSON.stringify({ health: health(ymd(2)) })]);
await q(`INSERT INTO pets (id, owner_id, name, species, profile) VALUES ('p9', $1, '妈妈家的', 'cat', $2::jsonb)`, [U(2), JSON.stringify({ health: health(ymd(1)) })]);
const addMember = (u, slot, prefs = {}) => q("INSERT INTO pet_members (pet_id, user_id, label, slot, via, prefs) VALUES ('p1', $1, '家里人', $2, 'link', $3::jsonb)", [U(u), slot, JSON.stringify(prefs)]);
await addMember(3, 1); await addMember(4, 2); await addMember(5, 3);

const run = async () => { globalThis.__SENT__ = []; const r = await call(cron, { query: { key: 'test-cron-key' } }); return r; };
const sentTo = (openid, petId) => (globalThis.__SENT__ || []).filter((x) => x.openid === openid && (!petId || String(x.page || '').includes(petId)));
const invariant = (b) => b.famScanned === b.famPushed + b.famOff + b.famNoOpenid + b.famCapped + b.famDone + b.famLocal + b.famNoSub + b.famRejected + b.famNoChannel;

console.log('\n── ① 疫苗快到了 ──');
let r = await run();
check('跑通', r.status === 200, `status=${r.status} ${String(JSON.stringify(r.body)).slice(0, 200)}`);
check('主人收到一条', sentTo('o-owner', 'p1').length === 1);
check('爸爸（家人、有票）收到一条，点开是豆豆那一页', sentTo('o-dad', 'p1').length === 1, JSON.stringify(sentTo('o-dad').map((x) => x.page)));
check('  点开落的是家人版首页，不是主人那页（排 bug 5-13）', (sentTo('o-dad', 'p1')[0] || {}).page === 'pages/pet/pet?role=family&petId=p1', JSON.stringify(sentTo('o-dad').map((x) => x.page)));
check('没 openid 的家人：数进「没 openid」', r.body.famNoOpenid === 1);
check('没点过「允许」的家人：数进「没票」', r.body.famNoSub === 1);
check('回执不变式：famScanned＝各出口之和', invariant(r.body), JSON.stringify(r.body));
check('妈妈自己那只的主人提醒照发（她不是 p1 的家人）', sentTo('o-mom', 'p9').length === 1);

console.log('\n── ② 第二晚 ──');
r = await run();
check('主人、爸爸都不再收同一件', !sentTo('o-owner', 'p1').length && !sentTo('o-dad', 'p1').length);
check('  爸爸那边数进「都发过了」', r.body.famDone >= 1 && invariant(r.body), JSON.stringify(r.body));

console.log('\n── ③ 自己关了 ──');
await q("UPDATE pet_members SET prefs = '{\"due\":false}' WHERE user_id = $1", [U(5)]);
await q("UPDATE pets SET profile = $1::jsonb WHERE id = 'p1'", [JSON.stringify({ health: health(ymd(3)) })]);   // 换了下次日期＝新的一件
r = await run();
check('主人收到新的这件', sentTo('o-owner', 'p1').length === 1);
check('爸爸关了：不发，数进「自己关了」', !sentTo('o-dad', 'p1').length && r.body.famOff === 1);
await q("UPDATE pet_members SET prefs = '{}' WHERE user_id = $1", [U(5)]);

console.log('\n── ④ 没票的那位后来有票了 ──');
await q("UPDATE user_identities SET provider_uid = 'o-nosub-now-ok' WHERE user_id = $1", [U(3)]);
r = await run();
check('没票那晚没记下来，这晚照样收到（同一件）', sentTo('o-nosub-now-ok', 'p1').length === 1);
check('  爸爸也收到这件（刚开回来）', sentTo('o-dad', 'p1').length === 1);

console.log('\n── ⑤ 一个人一晚一条 ──');
await addMember(2, 4);
await q("UPDATE pets SET profile = $1::jsonb, updated_at = now() + interval '1 hour' WHERE id = 'p9'", [JSON.stringify({ health: health(ymd(0)) })]);
await q("UPDATE pets SET profile = $1::jsonb, updated_at = now() WHERE id = 'p1'", [JSON.stringify({ health: health(ymd(1)) })]);
r = await run();
check('妈妈今晚只收到一条', sentTo('o-mom').length === 1, JSON.stringify(sentTo('o-mom').map((x) => x.page)));
check('  另一条让掉了（数进「让掉」），不记，明晚再来', r.body.famCapped + r.body.dueCapped >= 1 && invariant(r.body), JSON.stringify(r.body));
r = await run();
check('第二晚妈妈收到让掉的那条', sentTo('o-mom').length === 1);

console.log('\n── ⑥ 谁做了都关掉 ──');
await q("UPDATE pets SET profile = $1::jsonb WHERE id = 'p1'", [JSON.stringify({ health: { vaccines: [{ id: 'v1', name: '狂犬', date: ymd(-360), next: ymd(1) }, { id: 'v2', name: '狂犬', date: ymd(0), next: ymd(365), by: { uid: U(5) } }] } })]);
r = await run();
check('爸爸记了「已经打了」（下次日期挪到明年）：谁都不再收这件', !sentTo('o-owner', 'p1').length && !sentTo('o-dad', 'p1').length && !sentTo('o-mom', 'p1').length);

console.log('\n── ⑦ 被移除的 ──');
await q("UPDATE pets SET profile = $1::jsonb WHERE id = 'p1'", [JSON.stringify({ health: health(ymd(2)) })]);
await q("UPDATE pets SET profile = jsonb_set(profile, '{health,vaccines,0,next}', to_jsonb($1::text)) WHERE id = 'p1'", [ymd(-1)]);
await q("UPDATE pet_members SET status = 'removed' WHERE user_id = $1", [U(5)]);
r = await run();
check('爸爸被移除之后：不再收', !sentTo('o-dad').length);
check('  主人照收', sentTo('o-owner', 'p1').length === 1);

console.log('\n── ⑧ 急停 ──');
await q("UPDATE pets SET profile = jsonb_set(profile, '{health,vaccines,0,next}', to_jsonb($1::text)) WHERE id = 'p1'", [ymd(-2)]);
process.env.PET_FAMILY_ENABLED = 'false';
r = await run();
check('PET_FAMILY_ENABLED=false：家人一条都不发，主人照发', r.body.famScanned === 0 && !sentTo('o-mom', 'p1').length && sentTo('o-owner', 'p1').length === 1, JSON.stringify(r.body));
delete process.env.PET_FAMILY_ENABLED;

console.log('\n── ⑯ 主人没票（43101）：到期日 + 3 天之内每晚都再试，过了才放弃（排 bug 1-4 后半 · 2026-10-13）──');
await mkUser(20, 'o-nosub2');
await q(`INSERT INTO pets (id, owner_id, name, species, profile) VALUES ('p20', $1, '没票的', 'dog', $2::jsonb)`, [U(20), JSON.stringify({ health: health(ymd(2)) })]);
const dueRow = async () => (await q(`SELECT pushed_at, push_channel FROM pet_reminders WHERE pet_id = 'p20' AND dedupe_key LIKE 'due:%' ORDER BY created_at DESC LIMIT 1`)).rows[0];
r = await run();
let d0 = await dueRow();
check('还有 2 天到期、主人没票：这晚发不出去，但不标「不再推」', sentTo('o-nosub2', 'p20').length === 1 && d0 && d0.pushed_at === null, JSON.stringify(d0));
r = await run();
check('  第二晚照样再试一次', sentTo('o-nosub2', 'p20').length === 1);
await q("UPDATE pets SET profile = $1::jsonb, updated_at = now() WHERE id = 'p20'", [JSON.stringify({ health: health(ymd(-5)) })]);
r = await run();
d0 = await dueRow();
check('过期 5 天（过了 3 天宽限）还没票：标 no_sub、不再推', d0 && d0.pushed_at !== null && d0.push_channel === 'no_sub', JSON.stringify(d0));

console.log(`\n${fails ? '❌ ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
