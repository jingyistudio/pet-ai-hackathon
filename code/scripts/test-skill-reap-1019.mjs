/**
 *
 * 跑法：node scripts/test-skill-reap-1019.mjs   （F 节不用库；R / S / C 节要 @electric-sql/pglite，没装就跳过）
 *
 * 由来：reapStaleSkill 对真单号只看「派出去超过 3 小时」就整单退、问候里说「没学会」，不先问结局。10-19 图图 01:40 那单
 *
 *   F  读桶里的状态文件（readSkillJobFile，假 fetch）：结局 / 还在跑 / 心跳停了 / 没有 / 读失败 / 单号不合法；skillJobOutcome 先读桶、没有才问加工厂
 *   R1 超过 3 小时、加工厂说做好了 → 照常结账：片写进去、只退没做好的、问候说「学会了」、记 reaped.late_succeeded（不是 expired）
 *   R2 超过 3 小时、加工厂说失败 → 退、问候说「没学会」、reaped.late_failed
 *   R3 超过 3 小时、加工厂不认这一单（404）→ 当丢了退、reaped.late_lost
 *   R4 超过 3 小时、加工厂说还在跑 → 才算过期退（reaped.expired）
 *   R5 超过 3 小时、加工厂睡着（503）问不到 → 先不动；超过 24 小时还问不到 → 才当丢了退
 *   S  sweepPendingSkills（定时结账，不用任何人打开小程序）：年轻的做好单当场结、还在跑的不动、过期占位退、超 3 小时做好的也结；回执只有个数；healthz lastSweep
 *   C  /api/cron/settle-skills：没钥匙 / 钥匙错 403，钥匙对 200 带个数；路由登记了、公网白名单登记了；每天 20:00 那条提醒任务顺手跑一遍
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import module from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let PGlite = null;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { /* 没装 */ }
const db = PGlite ? new PGlite() : null;
const W = { mode: 'ok', posts: [], gets: [], jobs: new Map(), seq: 0 };
let worker = null;
if (db) {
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
  worker = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/healthz') return send(200, { status: 'ok' });
    if (u.pathname === '/skill' && req.method === 'GET') {
      const id = u.searchParams.get('jobId'); W.gets.push(id);
      if (W.mode === 'down') { res.statusCode = 503; res.setHeader('Content-Type', 'text/html'); return res.end('<html>503</html>'); }
      const j = W.jobs.get(id);
      if (!j) return send(404, { status: 'failed', error: '无此任务' });
      return send(200, j);
    }
    send(404, {});
  });
  await new Promise((r) => worker.listen(0, '127.0.0.1', r));
  process.env.PETVIDEO_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
  process.env.SOURCE_GATE = 'off';
  for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM', 'ADMIN_OPENIDS', 'USER_VIDEO_GEN_ENABLED', 'USER_VIDEO_GEN_KILL', 'SKILL_GEN_KILL']) delete process.env[k];
  process.env.SKILL_GEN_OPEN = '1';
  process.env.CRON_KEY = 'test-cron-key-1019';
}

