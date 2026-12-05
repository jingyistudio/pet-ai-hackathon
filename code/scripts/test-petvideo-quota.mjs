/**
 *
 * 跑法：node scripts/test-petvideo-quota.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实 api/genai/video.js + api/genai/task.js
 * + lib/petvideo-reconcile.js；加工厂用本地小服务演（能演：秒派 / 睡着挂住 / 做好 / 失败 / 重启丢单）。
 * 🔴 不连线上库、不碰真加工厂、不花一分钱。
 *
 *   第一次的回包没送到（前端 15s 就放弃了），后台其实已经扣了名额、把活派出去了；
 *   用户再点，必须是「接着等那一单、不再扣」，而不是第二次扣 / 直接说用完。
 *
 *   A  回包丢了再点 → 接着等同一单，不重扣、不重派（免费档只有 1 次也不会被说用完）
 *   B  那一单失败 → 轮询当场退回；前端再来退、退两次，都不会多退
 *   C  退回后能正常开新单；做好了第一次做的替主人存上；到顶照样拦
 *   D  加工厂睡着（挂住不回）→ 几秒内回「还在叫醒」，名额没扣、不留占位
 *   E  加工厂重启把单丢了 → 下一次点先退那一单、再开新单
 *   F  上一单一时查不到（加工厂在醒）→ 回「还在叫醒」，不扣、不动那一单
 *   G  关了 App 期间失败 → 重开 App（/api/me 兜底）退回
 *   H  预扣占位半路死掉 → 2 分钟后当没派出去、退回；新鲜的占位 → 回「还在叫醒」
 *   I  两个请求同时到 → 只扣一次、只派一单
 *   J  重做：做好了但前端没接到 → 再点接着交这一版（不重扣）；交到后可正常再做；放太久的当看过了
 *   K  拿不属于这只的单来退 → 不退；别人的宠物 → 403
 *   M  调试档（无限）→ 从不扣、也不会退成负数
 *   S  /healthz 的 video 块数得对；失败分类（模型下线 / 欠费 / 不合规 / 下载 / 超时 / 丢单 / 其它）
 *      当场重开；每只封顶 1 次（换形象再困死不再退）；在飞单还挂着时绝不自愈；default 档同样适用
 *
 * ⚠️ 边界：SOURCE_GATE=off（来源闸另有 test:security 管）；pglite 单连接串行。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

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

// —— 假加工厂 ——
const HTML_503 = '<html><head><title>503 Service Temporarily Unavailable</title></head><body>nginx</body></html>';
const W = { postMode: 'ok', getMode: 'ok', jobs: new Map(), seq: 0, posts: 0 };
const worker = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, obj, delay = 0) => setTimeout(() => {
    if (res.destroyed || res.writableEnded) return;
    res.statusCode = code;
    res.setHeader('Content-Type', typeof obj === 'string' ? 'text/html' : 'application/json');
    res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
  }, delay);
  if (u.pathname === '/healthz') return send(200, { status: 'ok' });
  if (u.pathname === '/idle' && req.method === 'POST') {
    for await (const _ of req) { /* 读完请求体 */ }
    if (W.postMode === 'hang') return send(503, HTML_503, 30000);     // 冷启动：网关挂住 30s 才回 503
    W.posts += 1;
    const jobId = `k${++W.seq}-1`;
    W.jobs.set(jobId, { status: 'running' });
    return send(200, { jobId });
  }
  if (u.pathname === '/idle' && req.method === 'GET') {
    if (W.getMode === 'hang') return send(503, HTML_503, 30000);
    const j = W.jobs.get(u.searchParams.get('jobId') || '');
    if (!j) return send(404, { status: 'failed', error: '无此任务(可能重启丢失，请重试)' });
    return send(200, j);
  }
  return send(404, { error: 'Not Found' });
});
await new Promise((r) => worker.listen(0, '127.0.0.1', r));

process.env.PETVIDEO_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
process.env.SOURCE_GATE = 'off';
for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM']) delete process.env[k];

