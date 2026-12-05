/**
 *
 * 跑法：node scripts/test-skill-gate-1019.mjs   （需要 @electric-sql/pglite；没装就整份跳过、不算过也不算挂）
 *
 * 规矩（lib/skill-gate.js）：什么都不设＝只给管理员（ADMIN_OPENIDS，部署完在图图身上验收）；SKILL_GEN_OPEN=1 放给所有人；
 *   SKILL_GEN_KILL=1 谁都停（管理员也停）。用不了的人 /api/me 给 left=0 / pending=false / learning=[]（不给 null），/api/genai/skill 回 disabled。
 *
 *   G1 默认：普通用户 /api/me 的 skillGen 是「没得做、没在学」（不是 null）；点了回 disabled、不派活、不扣次数；healthz 记 blocked.skill_hidden
 *   G2 默认：管理员照常——left=3，点了真派一单
 *   G3 SKILL_GEN_OPEN=1：普通用户能派单、/api/me 显示在学
 *   G4 藏着的时候，普通用户在飞的单照常结账：/api/me 后台对账把做好的那段并进宠物身上、问候里说一声；/api/genai/task 问进度照常回结果
 *   G5 一段都没做成（加工厂 succeeded、clips 空）：记 settled.empty 不记 succeeded；每段一条 skill_clip_failed（带 why）；次数全退；skill_clips 不动
 *   G6 SKILL_GEN_KILL=1：管理员也停（disabled、blocked.skill_kill），/api/me 里管理员的也藏
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import module from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.SKILL_SPIN_ENABLED = '1'; // 这份测的不是「转圈先不给普通用户」（默认关，见 lib/skill-gate.js skillSpinOpenFor · test-skill-spin-gate-1019），按转圈对谁都开来测
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let PGlite = null;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { /* 没装 */ }
if (!PGlite) { console.log('（没装 @electric-sql/pglite：这份要真库，跳过）'); process.exit(0); }
const db = new PGlite();

// ── 搭库 + 假加工厂（同 test-skill-selfheal-1018.mjs）──
const W = { posts: [], gets: [], jobs: new Map(), seq: 0 };
{
  const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
  const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
  const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
  let m; while ((m = re.exec(body))) await db.exec((m[2] ?? m[3] ?? m[4]).trim());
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
}
const worker = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
  if (u.pathname === '/healthz') return send(200, { status: 'ok' });
  if (u.pathname === '/skill' && req.method === 'POST') {
    let b = ''; for await (const c of req) b += c;
    W.posts.push(JSON.parse(b || '{}'));
    const jobId = `gk${++W.seq}`; W.jobs.set(jobId, { status: 'running' });
    return send(200, { jobId });
  }
  if (u.pathname === '/skill' && req.method === 'GET') {
    const id = u.searchParams.get('jobId'); W.gets.push(id);
    const j = W.jobs.get(id);
    if (!j) return send(404, { status: 'failed', error: '无此任务' });
    return send(200, j.out || { status: 'running' });
  }
  send(404, {});
});
await new Promise((r) => worker.listen(0, '127.0.0.1', r));
process.env.PETVIDEO_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
process.env.SOURCE_GATE = 'off';
for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM', 'USER_VIDEO_GEN_ENABLED', 'USER_VIDEO_GEN_KILL', 'SKILL_GEN_OPEN', 'SKILL_GEN_KILL']) delete process.env[k];

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, _h: {}, setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; } };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}

const meApi = (await import(pathToFileURL(ROOT + '/api/me/index.js').href)).default;
const skillApi = (await import(pathToFileURL(ROOT + '/api/genai/skill.js').href)).default;
const taskApi = (await import(pathToFileURL(ROOT + '/api/genai/task.js').href)).default;
const stats = await import(pathToFileURL(ROOT + '/lib/skill-stats.js').href);

