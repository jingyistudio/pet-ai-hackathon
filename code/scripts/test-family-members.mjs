/**
 * 家人一起养 · 家人名单和加入申请 —— 验收（2026-09-30 · 第二期 2b · CARE_SHARING_PLAN §3 §10.2）
 *
 * 跑法：node scripts/test-family-members.mjs   （pglite 跑真 SQL，零成本、不连线上库）
 *
 *   ① 链接入口：主人发链接 → 家人申请 → 🔴 主人同意之前申请人拿不到宠物任何信息 → 同意后成了家人
 *   ② 扫牌入口：给的东西和链接一模一样；走丢广播期间扫牌发不了（链接照样行）
 *   ③ 拒绝 → 24 小时内发不了；拉黑 → 一直发不了，放开之后又能发；两种说法一样
 *   ④ 最多 5 个：第 6 个同意不了；库里唯一索引卡死同一个空位
 *   ⑤ 门：不是主人同意 / 拒绝 / 移除 / 发链接都不行；陌生人问这只 → 404 不带名字
 *   ⑥ 移除 / 退出：对方马上不在名单里；「移除，不再接收」之后发不了
 *   ⑦ 过期：72 小时没理 → 主人那边不再显示、申请人看到过期、同意不了
 *   ⑧ 好几张链接：同时开着都能用、最多 5 张、单张收回 / 全部收回、家人收不了
 *   ⑨ 交给新主人：家人全部移出、申请作废、链接收回、拉黑名单清掉（和换主人同一条语句）
 *   ⑩ 删宠物：家人 / 申请 / 链接 / 拉黑跟着没了
 *   ⑫ 家人自己的到期提醒开关（默认开）
 *   ⑬ 急停：PET_FAMILY_ENABLED=false → 503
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
const secStub = `
export async function checkText(content) { globalThis.__SEC_CALLS__ = (globalThis.__SEC_CALLS__ || 0) + 1; return { pass: !String(content).includes('坏') }; }
// 交接那条语句要动日常表（排 bug 5-3），lib/pet-transfer.js 会先加载 lib/social.js 建表——它还要这几个名字
export async function checkTexts(list) { return (list || []).map(() => ({ pass: true })); }
export async function mediaCheckAsync() { return { ok: true }; }
export function lastSecCheck() { return { state: 'stub' }; }
export default { checkText, checkTexts, mediaCheckAsync, lastSecCheck };
`;
const rateStub = 'export async function assertRateLimit() {}\nexport default { assertRateLimit };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/auth.js').href]: authStub,
    [pathToFileURL(ROOT + '/lib/safety-rate-limit.js').href]: rateStub,
    [pathToFileURL(ROOT + '/lib/wechat-sec.js').href]: secStub,
  },
} });

const handler = (await import(pathToFileURL(ROOT + '/api/pet/family.js').href)).default;
const T = await import(pathToFileURL(ROOT + '/lib/pet-transfer.js').href);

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


const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const OWNER = U(1), MOM = U(2), DAD = U(3), STRANGER = U(4), NEWOWNER = U(5);
const EXTRA = [6, 7, 8, 9].map(U).concat(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
for (const id of [OWNER, MOM, DAD, STRANGER, NEWOWNER, ...EXTRA]) await q('INSERT INTO users (id) VALUES ($1)', [id]);
await q(`INSERT INTO pets (id, owner_id, name, species, profile) VALUES
  ('p1', $1, '豆豆', 'dog', '{}'), ('p2', $1, '咪咪', 'cat', '{}'), ('p3', $2, '妈妈家的', 'cat', '{}')`, [OWNER, MOM]);
await q("INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ('TAG1', 'bound', 'p1', $1, now()), ('TAGFREE', 'unbound', NULL, NULL, NULL)", [OWNER]);

const get = (user, query) => call(user, { method: 'GET', query });
const post = (user, body) => call(user, { method: 'POST', body });
const noPetInfo = (r) => !JSON.stringify(r.body || {}).includes('豆豆') && !JSON.stringify(r.body || {}).includes('p1');
const statusOf = async (id) => (await q('SELECT status FROM pet_member_requests WHERE id = $1', [id])).rows[0]?.status;

section('① 链接入口');
let r = await post(OWNER, { op: 'invite', petId: 'p1' });
const link1 = r.body && r.body.invite && r.body.invite.token;
check('主人发了一张链接', r.status === 200 && !!link1, `status=${r.status} ${JSON.stringify(r.body)}`);
r = await get(OWNER, { petId: 'p1' });
check('主人再打开还能看到同一张（库里只存摘要 + 加密副本）', (r.body.invites || []).some((x) => x.token === link1));
check('  库里没有明文', !(await q('SELECT 1 FROM pet_member_invites WHERE token_hash = $1 OR token_ciphertext = $1', [link1])).rows.length);
r = await post(MOM, { op: 'request', invite: link1, label: '妈妈' });
const momReq = r.body && r.body.requestId;
check('家人点链接发申请 → 等主人同意', r.status === 200 && r.body.state === 'pending' && !!momReq, JSON.stringify(r.body));
check('🔴 发申请回来的东西里没有这只宠物的任何信息（名字、编号都没有）', noPetInfo(r), JSON.stringify(r.body));
r = await post(MOM, { op: 'request', invite: link1, label: '妈妈' });
check('同一个人再点一次：还是那一张申请，不重复', r.body.requestId === momReq);
r = await get(MOM, { mine: '1' });
check('🔴 申请人看自己的申请：等着呢，也不带宠物信息', r.body.requests[0].status === 'pending' && noPetInfo(r) && !r.body.memberships.length, JSON.stringify(r.body));
r = await get(MOM, { petId: 'p1' });
check('🔴 没同意之前直接问这只：404，也不带名字', r.status === 404 && noPetInfo(r), `status=${r.status}`);
r = await get(OWNER, { petId: 'p1' });
check('主人看得到这张申请、写着「妈妈」、从链接来的', r.body.requests.length === 1 && r.body.requests[0].label === '妈妈' && r.body.requests[0].via === 'link');
check('  还带着用的是哪张邀请（那张哪天发的）——谁都能自称妈妈（排 bug 5-4）', !!r.body.requests[0].inviteAt, JSON.stringify(r.body.requests[0]));
r = await post(OWNER, { op: 'approve', requestId: momReq });
check('主人同意 → 成了家人', r.status === 200 && r.body.member && r.body.member.label === '妈妈', JSON.stringify(r.body));
r = await get(MOM, { petId: 'p1' });
check('同意之后家人问这只：是家人', r.status === 200 && r.body.role === 'member' && r.body.me.label === '妈妈');
r = await get(MOM, { mine: '1' });
check('  自己的申请显示已同意、这时才带上是哪只', r.body.requests[0].status === 'approved' && r.body.requests[0].petId === 'p1' && r.body.memberships[0].petId === 'p1');
r = await post(MOM, { op: 'request', invite: link1 });
check('已经是家人再点链接：直接说是家人', r.body.state === 'member' && r.body.petId === 'p1');
r = await post(OWNER, { op: 'approve', requestId: momReq });
check('同一张申请再同意一次：409，不加第二遍', r.status === 409 && (await q("SELECT count(*)::int n FROM pet_members WHERE pet_id='p1' AND status='active'")).rows[0].n === 1);

section('② 扫牌入口');
r = await post(DAD, { op: 'request', tagId: 'TAG1', label: '爸爸' });
const dadReq = r.body.requestId;
check('扫牌发申请 → 和链接一样等主人同意', r.status === 200 && r.body.state === 'pending' && noPetInfo(r), JSON.stringify(r.body));
r = await get(OWNER, { petId: 'p1' });
check('主人那边写着从牌上来的', r.body.requests.some((x) => x.id === dadReq && x.via === 'tag'));
check('  扫牌来的没有邀请日期', r.body.requests.some((x) => x.id === dadReq && x.inviteAt === null));
await q(`UPDATE pets SET profile = jsonb_set(profile, '{lost}', $1::jsonb) WHERE id = 'p1'`, [JSON.stringify({ on: true, until: new Date(Date.now() + 86400000).toISOString() })]);
r = await post(STRANGER, { op: 'request', tagId: 'TAG1', label: '家里人' });
check('走丢广播期间扫牌：发不了（扫牌的多半是捡到的人），也不带信息', r.status === 404 && noPetInfo(r), `status=${r.status}`);
r = await post(STRANGER, { op: 'request', invite: link1, label: '家里人' });
const strangerReq = r.body.requestId;
check('  走丢期间主人发的链接照样能用', r.status === 200 && r.body.state === 'pending');
await q(`UPDATE pets SET profile = profile - 'lost' WHERE id = 'p1'`);
r = await post(STRANGER, { op: 'request', tagId: 'TAGFREE' });
const r2 = await post(STRANGER, { op: 'request', tagId: 'NOPE' });
const r3 = await post(STRANGER, { op: 'request', invite: 'not-a-real-invite' });
check('没绑的牌 / 不存在的牌 / 假链接：同一句话、同一个状态，分不出是哪种', r.status === 404 && r2.status === 404 && r3.status === 404 && r.body.error === r2.body.error && r2.body.error === r3.body.error);
r = await post(OWNER, { op: 'request', tagId: 'TAG1' });
check('主人扫自己的牌：告诉他是自己家的', r.status === 409 && r.body.own === true);

section('③ 拒绝 / 拉黑');
r = await post(OWNER, { op: 'reject', requestId: strangerReq });
check('主人拒绝', r.status === 200 && (await statusOf(strangerReq)) === 'rejected');
r = await post(STRANGER, { op: 'request', invite: link1 });
const heldMsg = r.body.error;
check('被拒 24 小时内再发：发不了', r.status === 409 && r.body.held === true, JSON.stringify(r.body));
r = await get(STRANGER, { mine: '1' });
check('  申请人看到的是「没通过」，不是「拒绝 / 拉黑」', r.body.requests.every((x) => x.status === 'declined' || x.status === 'pending') && noPetInfo(r), JSON.stringify(r.body));
await q("UPDATE pet_member_requests SET decided_at = now() - interval '25 hours' WHERE id = $1", [strangerReq]);
r = await post(STRANGER, { op: 'request', invite: link1 });
const strangerReq2 = r.body.requestId;
check('过了 24 小时：又能发', r.status === 200 && r.body.state === 'pending');
r = await post(OWNER, { op: 'reject', requestId: strangerReq2, block: true });
check('主人「拒绝，不再接收」', r.status === 200 && (await statusOf(strangerReq2)) === 'blocked');
await q("UPDATE pet_member_requests SET decided_at = now() - interval '30 days' WHERE pet_id = 'p1' AND user_id = $1", [STRANGER]);
r = await post(STRANGER, { op: 'request', tagId: 'TAG1' });
check('拉黑之后过多久都发不了，扫牌也不行；说法和冷却期一模一样', r.status === 409 && r.body.error === heldMsg);
r = await get(OWNER, { petId: 'p1' });
const blk = r.body.blocked[0];
check('主人能看到「不再接收」的名单', r.body.blocked.length === 1 && !!blk.id);
r = await post(OWNER, { op: 'unblock', blockId: blk.id });
r = await post(STRANGER, { op: 'request', tagId: 'TAG1' });
const strangerReq3 = r.body.requestId;
check('主人放开之后又能发', r.status === 200 && r.body.state === 'pending');
r = await post(STRANGER, { op: 'cancel', requestId: strangerReq3 });
check('申请人自己撤回', r.status === 200 && (await statusOf(strangerReq3)) === 'cancelled');

section('④ 最多 5 个');
r = await post(OWNER, { op: 'approve', requestId: dadReq, label: '老爸' });
check('同意时顺手改称呼', r.status === 200 && r.body.member.label === '老爸');
const extraReqs = [];
for (const u of EXTRA) { const x = await post(u, { op: 'request', invite: link1, label: '家里人' }); extraReqs.push(x.body.requestId); }
for (const id of extraReqs.slice(0, 3)) await post(OWNER, { op: 'approve', requestId: id });
const n5 = (await q("SELECT count(*)::int n FROM pet_members WHERE pet_id='p1' AND status='active'")).rows[0].n;
r = await post(OWNER, { op: 'approve', requestId: extraReqs[3] });
check('已经 5 个了：第 6 个同意不了，说清楚要先移除一位', n5 === 5 && r.status === 409 && r.body.full === true, `n=${n5} status=${r.status} ${JSON.stringify(r.body)}`);
check('  那张申请还在等（移除一位之后还能同意）', (await statusOf(extraReqs[3])) === 'pending');
let dup = null;
try { await q("INSERT INTO pet_members (pet_id, user_id, slot) VALUES ('p1', $1, 3)", [STRANGER]); } catch (e) { dup = e; }
check('🔴 库里卡死：同一个空位插不进第二个人（两个同意同时到也挤不进第 6 个）', !!dup);
let over = null;
try { await q("INSERT INTO pet_members (pet_id, user_id, slot) VALUES ('p2', $1, 6)", [STRANGER]); } catch (e) { over = e; }
check('  没有第 6 个位子', !!over);
const slots = (await q("SELECT slot FROM pet_members WHERE pet_id='p1' AND status='active' ORDER BY slot")).rows.map((x) => x.slot);
check('  5 个人占 1–5 号位', JSON.stringify(slots) === '[1,2,3,4,5]', JSON.stringify(slots));

section('⑤ 门');
const momMemberId = (await q("SELECT id FROM pet_members WHERE pet_id='p1' AND user_id=$1 AND status='active'", [MOM])).rows[0].id;
r = await post(MOM, { op: 'approve', requestId: extraReqs[3] });
check('家人不能同意别人的申请', r.status === 404, `status=${r.status}`);
r = await post(MOM, { op: 'invite', petId: 'p1' });
check('家人不能发邀请链接', r.status === 403, `status=${r.status}`);
check('  🔴 而且主人那张链接没被连带作废（09-30 抓到过：先作废再认主人）', (await get(OWNER, { petId: 'p1' })).body.invites.some((x) => x.token === link1));
r = await post(MOM, { op: 'remove', memberId: (await q("SELECT id FROM pet_members WHERE pet_id='p1' AND user_id=$1", [DAD])).rows[0].id });
check('家人不能移除别的家人', r.status === 409 && (await q("SELECT status FROM pet_members WHERE pet_id='p1' AND user_id=$1", [DAD])).rows[0].status === 'active');
r = await post(STRANGER, { op: 'reject', requestId: extraReqs[3] });
check('陌生人不能拒绝', r.status === 409 && (await statusOf(extraReqs[3])) === 'pending');
r = await get(STRANGER, { petId: 'p1' });
check('陌生人问这只：404，不带名字', r.status === 404 && noPetInfo(r));
r = await get(OWNER, { petId: 'p3' });
check('别人家的宠物，主人问：也是 404（p3 是妈妈自己的）', r.status === 404);
r = await post(OWNER, { op: 'approve', requestId: 'not-a-uuid' });
check('乱填的编号：400，不是 500', r.status === 400);
r = await call(null, { method: 'GET', query: { mine: '1' } });
check('没登录：401', r.status === 401);

section('⑥ 移除 / 退出');
r = await post(OWNER, { op: 'remove', memberId: momMemberId });
check('主人移除妈妈', r.status === 200);
r = await get(MOM, { petId: 'p1' });
check('🔴 移除之后妈妈马上什么都看不到', r.status === 404 && noPetInfo(r));
r = await get(MOM, { mine: '1' });
check('  妈妈的「在哪几只家里」里没有了；老申请也不再带宠物编号', !r.body.memberships.length && !r.body.requests.some((x) => x.petId), JSON.stringify(r.body));
r = await post(OWNER, { op: 'approve', requestId: extraReqs[3] });
check('空出一个位子 → 刚才那张第 6 个能同意了', r.status === 200);
r = await post(MOM, { op: 'request', invite: link1, label: '妈妈' });
check('单纯移除（没选不再接收）：还能再申请', r.status === 200 && r.body.state === 'pending', `status=${r.status} ${JSON.stringify(r.body)}`);
const momReq2 = r.body.requestId;
r = await post(OWNER, { op: 'reject', requestId: momReq2 });
const dadMemberId = (await q("SELECT id FROM pet_members WHERE pet_id='p1' AND user_id=$1 AND status='active'", [DAD])).rows[0].id;
r = await post(OWNER, { op: 'relabel', memberId: dadMemberId, label: '爸爸' });
check('主人改称呼', r.status === 200 && r.body.member.label === '爸爸');
r = await post(OWNER, { op: 'relabel', memberId: dadMemberId, label: '   ' });
check('  改成空的不行', r.status === 400);
r = await post(OWNER, { op: 'remove', memberId: dadMemberId, block: true });
r = await post(DAD, { op: 'request', invite: link1 });
check('「移除，不再接收」→ 发不了', r.status === 409 && r.body.held === true);
const e1 = (await q("SELECT user_id FROM pet_members WHERE pet_id='p1' AND status='active' LIMIT 1")).rows[0].user_id;
r = await post(e1, { op: 'leave', petId: 'p1' });
check('家人自己「不再一起照顾」', r.status === 200 && (await q("SELECT status FROM pet_members WHERE pet_id='p1' AND user_id=$1 ORDER BY created_at DESC LIMIT 1", [e1])).rows[0].status === 'left');
r = await post(e1, { op: 'leave', petId: 'p1' });
check('  再点一次：409', r.status === 409);
r = await post(e1, { op: 'request', invite: link1 });
check('  自己退出的：想回来随时能申请', r.status === 200 && r.body.state === 'pending');

section('⑦ 过期');
const e1Req = r.body.requestId;
await q("UPDATE pet_member_requests SET expires_at = now() - interval '1 minute' WHERE id = $1", [e1Req]);
r = await get(OWNER, { petId: 'p1' });
check('72 小时没理：主人那边不再显示', !r.body.requests.some((x) => x.id === e1Req));
r = await get(e1, { mine: '1' });
check('  申请人看到过期了', r.body.requests.find((x) => x.id === e1Req).status === 'expired');
r = await post(OWNER, { op: 'approve', requestId: e1Req });
check('  过期的同意不了', r.status === 409);
r = await post(e1, { op: 'request', invite: link1 });
check('  过期之后可以重新发', r.status === 200 && r.body.state === 'pending' && r.body.requestId !== e1Req);

section('⑧ 好几张链接 / 收回');
r = await post(OWNER, { op: 'invite', petId: 'p1' });
const link2 = r.body.invite.token, link2Id = r.body.invite.id;
r = await post(STRANGER, { op: 'request', invite: link1 });
check('新发一张：旧链接照样能用（家里常常一次邀两个人，团队评审 09-30 定）', r.status === 200 && r.body.state === 'pending', `status=${r.status}`);
await post(STRANGER, { op: 'cancel', requestId: r.body.requestId });
r = await get(OWNER, { petId: 'p1' });
check('  主人那边两张都在，写着各被用过几次', r.body.invites.length === 2 && r.body.invites.find((x) => x.token === link1).used > 0, JSON.stringify(r.body.invites.map((x) => x.used)));
for (let i = 0; i < 3; i++) await post(OWNER, { op: 'invite', petId: 'p1' });
r = await post(OWNER, { op: 'invite', petId: 'p1' });
check('  同时最多开 5 张：第 6 张不给发，说清楚先收回一张', r.status === 409 && (await get(OWNER, { petId: 'p1' })).body.invites.length === 5, `status=${r.status}`);
r = await post(OWNER, { op: 'revoke-invite', petId: 'p1', inviteId: link2Id });
r = await post(NEWOWNER, { op: 'request', invite: link2 });
check('只收回一张：那张失效', r.status === 404);
r = await post(STRANGER, { op: 'request', invite: link1 });
check('  别的照样能用', r.status === 200 && r.body.state === 'pending');
await post(STRANGER, { op: 'cancel', requestId: r.body.requestId });
r = await post(MOM, { op: 'revoke-invite', petId: 'p1', inviteId: link2Id });
r = await post(MOM, { op: 'revoke-invite', petId: 'p1' });
check('  家人收回不了（一张都没少）', (await get(OWNER, { petId: 'p1' })).body.invites.length === 4);
r = await post(OWNER, { op: 'revoke-invite', petId: 'p1' });
r = await post(NEWOWNER, { op: 'request', invite: link1 });
check('全部收回：一张都用不了', r.status === 404);
r = await get(OWNER, { petId: 'p1' });
check('  主人那边没有开着的链接了', !r.body.invites.length);

section('⑨ 交给新主人');
await post(OWNER, { op: 'invite', petId: 'p1' });
await post(OWNER, { op: 'reject', requestId: momReq2, block: true }).catch(() => {});
await q("INSERT INTO pet_member_blocks (pet_id, user_id, label, blocked_by) VALUES ('p1', $1, '妈妈', $2) ON CONFLICT DO NOTHING", [MOM, OWNER]);
const before = (await q("SELECT (SELECT count(*)::int FROM pet_members WHERE pet_id='p1' AND status='active') m, (SELECT count(*)::int FROM pet_member_requests WHERE pet_id='p1' AND status='pending') r, (SELECT count(*)::int FROM pet_member_invites WHERE pet_id='p1' AND status='active') i, (SELECT count(*)::int FROM pet_member_blocks WHERE pet_id='p1') b")).rows[0];
const pet = { id: 'p1', ownershipVersion: 1, profile: {} };
const scope = T.cleanTransferScope({ instant: true });
const { token } = await T.createTransfer({ pet, fromOwnerId: OWNER, recipientUserId: null, scope, snapshot: T.buildTransferSnapshot(pet, scope, null, []) });
await T.acceptTransfer(token, NEWOWNER);
const after = (await q("SELECT (SELECT count(*)::int FROM pet_members WHERE pet_id='p1' AND status='active') m, (SELECT count(*)::int FROM pet_member_requests WHERE pet_id='p1' AND status='pending') r, (SELECT count(*)::int FROM pet_member_invites WHERE pet_id='p1' AND status='active') i, (SELECT count(*)::int FROM pet_member_blocks WHERE pet_id='p1') b, (SELECT owner_id FROM pets WHERE id='p1') o")).rows[0];
check('交接之前：有家人、有申请、有链接、有拉黑', before.m > 0 && before.r > 0 && before.i >= 1 && before.b > 0, JSON.stringify(before));
check('🔴 交完：主人换了；家人全部移出、申请作废、链接收回、拉黑名单清掉', after.o === NEWOWNER && after.m === 0 && after.r === 0 && after.i === 0 && after.b === 0, JSON.stringify(after));
r = await get(OWNER, { petId: 'p1' });
check('  原主人再问这只：404', r.status === 404);
r = await get(NEWOWNER, { petId: 'p1' });
check('  新主人打开是一份空的家人名单，自己重新邀请', r.status === 200 && r.body.role === 'owner' && !r.body.members.length && !r.body.requests.length && !r.body.invites.length);

section('⑩ 删宠物');
await post(OWNER, { op: 'invite', petId: 'p2' });
const link3 = (await get(OWNER, { petId: 'p2' })).body.invites[0].token;
const mr = await post(MOM, { op: 'request', invite: link3, label: '妈妈' });
await post(OWNER, { op: 'approve', requestId: mr.body.requestId });
await post(DAD, { op: 'request', invite: link3 });
await q("INSERT INTO pet_member_blocks (pet_id, user_id) VALUES ('p2', $1)", [STRANGER]);
await q("DELETE FROM pets WHERE id = 'p2'");
const left = (await q("SELECT (SELECT count(*)::int FROM pet_members WHERE pet_id='p2') m, (SELECT count(*)::int FROM pet_member_requests WHERE pet_id='p2') r, (SELECT count(*)::int FROM pet_member_invites WHERE pet_id='p2') i, (SELECT count(*)::int FROM pet_member_blocks WHERE pet_id='p2') b")).rows[0];
check('删了宠物：家人、申请、链接、拉黑一行不剩', left.m + left.r + left.i + left.b === 0, JSON.stringify(left));
r = await get(MOM, { mine: '1' });
check('  妈妈那边也没有这只了', !r.body.memberships.some((x) => x.petId === 'p2'));

section('⑪ 称呼');
await q("INSERT INTO pets (id, owner_id, name, species, profile) VALUES ('p4', $1, '小四', 'dog', '{}')", [OWNER]);
const link4 = (await post(OWNER, { op: 'invite', petId: 'p4' })).body.invite.token;
globalThis.__SEC_CALLS__ = 0;
await post(MOM, { op: 'request', invite: link4, label: '妈妈' });
check('点选的称呼不送检', globalThis.__SEC_CALLS__ === 0);
r = await post(DAD, { op: 'request', invite: link4, label: '坏人' });
check('自己打的送检；违规的不收、也没留下申请', globalThis.__SEC_CALLS__ === 1 && r.status === 400 && !(await q("SELECT 1 FROM pet_member_requests WHERE pet_id='p4' AND user_id=$1", [DAD])).rows.length);
r = await post(DAD, { op: 'request', invite: link4, label: '家里最会遛狗的那个人' });
const lab = (await q("SELECT label FROM pet_member_requests WHERE pet_id='p4' AND user_id=$1", [DAD])).rows[0].label;
check('超长截到 8 个字', r.status === 200 && Array.from(lab).length === 8, lab);
r = await post(STRANGER, { op: 'request', invite: link4 });
check('没选称呼：先叫「家里人」', (await q("SELECT label FROM pet_member_requests WHERE pet_id='p4' AND user_id=$1", [STRANGER])).rows[0].label === '家里人');

section('⑫ 家人自己的提醒开关');
const momP4 = (await q("SELECT id FROM pet_member_requests WHERE pet_id='p4' AND user_id=$1 AND status='pending'", [MOM])).rows[0].id;
await post(OWNER, { op: 'approve', requestId: momP4 });
r = await get(MOM, { petId: 'p4' });
check('刚加进来：到期提醒默认开着', r.body.me.dueReminders === true);
r = await post(MOM, { op: 'prefs', petId: 'p4', dueReminders: false });
check('家人自己关掉', r.status === 200 && r.body.dueReminders === false && (await get(MOM, { petId: 'p4' })).body.me.dueReminders === false);
r = await post(STRANGER, { op: 'prefs', petId: 'p4', dueReminders: false });
check('  不是家人：404', r.status === 404);
r = await post(MOM, { op: 'prefs', petId: 'p4', dueReminders: 'no' });
check('  不是真的开 / 关：400', r.status === 400);

section('⑬ 急停');
process.env.PET_FAMILY_ENABLED = 'false';
r = await post(MOM, { op: 'request', invite: link4 });
const r4 = await get(OWNER, { petId: 'p4' });
check('PET_FAMILY_ENABLED=false：申请、查看都 503', r.status === 503 && r4.status === 503);
delete process.env.PET_FAMILY_ENABLED;

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