const videoApi = (await import(pathToFileURL(ROOT + '/api/genai/video.js').href)).default;
const taskApi = (await import(pathToFileURL(ROOT + '/api/genai/task.js').href)).default;
const { reconcileOwnerPendingVideos } = await import(pathToFileURL(ROOT + '/lib/petvideo-reconcile.js').href);
const { videoGenStats, failKind, _resetVideoStats } = await import(pathToFileURL(ROOT + '/lib/video-stats.js').href);
_resetVideoStats();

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
  if (!cond) fails += 1;
};

// —— 人和宠物 ——
// openid 要长得像真的（lib/source-gate.js looksLikeOpenid：20~64 位字母数字 _-），太短会被当成乱填直接丢 → 401。
const U1 = '11111111-1111-4111-8111-111111111111'; const O1 = 'oTestVideoFreeAbCdEfGh01';     // 没兑过码 = free 档（会动版 1 次）
const U2 = '22222222-2222-4222-8222-222222222222'; const O2 = 'oTestVideoDefaultAbCdEf02';  // DEMO2026 = default 档（2 次）
const U3 = '33333333-3333-4333-8333-333333333333'; const O3 = 'oTestVideoDevAbCdEfGhIj03';  // 调试码 = 无限
await db.query('INSERT INTO users (id) VALUES ($1)', [U1]);
await db.query(`INSERT INTO users (id, beta_code) VALUES ($1, 'DEMO2026')`, [U2]);
await db.query(`INSERT INTO users (id, beta_code) VALUES ($1, 'DEVTEST0914')`, [U3]);
for (const [u, o] of [[U1, O1], [U2, O2], [U3, O3]]) {
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [u, o]);
}
// 2026-10-04 起「会动」按绑定金属身份牌解锁（lib/pet-unlock.js）：这里测的是额度 / 派活 / 退款那套，
//   前提是这只能生成——所以测试宠物都给绑上一块牌（新规则下真实用户的样子）。没绑牌会被挡回 locked，见 L 段。
const addPet = async (id, owner, idleWebp = null, bound = true) => {
  await db.query(
    `INSERT INTO pets (id, owner_id, name, species, status, idle_webp) VALUES ($1, $2, $3, 'cat', 'ready', $4)`, [id, owner, id, idleWebp]);
  if (bound) await db.query(
    `INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at, gift_pet_id) VALUES ($1, 'bound', $2, $3, now(), $2)`, ['tag_' + id, id, owner]); // 直接插的「绑着牌」也记上挂牌送的那份（排 bug 3-5：生成要绑着牌 + 领过这份；真绑牌走 bindTag / 启动补记会记）
  if (bound) await db.query(`UPDATE pets SET gift_tag_id = $1 WHERE id = $2`, ['tag_' + id, id]);
};
await addPet('v1', U1);
await addPet('v2', U2);
await addPet('v3', U2, 'https://cos.example.com/pets/idle/old-1.webp');   // 已经有会动版 → 再点就是「重做」
await addPet('v4', U3);
await addPet('vL', U1, null, false); // 没绑牌的那只：只用在 L 段

const gen = (petId, openid) => call(videoApi, { method: 'POST', headers: { 'x-wx-openid': openid }, body: { petId, imageUrl: 'https://example.com/pet.png' } });
const refund = (petId, taskId, openid) => call(videoApi, { method: 'POST', headers: { 'x-wx-openid': openid }, body: { petId, taskId, refund: true } });
const poll = (taskId) => call(taskApi, { method: 'GET', query: { id: taskId } });
const row = async (id) => (await db.query('SELECT COALESCE(video_gen_count,0) AS c, pending_video_job AS j, idle_webp FROM pets WHERE id = $1', [id])).rows[0];
const jobOf = (taskId) => String(taskId || '').slice(5);
const done = (job, name) => W.jobs.set(job, { status: 'succeeded', idleWebp: `https://cos.example.com/pets/idle/${name}.webp`, idleGif: `https://cos.example.com/pets/idle/${name}.gif`, idlePoster: '' });