// ── F：读桶里的状态文件（不用库）──
section('F 读桶里的状态文件 / 先读桶再问加工厂');
{
  const sa = await import(pathToFileURL(ROOT + '/lib/skill-anim.js').href).catch(() => null);
  if (!sa) console.log('（lib/skill-anim.js 要连库才 import 得动：F 节跳过）');
  else {
    const now = Date.parse('2026-10-19T12:00:00Z');
    const res = (status, body) => async () => ({ status, json: async () => body });
    const urlOf = (k) => 'https://mm-1234.cos.ap-shanghai.myqcloud.com/' + k;
    const ok = { status: 'succeeded', clips: { shake: { webp: 'https://b/x-shake.webp', gif: 'https://b/x-shake.gif' }, weird: { webp: 'https://b/w.webp', gif: 'https://b/w.gif' } }, failed: ['spin'], checks: { spin: { why: 'edge' } }, tokens: 9 };
    let r = await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(200, ok), urlOf, now });
    check('F 结局 succeeded：本领键换回中文、不认识的键丢掉、failed / checks 带上', r.state === 'succeeded' && r.clips['握手'] && !r.clips.weird && r.failed[0] === '转圈' && r.checks.spin.why === 'edge', JSON.stringify(r));
    r = await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(200, { status: 'failed', error: 'job_timeout' }), urlOf, now });
    check('F 结局 failed', r.state === 'failed' && r.error === 'job_timeout');
    r = await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(200, { status: 'running', updatedAt: new Date(now - 60000).toISOString() }), urlOf, now });
    check('F 还在跑、心跳 1 分钟前 → running', r.state === 'running');
    r = await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(200, { status: 'running', updatedAt: new Date(now - 6 * 60000).toISOString() }), urlOf, now });
    check('F 心跳停了 6 分钟 → failed / worker_died（那台没了）', r.state === 'failed' && r.error === 'worker_died');
    check('F 桶里没有（403 / 404）→ missing', (await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(403, {}), urlOf, now })).state === 'missing' && (await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(404, {}), urlOf, now })).state === 'missing');
    check('F 读失败（500 / 网络错）→ unknown（不当成丢了）', (await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: res(500, {}), urlOf, now })).state === 'unknown'
      && (await sa.readSkillJobFile('skill-mveqt562-1', { fetchFn: async () => { throw new Error('net'); }, urlOf, now })).state === 'unknown');
    let fetched = 0;
    r = await sa.readSkillJobFile('../etc/passwd', { fetchFn: async () => { fetched += 1; return { status: 200, json: async () => ok }; }, urlOf, now });
    check('F 单号不合法 → 不去拼路径（missing、没发请求）', r.state === 'missing' && fetched === 0);
    let asked = 0;
    const askWorker = async () => { asked += 1; return { state: 'lost' }; };
    r = await sa.skillJobOutcome('skill-a1b2-1', { readFile: async () => ({ state: 'succeeded', clips: {}, failed: [] }), askWorker });
    check('F skillJobOutcome：桶里有结局就用它、不叫醒加工厂', r.state === 'succeeded' && asked === 0);
    r = await sa.skillJobOutcome('skill-a1b2-1', { readFile: async () => ({ state: 'missing' }), askWorker });
    check('F skillJobOutcome：桶里没有才问加工厂', r.state === 'lost' && asked === 1);
  }
}