const U = 'e1000000-0000-4000-8000-000000000001'; const O = 'oGateOwnerAbCdEfGh01';
const A = 'e1000000-0000-4000-8000-000000000002'; const OA = 'oGateAdminAbCdEfGh02';
for (const [u, o] of [[U, O], [A, OA]]) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [u]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [u, o]);
}
process.env.ADMIN_OPENIDS = OA;
const COS = 'https://mm-1234.cos.ap-shanghai.myqcloud.com';
const addPet = async (id, owner) => {
  await db.query(`INSERT INTO pets (id, owner_id, name, species, status, idle_webp, idle_poster, profile) VALUES ($1, $2, $1, 'dog', 'ready', $3, $4, '{}')`, [id, owner, COS + '/pets/idle/abc-1.webp', COS + '/pets/idle/abc-1-poster.png']);
  await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at, gift_pet_id) VALUES ($1, 'bound', $2, $3, now(), $2)`, ['tag_' + id, id, owner]);
  await db.query(`UPDATE pets SET gift_tag_id = $1 WHERE id = $2`, ['tag_' + id, id]);
};
const stick = (id, job, n = 3, list = ['握手', '击掌', '转圈']) => db.query(
  `UPDATE pets SET pending_skill_job = $2, pending_skill_at = now() - interval '10 minutes', pending_skill_n = $3,
     pending_skill_list = $4::jsonb, skill_gen_count = $3 WHERE id = $1`, [id, job, n, JSON.stringify(list)]);
const row = async (id) => (await db.query('SELECT pending_skill_job, COALESCE(skill_gen_count,0) AS used, skill_clips FROM pets WHERE id=$1', [id])).rows[0];
const meOf = async (openid) => (await call(meApi, { headers: { 'x-wx-openid': openid } })).body;
const petOf = (me, id) => (me.pets || []).find((p) => p.id === id) || {};
const make = (openid, petId) => call(skillApi, { method: 'POST', headers: { 'x-wx-openid': openid }, body: { petId } });
const notes = async (petId) => (await db.query(`SELECT count(*)::int AS n FROM social_notifications WHERE target_pet_id = $1 AND type = 'skill_done'`, [petId]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n;
const failEvents = async (petId) => (await db.query(`SELECT payload FROM events WHERE event_name = 'skill_clip_failed' AND pet_id = $1`, [petId]).catch(() => ({ rows: [] }))).rows.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload));

for (const id of ['g1', 'g2', 'g3', 'g5', 'g7']) await addPet(id, U);
for (const id of ['g4', 'g6']) await addPet(id, A);

section('G1 默认：普通用户藏起来');
let me = await meOf(O);
let sg = petOf(me, 'g1').skillGen;
check('G1 /api/me：skillGen 不是 null，是「没得做、没在学」（left=0 / pending=false / learning=[]）', sg && sg.left === 0 && sg.pending === false && Array.isArray(sg.learning) && sg.learning.length === 0 && sg.task === '' && sg.animatable.length === 4, JSON.stringify(sg));
let posts0 = W.posts.length;
let r = await make(O, 'g1');
check('G1 点了回 disabled、加工厂没收到活、次数没扣', r.body && r.body.status === 'disabled' && W.posts.length === posts0 && (await row('g1')).used === 0, JSON.stringify(r.body));
check('G1 healthz 记 blocked.skill_hidden', (stats.skillStats().blocked.skill_hidden || 0) >= 1, JSON.stringify(stats.skillStats().blocked));

section('G2 默认：管理员照常');
me = await meOf(OA);
sg = petOf(me, 'g4').skillGen;
check('G2 管理员 /api/me：left=3、能做', sg && sg.left === 3 && sg.pending === false, JSON.stringify(sg));
posts0 = W.posts.length;
r = await make(OA, 'g4');
check('G2 管理员点了真派一单', r.body && /^skill:gk\d+$/.test(r.body.taskId || '') && W.posts.length === posts0 + 1, JSON.stringify(r.body));

section('G3 SKILL_GEN_OPEN=1：放给所有人');
process.env.SKILL_GEN_OPEN = '1';
posts0 = W.posts.length;
r = await make(O, 'g2');
check('G3 普通用户能派单', r.body && /^skill:gk\d+$/.test(r.body.taskId || '') && W.posts.length === posts0 + 1 && (await row('g2')).used === 3, JSON.stringify(r.body));
me = await meOf(O); sg = petOf(me, 'g2').skillGen;
check('G3 /api/me 显示在学（pending / learning / task）', sg && sg.pending === true && sg.learning.length === 3 && /^skill:/.test(sg.task), JSON.stringify(sg));
delete process.env.SKILL_GEN_OPEN;

section('G4 藏着的时候，在飞的单照常结账');
const clip = (job, k) => ({ webp: `${COS}/pets/skill/${job}-${k}.webp`, gif: `${COS}/pets/skill/${job}-${k}.gif` });
W.jobs.set('fly1', { status: 'running', out: { status: 'succeeded', clips: { shake: clip('fly1', 'shake') }, failed: ['highfive', 'spin'], checks: { shake: { attempts: 1, why: '' }, highfive: { attempts: 2, why: 'edge' }, spin: { attempts: 2, why: 'seam_last' } } } });
await stick('g3', 'fly1');
me = await meOf(O); sg = petOf(me, 'g3').skillGen;
check('G4 藏着：这一次 /api/me 不显示在学（入口和「学着呢」都没有）', sg && sg.pending === false && sg.left === 0, JSON.stringify(sg));
await sleep(400);
let rw = await row('g3');
const sc = typeof rw.skill_clips === 'string' ? JSON.parse(rw.skill_clips) : rw.skill_clips;
check('G4 后台照常结账：做好的握手并进去、单子清掉、没做好的两段退次数（3 → 1）', rw.pending_skill_job === null && sc && sc.clips && sc.clips['握手'] && Number(rw.used) === 1, JSON.stringify({ used: rw.used, sc }));
me = await meOf(O);
check('G4 学会的片照常显示（skillClips 里有握手）', !!(petOf(me, 'g3').skillClips || {})['握手'], JSON.stringify(petOf(me, 'g3').skillClips));
const n3 = await notes('g3');
if (n3 >= 0) check('G4 问候里说了一声（一条）', n3 === 1, String(n3)); else console.log('（社交通知表读不到，跳过问候那条）');
const fe3 = await failEvents('g3');
check('G4 没做好的两段各记一条 skill_clip_failed（带 why）', fe3.length === 2 && fe3.some((e) => e.skill === '击掌' && e.why === 'edge') && fe3.some((e) => e.skill === '转圈' && e.why === 'seam_last' && e.job === 'fly1'), JSON.stringify(fe3));
W.jobs.set('fly2', { status: 'running', out: { status: 'succeeded', clips: { shake: clip('fly2', 'shake') }, failed: [], checks: {} } });
await stick('g7', 'fly2', 1, ['握手']);
const tr = await call(taskApi, { query: { id: 'skill:fly2' }, headers: { 'x-wx-openid': O } });
check('G4 藏着时 /api/genai/task 问进度照常回结果、顺手结账', tr.body && tr.body.status === 'succeeded' && tr.body.clips && tr.body.clips['握手'] && (await row('g7')).pending_skill_job === null, JSON.stringify(tr.body));

section('G5 一段都没做成');
const before = Object.assign({}, stats.skillStats().settled);
W.jobs.set('empty1', { status: 'running', out: { status: 'succeeded', clips: {}, failed: ['shake', 'highfive', 'spin'], checks: { shake: { attempts: 1, why: 'no_output' }, highfive: { attempts: 1, why: 'no_output' }, spin: { attempts: 1, why: 'no_output' } } } });
await stick('g5', 'empty1');
await meOf(O); await sleep(400);
const after = stats.skillStats().settled;
rw = await row('g5');
check('G5 记 settled.empty，succeeded 不涨', (after.empty || 0) === (before.empty || 0) + 1 && (after.succeeded || 0) === (before.succeeded || 0), JSON.stringify({ before, after }));
check('G5 次数全退、单子清掉、skill_clips 不动（还是 NULL）', rw.pending_skill_job === null && Number(rw.used) === 0 && rw.skill_clips === null, JSON.stringify(rw));
const fe5 = await failEvents('g5');
check('G5 三段各一条 skill_clip_failed，why=no_output', fe5.length === 3 && fe5.every((e) => e.why === 'no_output' && e.job === 'empty1'), JSON.stringify(fe5));

section('G6 SKILL_GEN_KILL=1：管理员也停');
process.env.SKILL_GEN_KILL = '1';
posts0 = W.posts.length;
r = await make(OA, 'g6');
check('G6 管理员点了也回 disabled、不派活', r.body && r.body.status === 'disabled' && W.posts.length === posts0, JSON.stringify(r.body));
check('G6 healthz 记 blocked.skill_kill', (stats.skillStats().blocked.skill_kill || 0) >= 1);
me = await meOf(OA); sg = petOf(me, 'g6').skillGen;
check('G6 管理员 /api/me 里也藏（left=0）', sg && sg.left === 0 && sg.pending === false, JSON.stringify(sg));
process.env.SKILL_GEN_OPEN = '1';
r = await make(O, 'g1');
check('G6 KILL 压过 OPEN：普通用户放开了也照样停', r.body && r.body.status === 'disabled', JSON.stringify(r.body));
delete process.env.SKILL_GEN_KILL; delete process.env.SKILL_GEN_OPEN;

worker.close();
console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