// ───────── A · 09-14 那一幕：回包丢了，用户点「再试一次」 ─────────
let r = await gen('v1', O1);
const tA = r.body && r.body.taskId;
check('A1 第一次点：派出去了、扣 1 次', r.status === 200 && /^idle:k\d+-1$/.test(tA || '') && r.body.count === 1, JSON.stringify(r.body));
const postsA = W.posts;
r = await gen('v1', O1);   // ← 假装上一次的回包没送到（前端说「网络开小差」），用户又点了
check('A2 再点：接着等同一单（不是「次数用完」）', r.body && r.body.taskId === tA && r.body.resumed === true && r.body.status !== 'limit', JSON.stringify(r.body));
check('A3 再点：没有重扣', r.body && r.body.count === 1 && (await row('v1')).c === 1);
check('A4 再点：没有重派（没多花一次火山的钱）', W.posts === postsA, `派活次数 ${W.posts}`);
r = await gen('v1', O1);
check('A5 连点第三下：还是那一单', r.body && r.body.taskId === tA && (await row('v1')).c === 1);

// ───────── B · 那一单失败 → 退一次，且只退一次 ─────────
W.jobs.set(jobOf(tA), { status: 'failed', error: 'seedance failed: The request failed because the output video may contain sensitive information.' });
r = await poll(tA);
let rw = await row('v1');
check('B1 轮询看到失败 → 告诉前端 failed', r.body && r.body.status === 'failed');
check('B2 轮询当场退回（不靠前端那一声退还）', rw.c === 0 && rw.j === null, JSON.stringify(rw));
r = await refund('v1', tA, O1);
check('B3 前端照老样子再来退 → 不会多退', r.body && r.body.refunded === false && r.body.count === 0, JSON.stringify(r.body));
r = await refund('v1', tA, O1);
check('B4 再退一次 → 还是 0（一单失败退不出第二次）', r.body && r.body.count === 0 && (await row('v1')).c === 0);
r = await poll(tA);
check('B5 同一单再轮询 → 不重复结账', (await row('v1')).c === 0 && videoGenStats().failed === 1);

// ───────── C · 退回后正常开新单；做好了替主人存上；到顶照样拦 ─────────
r = await gen('v1', O1);
const tC = r.body && r.body.taskId;
check('C1 退回之后能再做一次', !!tC && tC !== tA && r.body.count === 1, JSON.stringify(r.body));
done(jobOf(tC), 'c-new');
r = await poll(tC);
rw = await row('v1');
check('C2 轮询拿到做好的会动图', r.body && r.body.status === 'succeeded' && /c-new\.webp$/.test(r.body.idleWebp || ''));
check('C3 第一次做 → 后台替主人存上、清掉挂起、次数不变', /c-new\.webp$/.test(rw.idle_webp || '') && rw.j === null && rw.c === 1, JSON.stringify(rw));
r = await gen('v1', O1);
check('C4 免费档用完了 → 照样拦（limit）', r.body && r.body.status === 'limit' && r.body.count === 1, JSON.stringify(r.body));

// ───────── D · 加工厂睡着：几秒内诚实回「还在叫醒」 ─────────
W.postMode = 'hang';
let t0 = Date.now();
r = await gen('v2', O2);
let ms = Date.now() - t0;
rw = await row('v2');
check('D1 加工厂没醒 → warming', r.body && r.body.status === 'warming', JSON.stringify(r.body));
check('D2 几秒内就回（远小于 callContainer 的 15s）', ms < 7500, `用时 ${ms}ms`);
check('D3 名额没扣、没留占位', rw.c === 0 && rw.j === null, JSON.stringify(rw));
W.postMode = 'ok';
r = await gen('v2', O2);
const tD = r.body && r.body.taskId;
check('D4 醒了再点 → 正常派出、扣 1 次', !!tD && r.body.count === 1, JSON.stringify(r.body));