if (!db) {
  console.log('\n（没装 @electric-sql/pglite：R / S / C 节要真库，跳过）');
} else {
  const meApi = (await import(pathToFileURL(ROOT + '/api/me/index.js').href)).default;
  const cronApi = (await import(pathToFileURL(ROOT + '/api/cron/settle-skills.js').href)).default;
  const stats = await import(pathToFileURL(ROOT + '/lib/skill-stats.js').href);
  const sa = await import(pathToFileURL(ROOT + '/lib/skill-anim.js').href);
  function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
    return new Promise((resolve) => {
      const res = { statusCode: 200, _h: {}, setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
        status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); return this; },
        end() { resolve({ status: this.statusCode, body: null }); return this; } };
      const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
      Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
    });
  }
  const U = 'd1000000-0000-4000-8000-000000000001'; const O = 'oReapOwnerAbCdEfGh01';
  await db.query('INSERT INTO users (id) VALUES ($1)', [U]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [U, O]);
  const COS = 'https://mm-1234.cos.ap-shanghai.myqcloud.com';
  const addPet = async (id) => {
    await db.query(`INSERT INTO pets (id, owner_id, name, species, status, idle_webp, idle_poster, profile) VALUES ($1, $2, $1, 'dog', 'ready', $3, $4, '{}')`, [id, U, COS + '/pets/idle/abc-1.webp', COS + '/pets/idle/abc-1-poster.png']);
    await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at, gift_pet_id) VALUES ($1, 'bound', $2, $3, now(), $2)`, ['tag_' + id, id, U]);
    await db.query(`UPDATE pets SET gift_tag_id = $1 WHERE id = $2`, ['tag_' + id, id]);
  };
  const stick = (id, job, agoSec, n = 3, list = ['握手', '击掌', '转圈']) => db.query(
    `UPDATE pets SET pending_skill_job = $2, pending_skill_at = now() - ($3 || ' seconds')::interval, pending_skill_n = $4,
       pending_skill_list = $5::jsonb, skill_gen_count = $4 WHERE id = $1`, [id, job, String(agoSec), n, JSON.stringify(list)]);
  const row = async (id) => (await db.query('SELECT pending_skill_job, COALESCE(skill_gen_count,0) AS used, skill_clips FROM pets WHERE id=$1', [id])).rows[0];
  const clipsOf = (r) => { const c = typeof r.skill_clips === 'string' ? JSON.parse(r.skill_clips) : r.skill_clips; return (c && c.clips) ? Object.keys(c.clips) : []; };
  const noteTexts = async (petId) => (await db.query(`SELECT subject_id FROM social_notifications WHERE target_pet_id = $1 AND type = 'skill_done'`, [petId]).catch(() => ({ rows: null }))).rows;
  const meOf = async () => (await call(meApi, { headers: { 'x-wx-openid': O } })).body;
  const clip = (job, k) => ({ webp: `${COS}/pets/skill/${job}-${k}.webp`, gif: `${COS}/pets/skill/${job}-${k}.gif` });
  const H = 3600;

  for (const id of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 's1', 's2', 's3', 's4']) await addPet(id);

  section('R 超过 3 小时：先问结局再说');
  W.jobs.set('late-ok', { status: 'succeeded', clips: { shake: clip('late-ok', 'shake'), highfive: clip('late-ok', 'highfive') }, failed: ['spin'], checks: { spin: { attempts: 2, why: 'edge' } } });
  await stick('r1', 'late-ok', 7 * H);
  W.jobs.set('late-bad', { status: 'failed', error: 'job_timeout' });
  await stick('r2', 'late-bad', 7 * H);
  await stick('r3', 'late-gone', 7 * H);
  W.jobs.set('late-run', { status: 'running' });
  await stick('r4', 'late-run', 4 * H);
  const reapedBefore = Object.assign({}, stats.skillStats().reaped);
  const me1 = await meOf();
  await sleep(200);
  let r = await row('r1');
  check('R1 做好了 → 片写进去（握手 / 击掌）、只退没做好的转圈（3→2）、单子清掉', r.pending_skill_job === null && clipsOf(r).sort().join() === ['握手', '击掌'].sort().join() && Number(r.used) === 2, JSON.stringify({ used: r.used, clips: clipsOf(r) }));
  const sg1 = ((me1.pets || []).find((p) => p.id === 'r1') || {});
  check('R1 同一次 /api/me 里就看得到学会的片', !!(sg1.skillClips || {})['握手'] && sg1.skillGen && sg1.skillGen.pending === false, JSON.stringify(sg1.skillClips));
  const n1 = await noteTexts('r1');
  if (n1) check('R1 问候说「学会了握手、击掌 / 转圈没学会」，不是「全没学会」', n1.length === 1 && /ok:.*握手/.test(n1[0].subject_id) && /fail:转圈/.test(n1[0].subject_id), JSON.stringify(n1));
  r = await row('r2');
  check('R2 失败 → 整单退（3→0）、单子清掉', r.pending_skill_job === null && Number(r.used) === 0 && clipsOf(r).length === 0);
  r = await row('r3');
  check('R3 加工厂不认（404）→ 当丢了退', r.pending_skill_job === null && Number(r.used) === 0);
  r = await row('r4');
  check('R4 加工厂说还在跑（超过上限还有心跳）→ 才算过期退', r.pending_skill_job === null && Number(r.used) === 0);
  const rp = stats.skillStats().reaped;
  check('R 计数：late_succeeded / late_failed / late_lost / expired 各一，没有把做好的记成 expired',
    (rp.late_succeeded || 0) === (reapedBefore.late_succeeded || 0) + 1 && (rp.late_failed || 0) === (reapedBefore.late_failed || 0) + 1
    && (rp.late_lost || 0) === (reapedBefore.late_lost || 0) + 1 && (rp.expired || 0) === (reapedBefore.expired || 0) + 1, JSON.stringify(rp));

  section('R5 问不到结局：先不动，超过 24 小时才放弃');
  await stick('r5', 'sleepy', 5 * H);
  await stick('r6', 'sleepy2', 25 * H);
  W.mode = 'down';
  await meOf(); await sleep(200);
  W.mode = 'ok';
  r = await row('r5');
  check('R5 5 小时、加工厂睡着（503）、桶读不到 → 不退、单子还挂着', r.pending_skill_job === 'sleepy' && Number(r.used) === 3);
  r = await row('r6');
  check('R5 25 小时还问不到 → 当丢了退', r.pending_skill_job === null && Number(r.used) === 0);

  section('S 定时结账（没有任何人打开小程序）');
  await db.query(`UPDATE pets SET pending_skill_job = NULL, pending_skill_at = NULL, pending_skill_n = 0, pending_skill_list = NULL WHERE id = 'r5'`);
  W.jobs.set('young-ok', { status: 'succeeded', clips: { shake: clip('young-ok', 'shake') }, failed: [], checks: {} });
  await stick('s1', 'young-ok', 20 * 60, 1, ['握手']);
  W.jobs.set('young-run', { status: 'running' });
  await stick('s2', 'young-run', 5 * 60);
  await stick('s3', '~s:deadplaceholder', 5 * 60);
  W.jobs.set('old-ok', { status: 'succeeded', clips: { liedown: clip('old-ok', 'liedown') }, failed: [], checks: {} });
  await stick('s4', 'old-ok', 9 * H, 1, ['趴下']);
  const out = await sa.sweepPendingSkills();
  check('S 回执：扫 4 单——结了 2（年轻做好的 + 超 3 小时做好的）、退了 1（过期占位）、还在跑 1', out.scanned === 4 && out.settled === 2 && out.reaped === 1 && out.running === 1 && out.unknown === 0, JSON.stringify(out));
  r = await row('s1');
  check('S 年轻的做好单：不用打开小程序就结了（片写进去、次数不退）', r.pending_skill_job === null && clipsOf(r).join() === '握手' && Number(r.used) === 1);
  check('S 还在跑的：不动', (await row('s2')).pending_skill_job === 'young-run');
  check('S 过期占位：退', (await row('s3')).pending_skill_job === null);
  r = await row('s4');
  check('S 超过 3 小时做好的：照样写片（不是当过期扔掉）', r.pending_skill_job === null && clipsOf(r).join() === '趴下');
  const st = stats.skillStats();
  check('S healthz：sweeps / lastSweepAt / lastSweep（只有个数）', st.sweeps >= 1 && !!st.lastSweepAt && st.lastSweep && st.lastSweep.scanned === 4 && !/young|old-ok|s1|deadplaceholder/.test(JSON.stringify(st)), JSON.stringify(st.lastSweep));
  const again = await sa.sweepPendingSkills();
  check('S 再跑一次：只剩还在跑的那单，不重复结账', again.scanned === 1 && again.running === 1 && again.settled === 0, JSON.stringify(again));

  section('C 定时任务路由');
  let c = await call(cronApi, { query: {} });
  check('C 没钥匙 → 403', c.status === 403);
  c = await call(cronApi, { query: { key: 'nope' } });
  check('C 钥匙错 → 403', c.status === 403);
  W.jobs.set('young-run', { status: 'succeeded', clips: { shake: clip('young-run', 'shake') }, failed: ['highfive', 'spin'], checks: {} });
  c = await call(cronApi, { query: { key: 'test-cron-key-1019' } });
  check('C 钥匙对 → 200，带个数；刚做好的那单结了', c.status === 200 && c.body.ok === true && c.body.scanned === 1 && c.body.settled === 1 && (await row('s2')).pending_skill_job === null, JSON.stringify(c.body));
  worker.close();
}

section('C 登记');
const srv = readFileSync(ROOT + '/server.js', 'utf8');
check('C server.js 路由表登记了 /api/cron/settle-skills', /'\/api\/cron\/settle-skills': 'api\/cron\/settle-skills\.js'/.test(srv));
const ps = readFileSync(ROOT + '/lib/public-surface.js', 'utf8');
check('C 公网白名单登记了（定时器从外面打进来）', /\['\/api\/cron\/settle-skills',/.test(ps));
const sr = readFileSync(ROOT + '/api/cron/send-reminders.js', 'utf8');
check('C 每天 20:00 那条提醒任务顺手跑一遍（兜底），回执带 skillSweep', /skillSweep = await sweepPendingSkills\(\);/.test(sr) && /\n\s+skillSweep, \/\/ 做成动作结账/.test(sr));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
