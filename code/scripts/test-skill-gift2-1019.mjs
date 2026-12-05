/**
 *
 * 跑法：node scripts/test-skill-gift2-1019.mjs   （D 节要 @electric-sql/pglite，没装就跳过；O 节不用库）
 *
 *   D1 新绑牌领礼包（claimTagGift）→ 这只记 skill_free_n=G（GIFT_SKILL_CLIPS：v130 先 3，放开给用户那次改 2）；/api/me 显示还剩 G；点名要 4 样也只派 G 样、扣 G 段；再点 → limit
 *   D2 改之前就领过的（skill_free_n 空着）→ 照旧 3 段：/api/me 剩 3、派 3 样；lib/db.js 的补记把老的记成 3
 *   D3 管理员不受限（不扣、照常派）
 *   D4 加工厂回报「欠费」（alert）→ /healthz skill.alert.account_overdue +1、次数照常退
 *   O1 加工厂：出片报错里认出欠费 → 不重出（每段 attempts=1、出片只跑 1 次）、没出片的记 account_overdue、结局带 alert
 *   O2 视觉判断回包是欠费 → 已经出好的照常交，没过的不重出
 *   O3 桶文件带 alert（白名单）；isArkOverdue 认得几种写法、不误认普通 403
 *   S  lib/db.js：加列 + 老礼包补记成 3，放在存量补记之后；claimTagGift 当场写 GIFT_SKILL_CLIPS
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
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

section('O 加工厂碰上火山欠费');
{
  const { isArkOverdue } = await import(pathToFileURL(ROOT + '/lib/skill-clip-check.js').href);
  check('O3 认得：AccountOverdueError / overdue balance / 欠费 / 欠款；不误认普通 403 / 限流', isArkOverdue('{"error":{"code":"AccountOverdueError"}}') && isArkOverdue('your account has an overdue balance') && isArkOverdue('账户欠费') && isArkOverdue('已经欠款 0.21 元')
    && !isArkOverdue('http_403 Forbidden') && !isArkOverdue('RateLimitExceeded') && !isArkOverdue(''));
  const { runSkillJob } = await import(pathToFileURL(ROOT + '/tools/pet-video-pipeline/skill-job.mjs').href);
  const OVERDUE = 'Error: seedance: The request failed because your account has an overdue balance. Request id: x';
  let n = 0;
  const allOverdue = async (args) => {
    n += 1;
    const out = args[args.indexOf('--out') + 1];
    mkdirSync(path.join(out, 'final'), { recursive: true });
    const g = {}; for (const k of ['shake', 'highfive', 'spin']) g[k] = { code: 1, tokens: 0, err: OVERDUE };
    writeFileSync(path.join(out, '_gen.json'), JSON.stringify(g));
    return { code: 1, err: '[skill-set] 🔴 shake 出片失败：\n' + OVERDUE + '\nError: 一段都没出来' };
  };
  const r = await runSkillJob('skill-overdue1-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake', 'highfive', 'spin'], dry: true }, new Map(), { runSet: allOverdue });
  check('O1 欠费：出片只跑 1 次、每段 attempts=1（不重出）', n === 1 && ['shake', 'highfive', 'spin'].every((k) => r.checks[k].attempts === 1), JSON.stringify({ n, a: r.checks && r.checks.shake }));
  check('O1 没出片的三段都记 account_overdue、结局 succeeded + 0 段 + alert=account_overdue（后台照常退次数）', r.status === 'succeeded' && Object.keys(r.clips).length === 0 && r.failed.length === 3 && ['shake', 'highfive', 'spin'].every((k) => r.checks[k].why === 'account_overdue') && r.alert === 'account_overdue', JSON.stringify({ why: r.checks && r.checks.shake && r.checks.shake.why, alert: r.alert }));
  // O2：第一轮握手出好了（报告里有）、击掌贴边；视觉判断回包是欠费 → 握手照交、击掌不重出
  let m = 0;
  const visOverdue = async (args) => {
    m += 1;
    const out = args[args.indexOf('--out') + 1];
    mkdirSync(path.join(out, 'final'), { recursive: true });
    writeFileSync(path.join(out, '_gen.json'), JSON.stringify({ shake: { code: 0, tokens: 49761 }, highfive: { code: 0, tokens: 49761 } }));
    const c = (edge) => ({ mode: 'bm', seamFirst: 5, seamLast: 9, blinkFrames: 0, cutFrames: 0, srcEdgeFrames: edge ? 3 : 0, srcEdge: { left: edge ? 3 : 0, right: 0, top: 0 }, cutSide: { left: 0, right: 0, top: 0 } });
    writeFileSync(path.join(out, 'final', 'report.json'), JSON.stringify({ clips: { shake: c(false), highfive: c(true) } }));
    writeFileSync(path.join(out, 'final', 'shake.webp'), 'w'); writeFileSync(path.join(out, 'final', 'shake.gif'), 'g');
    return { code: 3, err: '' };
  };
  const check2 = async () => ({ ok: false, reason: 'http_403', status: 403, detail: '{"error":{"code":"AccountOverdueError","message":"overdue balance"}}' });
  const r2 = await runSkillJob('skill-overdue2-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake', 'highfive'] }, new Map(), { runSet: visOverdue, check: check2 });
  check('O2 视觉回包是欠费：已经出好的握手照交、击掌（贴边）不重出、结局带 alert', m === 1 && Object.keys(r2.clips).join() === 'shake' && r2.failed.join() === 'highfive' && r2.checks.highfive.attempts === 1 && r2.alert === 'account_overdue', JSON.stringify({ m, clips: Object.keys(r2.clips || {}), failed: r2.failed, alert: r2.alert }));
  const { makeRecord, view } = await import(pathToFileURL(ROOT + '/tools/pet-video-pipeline/job-state.mjs').href);
  const rec = makeRecord('skill-overdue1-1', r, { createdAt: 'c', now: Date.now(), bootId: 'b' });
  check('O3 桶文件带 alert；问进度（view）也带出去', rec.alert === 'account_overdue' && view(rec, Date.now()).alert === 'account_overdue');
  const rec2 = makeRecord('skill-x-1', Object.assign({}, r, { alert: 'not ok <script>' }), { createdAt: 'c', now: Date.now() });
  check('O3 alert 只认小写字母和下划线（别的不抄）', !('alert' in rec2));
}

let PGlite = null;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { /* 没装 */ }
if (!PGlite) {
  console.log('\n（没装 @electric-sql/pglite：D 节要真库，跳过）');
} else {
  const db = new PGlite();
  const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
  const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
  const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
  let mm; while ((mm = re.exec(body))) await db.exec((mm[2] ?? mm[3] ?? mm[4]).trim());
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
  const W = { posts: [], jobs: new Map(), seq: 0 };
  const worker = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/healthz') return send(200, { status: 'ok' });
    if (u.pathname === '/skill' && req.method === 'POST') {
      let b = ''; for await (const c of req) b += c;
      W.posts.push(JSON.parse(b || '{}'));
      const jobId = `skill-gift${String(++W.seq).padStart(4, '0')}-1`; W.jobs.set(jobId, { status: 'running' });
      return send(200, { jobId });
    }
    if (u.pathname === '/skill' && req.method === 'GET') {
      const j = W.jobs.get(u.searchParams.get('jobId'));
      if (!j) return send(404, { status: 'failed', error: 'x' });
      return send(200, j);
    }
    send(404, {});
  });
  await new Promise((r) => worker.listen(0, '127.0.0.1', r));
  process.env.PETVIDEO_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
  process.env.SOURCE_GATE = 'off';
  for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM', 'ADMIN_OPENIDS', 'USER_VIDEO_GEN_ENABLED', 'USER_VIDEO_GEN_KILL', 'SKILL_GEN_KILL']) delete process.env[k];
  process.env.SKILL_GEN_OPEN = '1';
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
  const stats = await import(pathToFileURL(ROOT + '/lib/skill-stats.js').href);
  const { claimTagGift } = await import(pathToFileURL(ROOT + '/lib/pet-tag.js').href);
  const U = 'b1000000-0000-4000-8000-000000000001'; const O = 'oGiftOwnerAbCdEfGh01';
  const A = 'b1000000-0000-4000-8000-000000000002'; const OA = 'oGiftAdminAbCdEfGh02';
  for (const [u, o] of [[U, O], [A, OA]]) {
    await db.query('INSERT INTO users (id) VALUES ($1)', [u]);
    await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [u, o]);
  }
  const COS = 'https://mm-1234.cos.ap-shanghai.myqcloud.com';
  // 绑牌：新的走 claimTagGift（领礼包当场记 2）；老的直接写 gift_tag_id、skill_free_n 空着（模拟改之前领的）
  const addPet = async (id, owner, how) => {
    await db.query(`INSERT INTO pets (id, owner_id, name, species, status, idle_webp, idle_poster, profile) VALUES ($1, $2, $1, 'dog', 'ready', $3, $4, '{}')`, [id, owner, COS + '/pets/idle/abc-1.webp', COS + '/pets/idle/abc-1-poster.png']);
    await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ($1, 'bound', $2, $3, now())`, ['tag_' + id, id, owner]);
    if (how === 'new') return claimTagGift('tag_' + id, id);
    await db.query(`UPDATE pet_tags SET gift_pet_id = $2 WHERE tag_id = $1`, ['tag_' + id, id]);
    await db.query(`UPDATE pets SET gift_tag_id = $1 WHERE id = $2`, ['tag_' + id, id]);
    return true;
  };
  const freeN = async (id) => (await db.query('SELECT skill_free_n FROM pets WHERE id=$1', [id])).rows[0].skill_free_n;
  const used = async (id) => Number((await db.query('SELECT COALESCE(skill_gen_count,0) AS u FROM pets WHERE id=$1', [id])).rows[0].u);
  const sgOf = async (openid, id) => (((await call(meApi, { headers: { 'x-wx-openid': openid } })).body.pets || []).find((p) => p.id === id) || {}).skillGen;
  const make = (openid, petId, skills) => call(skillApi, { method: 'POST', headers: { 'x-wx-openid': openid }, body: { petId, skills } });

  const G = (await import(pathToFileURL(ROOT + '/lib/skill-gate.js').href)).GIFT_SKILL_CLIPS; // v130 先 3，放开给用户那次改 2
  section(`D1 新领的：${G} 段`);
  check(`D1 claimTagGift 领到了、这只记 skill_free_n=${G}`, (await addPet('n1', U, 'new')) === true && (await freeN('n1')) === G);
  let sg = await sgOf(O, 'n1');
  check(`D1 /api/me 显示还剩 ${G}`, sg && sg.left === G, JSON.stringify(sg));
  const ALL4 = ['握手', '击掌', '转圈', '趴下'];
  let r = await make(O, 'n1', ALL4);
  check(`D1 点名要 4 样也只派 ${G} 样、扣 ${G} 段`, r.body && r.body.taskId && r.body.skills.length === G && (await used('n1')) === G && W.posts[W.posts.length - 1].skills.length === G, JSON.stringify(r.body));
  const rest = ALL4.filter((l) => !(r.body.skills || []).includes(l));
  await db.query(`UPDATE pets SET pending_skill_job = NULL, pending_skill_n = 0 WHERE id = 'n1'`);
  r = await make(O, 'n1', rest.slice(0, 1));
  check('D1 用完再点 → limit（不派、不扣）', r.body && r.body.status === 'limit' && (await used('n1')) === G, JSON.stringify(r.body));

  section('D2 改之前就领过的：照旧 3 段');
  await addPet('o1', U, 'old');
  check('D2 老礼包 skill_free_n 空着（还没补记）时也按 3 算', (await freeN('o1')) === null && (await sgOf(O, 'o1')).left === 3);
  const mig = (src.match(/await exec\('UPDATE pets SET skill_free_n = 3 WHERE gift_tag_id IS NOT NULL AND skill_free_n IS NULL'\)/) || [])[0];
  check('D2 lib/db.js 有补记那一句', !!mig);
  await db.exec('UPDATE pets SET skill_free_n = 3 WHERE gift_tag_id IS NOT NULL AND skill_free_n IS NULL');
  check(`D2 补记：老的记成 3，新领的 ${G} 不被改`, (await freeN('o1')) === 3 && (await freeN('n1')) === G);
  r = await make(O, 'o1', ['握手', '击掌', '转圈']);
  check('D2 派 3 样、扣 3 段', r.body && r.body.skills && r.body.skills.length === 3 && (await used('o1')) === 3, JSON.stringify(r.body));

  section('D3 管理员不受限');
  process.env.ADMIN_OPENIDS = OA;
  await addPet('a1', A, 'new');
  sg = await sgOf(OA, 'a1');
  r = await make(OA, 'a1', ['握手', '击掌', '转圈']);
  check('D3 管理员：显示 3、派 3 样、不扣', sg && sg.left === 3 && r.body && r.body.skills && r.body.skills.length === 3 && (await used('a1')) === 0, JSON.stringify({ sg, b: r.body }));
  delete process.env.ADMIN_OPENIDS;

  section('D4 加工厂回报欠费');
  await addPet('v1', U, 'new');
  const job = 'skill-giftv001-1';
  W.jobs.set(job, { status: 'succeeded', clips: {}, failed: ['shake', 'highfive'], checks: { shake: { why: 'account_overdue', attempts: 1 }, highfive: { why: 'account_overdue', attempts: 1 } }, alert: 'account_overdue' });
  await db.query(`UPDATE pets SET pending_skill_job = $2, pending_skill_at = now() - interval '20 minutes', pending_skill_n = 2, pending_skill_list = '["握手","击掌"]'::jsonb, skill_gen_count = 2 WHERE id = $1`, ['v1', job]);
  const before = (stats.skillStats().alert || {}).account_overdue || 0;
  await call(meApi, { headers: { 'x-wx-openid': O } }); await sleep(300);
  check('D4 次数全退、/healthz skill.alert.account_overdue +1、有 lastAlertAt', (await used('v1')) === 0 && (stats.skillStats().alert.account_overdue || 0) === before + 1 && !!stats.skillStats().lastAlertAt, JSON.stringify(stats.skillStats().alert));
  worker.close();
}

section('S 登记');
const dbsrc = readFileSync(ROOT + '/lib/db.js', 'utf8');
const iBackfill = dbsrc.indexOf('UPDATE pets p SET gift_tag_id = g.tag_id FROM pet_tags g');
const iLegacy = dbsrc.indexOf("UPDATE pets SET skill_free_n = 3 WHERE gift_tag_id IS NOT NULL AND skill_free_n IS NULL");
check('S lib/db.js：加列 + 老礼包补记成 3，放在存量补记之后', dbsrc.includes("ALTER TABLE pets ADD COLUMN IF NOT EXISTS skill_free_n INT") && iBackfill > 0 && iLegacy > iBackfill);
const pt = readFileSync(ROOT + '/lib/pet-tag.js', 'utf8');
check('S claimTagGift 当场写 skill_free_n = GIFT_SKILL_CLIPS', /UPDATE pets p SET gift_tag_id = g\.tag_id, skill_free_n = \$\{GIFT_SKILL_CLIPS\} FROM g/.test(pt));
const gate = await import(pathToFileURL(ROOT + '/lib/skill-gate.js').href);
// v130（10-19 部署）先 3：线上 1.3.7 文案写 3 段；对用户放开那次部署改 2，这里跟着改（故意钉死，改的人要想一下文案和 SKILL_GEN_OPEN）
check('S 这次部署新领 3（放开给用户那次改 2）、老的 3；freeSkillClipsOf 空着按 3', gate.GIFT_SKILL_CLIPS === 3 && gate.LEGACY_GIFT_SKILL_CLIPS === 3 && gate.freeSkillClipsOf({}) === 3 && gate.freeSkillClipsOf({ skill_free_n: 2 }) === 2);
const anim = readFileSync(ROOT + '/lib/skill-anim.js', 'utf8');
check('S 预扣守卫按这只的 skill_free_n（不再用常数 3）', /COALESCE\(skill_gen_count,0\) \+ \$\{inc\} <= COALESCE\(skill_free_n, \$\{LEGACY_GIFT_SKILL_CLIPS\}\)/.test(anim));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