// ───────── E · 加工厂重启把单丢了 → 下一次点先退、再开新单 ─────────
W.jobs.clear();
r = await gen('v2', O2);
const tE = r.body && r.body.taskId;
rw = await row('v2');
check('E1 丢了的那一单先退、再开新单（仍只扣 1 次）', !!tE && tE !== tD && rw.c === 1 && rw.j === jobOf(tE), JSON.stringify({ body: r.body, rw }));
check('E2 丢单记成 lost', videoGenStats().failKinds.lost === 1, JSON.stringify(videoGenStats().failKinds));

// ───────── F · 上一单一时查不到（加工厂在醒）→ 不扣、不动那一单 ─────────
W.getMode = 'hang';
t0 = Date.now();
r = await gen('v2', O2);
ms = Date.now() - t0;
rw = await row('v2');
check('F1 查不到上一单 → warming', r.body && r.body.status === 'warming', JSON.stringify(r.body));
check('F2 不扣、那一单原样挂着', rw.c === 1 && rw.j === jobOf(tE), JSON.stringify(rw));
check('F3 同样几秒内就回', ms < 7500, `用时 ${ms}ms`);
W.getMode = 'ok';

// ───────── G · 关了 App 期间失败 → 重开 App（/api/me 兜底）退回 ─────────
W.jobs.set(jobOf(tE), { status: 'failed', error: 'Error: 下载形象图失败 HTTP 403' });
await db.query(`UPDATE pets SET pending_video_at = now() - interval '40 minutes' WHERE id = 'v2'`);   // 离开了很久
await reconcileOwnerPendingVideos(U2);
rw = await row('v2');
check('G1 重开 App → 失败的那一单退回（以前这里只清标记、不退）', rw.c === 0 && rw.j === null, JSON.stringify(rw));

// ───────── H · 预扣占位半路死掉 ─────────
await db.query(`UPDATE pets SET video_gen_count = 1, pending_video_job = '~r:deadbeef', pending_video_at = now() - interval '5 minutes' WHERE id = 'v2'`);
r = await gen('v2', O2);
rw = await row('v2');
check('H1 死掉的占位先退、再正常开新单（只扣 1 次）', r.body && r.body.taskId && rw.c === 1 && !String(rw.j).startsWith('~r:'), JSON.stringify({ body: r.body, rw }));
const tH = r.body && r.body.taskId;
await db.query(`UPDATE pets SET pending_video_job = '~r:fresh1', pending_video_at = now() WHERE id = 'v2'`);
r = await gen('v2', O2);
rw = await row('v2');
check('H2 新鲜的占位（别的请求正在派活）→ warming、不扣', r.body && r.body.status === 'warming' && rw.c === 1 && rw.j === '~r:fresh1', JSON.stringify({ body: r.body, rw }));
await db.query(`UPDATE pets SET pending_video_job = $1, pending_video_at = now() WHERE id = 'v2'`, [jobOf(tH)]);
await db.query(`UPDATE pets SET pending_video_at = now() - interval '5 minutes' WHERE id = 'v2' AND pending_video_job LIKE '~r:%'`);

// ───────── I · 两个请求同时到 ─────────
const postsI = W.posts;
const [i1, i2] = await Promise.all([gen('v3', O2), gen('v3', O2)]);
const got = [i1.body, i2.body];
const tasks = got.filter((b) => b && b.taskId);
rw = await row('v3');
check('I1 同时两下：只派出一单', tasks.length === 1 && W.posts === postsI + 1, JSON.stringify(got));
check('I2 同时两下：只扣 1 次', rw.c === 1, JSON.stringify(rw));
const tI = tasks[0] && tasks[0].taskId;

// ───────── J · 重做（已经有会动版）─────────
done(jobOf(tI), 'j-first');
r = await poll(tI);
rw = await row('v3');
check('J1 重做做好、交到前端 → 只清挂起，不替主人换（由主人在对比里挑）', rw.j === null && /old-1\.webp$/.test(rw.idle_webp || '') && rw.c === 1, JSON.stringify(rw));
r = await gen('v3', O2);
const tJ = r.body && r.body.taskId;
check('J2 交到之后可以正常再做（扣第 2 次）', !!tJ && tJ !== tI && r.body.count === 2, JSON.stringify(r.body));
done(jobOf(tJ), 'j-second');
const postsJ = W.posts;
r = await gen('v3', O2);   // ← 做好了，但回包 / 轮询都没送到，用户又点
check('J3 做好了没接到 → 再点接着交这一版（不重扣、不重派）', r.body && r.body.taskId === tJ && r.body.resumed === true && (await row('v3')).c === 2 && W.posts === postsJ, JSON.stringify(r.body));
r = await poll(tJ);
check('J4 前端轮询接到 → 挂起清掉', r.body && r.body.status === 'succeeded' && (await row('v3')).j === null);
r = await gen('v3', O2);
check('J5 两次用完 → limit', r.body && r.body.status === 'limit', JSON.stringify(r.body));
// 放太久没人来挑的重做结果 → 当看过了（和「关掉对比框算用掉」一个口径），不退、也不挡新单
await db.query(`UPDATE pets SET video_gen_count = 0 WHERE id = 'v3'`);   // 换一轮名额（下面两单：1 次被那版用掉、1 次开新单）
r = await gen('v3', O2);
const tJ6 = r.body && r.body.taskId;
done(jobOf(tJ6), 'j-stale');
await db.query(`UPDATE pets SET pending_video_at = now() - interval '20 minutes' WHERE id = 'v3'`);
r = await gen('v3', O2);
check('J6 放了 20 分钟没人挑的重做 → 当看过了（算用掉、不退），这次正常开新单（扣第 2 次）', r.body && r.body.taskId && r.body.taskId !== tJ6 && (await row('v3')).c === 2, JSON.stringify(r.body));

// ───────── K · 拿不属于这只的单来退 / 别人的宠物 ─────────
W.jobs.set('kX-1', { status: 'failed', error: 'x' });
r = await refund('v1', 'idle:kX-1', O1);
check('K1 这只根本没挂这一单 → 不退', r.body && r.body.refunded === false && (await row('v1')).c === 1, JSON.stringify(r.body));
r = await gen('v1', O2);
check('K2 别人的宠物 → 403', r.status === 403);
r = await refund('v1', tC, O2);
check('K3 别人的宠物来退 → 403', r.status === 403);

// ───────── M · 调试档（无限）─────────
process.env.DEV_BETA_CODES = 'DEVTEST0914';
r = await gen('v4', O3);
const tM = r.body && r.body.taskId;
check('M1 调试档：派出、次数不动', !!tM && (await row('v4')).c === 0, JSON.stringify(r.body));
r = await gen('v4', O3);
check('M2 调试档连点：也是接着等同一单（省一次火山的钱）', r.body && r.body.taskId === tM && r.body.resumed === true);
W.jobs.set(jobOf(tM), { status: 'failed', error: 'gen-fullchain 超时 900000ms' });
await poll(tM);
check('M3 调试档失败 → 次数不会退成负数', (await row('v4')).c === 0 && (await row('v4')).j === null);
delete process.env.DEV_BETA_CODES;

// ───────── S · /healthz 的 video 块 + 失败分类 ─────────
const st = videoGenStats();
check('S1 字段都在', ['worker', 'asked', 'dispatched', 'resumed', 'warming', 'limit', 'succeeded', 'failed', 'refunded', 'selfHeal', 'failKinds', 'lastFailKind', 'lastDispatchMs', 'maxDispatchMs'].every((k) => k in st), Object.keys(st).join(','));
// 上面一共：接着等 4 次（A2 A5 J3 M2）/ 叫醒 4 次（D1 F1 H2 I 的第二下）/ 到顶 2 次（C4 J5）；
//   失败 4 单（B 不合规 · E 丢单 · G 下载失败 · M 超时；K1 那单不是这只的、不算）→ 退 4 次 + H1 半路死掉的占位退 1 次 = 5。
check('S2 数得对：接着等 4 / 叫醒 4 / 到顶 2', st.resumed === 4 && st.warming === 4 && st.limit === 2, JSON.stringify(st));
check('S3 数得对：失败 4 单、每单都退了，再加半路死掉的占位 1 次', st.failed === 4 && st.refunded === 5, `failed=${st.failed} refunded=${st.refunded}`);
check('S4 失败分类落对了', st.failKinds.sensitive === 1 && st.failKinds.lost === 1 && st.failKinds.download === 1 && st.failKinds.timeout === 1 && st.failKinds.other === 0 && st.failKinds.model === 0, JSON.stringify(st.failKinds));
check('S5 做好了的单数', st.succeeded === 4, `succeeded=${st.succeeded}`);
check('S6 公网能看的这块里没有任何地址 / 宠物 id', !/https?:|v[1-4]\b|k\d+-1/.test(JSON.stringify(st)));
const K = (e, s = 'failed') => failKind(s, e);
check('S7 模型下线 → model（这时才是「要换模型了」）', K('seedance: The model or endpoint doubao-seedance-1-5-pro-251215 does not exist or you do not have access to it.') === 'model');
check('S8 欠费 → billing', K('seedance: The request failed because your account has an overdue balance.') === 'billing');
check('S9 日志里那行「② Seedance …」不会把抠图崩溃算成火山的错', K('② Seedance doubao-seedance-1-5-pro-251215 480p/5s\nffmpeg exited with code -11') === 'other');
check('S10 火山别的报错 → seedance', K('seedance: InternalServiceError') === 'seedance');

//   放在 S 后面：不打乱上面那几个计数。
const U4 = '44444444-4444-4444-8444-444444444444'; const O4 = 'oTestVideoAdminAbCdEfGh04';
await db.query(`INSERT INTO users (id, beta_code) VALUES ($1, 'DEMODEV')`, [U4]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [U4, O4]);
await addPet('v5', U4, 'https://cos.example.com/pets/idle/v5-old.webp');   // 有会动版（重做到顶）：不然 T 段的自愈会先把 N1 那次退回重开
await db.query(`UPDATE pets SET video_gen_count = 2 WHERE id = 'v5'`);
W.postMode = 'ok'; W.getMode = 'ok';
delete process.env.ADMIN_OPENIDS;
r = await gen('v5', O4);
check('N1 不在管理员名单：老码作废＝普通档 2 次，到顶 → limit', r.body && r.body.status === 'limit', JSON.stringify(r.body));
process.env.ADMIN_OPENIDS = `oSomeoneElseAbCdEfGh99,${O4}`;
r = await gen('v5', O4);
const tN = r.body && r.body.taskId;
check('N2 进了管理员名单 → 不用兑码，直接派出', !!tN, JSON.stringify(r.body));
check('N3 管理员做一次不记次数', (await row('v5')).c === 2);
done(jobOf(tN), 'n-admin');
await poll(tN);
r = await gen('v5', O4);
check('N4 做好之后再来一版（重做）也放行、还是不记次数', !!(r.body && r.body.taskId) && (await row('v5')).c === 2, JSON.stringify(r.body));
delete process.env.ADMIN_OPENIDS;

// v91 时代超时烧掉的旧账 / 换形象清掉会动版留下的账，都长一个样：名额到顶 + 身上没有会动版 + 没在飞单。
//   以前永远回 limit，免费档（上限 1 次）一次都做不出来、界面也没有任何出路。
await addPet('v6', U1);
await db.query(`UPDATE pets SET video_gen_count = 1 WHERE id = 'v6'`);   // 免费档那 1 次已经烧掉了
r = await gen('v6', O1);
const tT = r.body && r.body.taskId;
check('T1 烧光了但没做出来 → 再点时退回 1 次、当场重开一单', !!tT && r.body.count === 1, JSON.stringify(r.body));
check('T2 healthz 记了一笔自愈（selfHeal=1）', videoGenStats().selfHeal === 1, JSON.stringify(videoGenStats()));
check('T3 封顶记号落上（video_selfheal_count=1）', ((await db.query(`SELECT COALESCE(video_selfheal_count,0) AS h FROM pets WHERE id = 'v6'`)).rows[0].h) === 1);
W.jobs.set(jobOf(tT), { status: 'failed', error: 'seedance failed: x' });
await poll(tT);
rw = await row('v6');
check('T4 重开的这一单又失败 → 照常诚实退回', rw.c === 0 && rw.j === null, JSON.stringify(rw));
r = await gen('v6', O1);
const tT5 = r.body && r.body.taskId;
check('T5 退回后正常再做（正常扣，不再动用自愈）', !!tT5 && tT5 !== tT && r.body.count === 1, JSON.stringify(r.body));
done(jobOf(tT5), 't-healed');
await poll(tT5);
check('T6 这次做好了 → 会动版落上，困死解除', /t-healed\.webp$/.test((await row('v6')).idle_webp || ''));
// 换形象把会动版清掉（api/pets/[petId] 的 clearVideo 同款效果）→ 又困死；但这只已经自愈过 → 不再退，老实 limit
await db.query(`UPDATE pets SET idle_webp = NULL, idle_gif = NULL, idle_poster = NULL WHERE id = 'v6'`);
r = await gen('v6', O1);
check('T7 已自愈过一次 → 再困死也不退了（封顶，不封顶＝换一次形象白拿一次生成）', r.body && r.body.status === 'limit' && (await row('v6')).c === 1, JSON.stringify(r.body));
check('T8 自愈总数还是 1', videoGenStats().selfHeal === 1);
// default 档同样适用：2 次烧光、没有会动版 → 退 1 次再当场扣回，正常开单
await addPet('v7', U2);
await db.query(`UPDATE pets SET video_gen_count = 2 WHERE id = 'v7'`);
r = await gen('v7', O2);
check('T9 default 档困死同样自愈（退 1 次、当场扣回）', !!(r.body && r.body.taskId) && (await row('v7')).c === 2, JSON.stringify(r.body));
check('T10 自愈总数=2', videoGenStats().selfHeal === 2);
// 在飞单还挂着时绝不自愈：那一单还可能被续上 / 由最先看到失败的人退掉
await addPet('v8', U2);
await db.query(`UPDATE pets SET video_gen_count = 2, pending_video_job = 'kT-1', pending_video_at = now() WHERE id = 'v8'`);
W.jobs.set('kT-1', { status: 'running' });
const postsT = W.posts;
r = await gen('v8', O2);
check('T11 挂着在飞单 → 接着等那一单（不自愈、不重扣、不重派）', r.body && r.body.resumed === true && videoGenStats().selfHeal === 2 && W.posts === postsT, JSON.stringify(r.body));

// ───────── L · 2026-10-04 会动按绑定金属身份牌解锁：没绑牌 → locked，一分钱不花 ─────────
const postsL = W.posts;
r = await gen('vL', O1);
const lRow = (await db.query(`SELECT video_gen_count AS c, pending_video_job AS j FROM pets WHERE id = 'vL'`)).rows[0];
check('L1 没绑牌的宠物点生成 → locked、不扣次数、不占位、不派活', r.status === 200 && r.body && r.body.status === 'locked'
  && Number(lRow.c || 0) === 0 && !lRow.j && W.posts === postsL, JSON.stringify({ body: r.body, row: lRow }));
await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at, gift_pet_id) VALUES ('tag_vL', 'bound', 'vL', $1, now(), 'vL')`, [U1]); // 直接插的「绑着牌」也记上挂牌送的那份（排 bug 3-5：生成要绑着牌 + 领过这份；真绑牌走 bindTag / 启动补记会记）
await db.query(`UPDATE pets SET gift_tag_id = 'tag_vL' WHERE id = 'vL'`);
r = await gen('vL', O1);
check('L2 给它绑上牌之后 → 能正常派出', r.status === 200 && /^idle:/.test((r.body && r.body.taskId) || ''), JSON.stringify(r.body));

worker.closeAllConnections?.();
worker.close();
console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
