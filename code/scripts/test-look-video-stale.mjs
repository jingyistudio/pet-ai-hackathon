/**
 * 「换了 TA 的样子」之后 —— 端到端（2026-09-19 · create-1 + M-LOOK-VIDEO）
 *
 * 跑法：node scripts/test-look-video-stale.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实 api/pets/index.js、api/pets/[petId].js、
 * api/media/upload.js、api/genai/video.js、api/genai/task.js、lib/petvideo-reconcile.js；
 * 加工厂用本地小服务演。内容安全 / 送审换成本地替身（绝不连微信），存储用本机临时目录。
 * 🔴 不连线上库、不碰真加工厂、不出网、不花一分钱。
 *
 *   A  create-1：多宠家庭给第二只「重新画一版」→ 回的是第二只（不是最早建的那只）
 *   B  create-1：带了 id、这只却不在名下 → 200 + pet_not_found，第一只一个字都没动
 *   C  create-1：不带 id / createNew 照老样子（向后兼容）
 *   D  M-LOOK-VIDEO：「用我自己的图」上传 → 旧会动版清掉；在飞的那一单作废
 *   E  作废的那一单做好了：轮询回 failed（前端不会存回）、兜底落库不写、再点不接回旧单
 *   F  重画（POST 带 id）同样作废在飞的那一单
 *   G  PATCH 换回历史版同样作废；只改名字的 PATCH 不碰在飞的那一单
 *   H  派活那几秒里换了形象（占位被作废）→ 真 jobId 也记成作废，轮询回 failed
 *   I  没换形象的正常一单：照常 succeeded、照常替主人存上（不误伤）
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-petvideo-quota）——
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
// 送审替身：只记一行 media_assets（换形象次数封顶靠它数），不连微信。
const moderationStub = `
import { sql } from ${JSON.stringify(pathToFileURL(ROOT + '/lib/db.js').href)};
export async function moderatePublicImage({ petId, ownerId, blobUrl, assetType = 'generated_image' }) {
  await sql\`INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
    VALUES (\${petId}, \${ownerId || null}::uuid, \${assetType}, \${blobUrl}, true, 'pending')\`;
}
export async function registerAndCheck() { return { checkId: '', status: 'skip', reason: 'test' }; }
export async function isPublicImageApproved() { return true; }
export function fireImageModeration() {}
export default { moderatePublicImage, registerAndCheck, isPublicImageApproved, fireImageModeration };
`;
const secStub = `
export function isConfigured() { return false; }
export function lastSecCheck() { return null; }
export async function checkText() { return { pass: true, skipped: true }; }
export async function checkTexts() { return { pass: true, skipped: true }; }
export async function mediaCheckAsync() { return { ok: false, skipped: true, reason: 'test' }; }
export default { isConfigured, lastSecCheck, checkText, checkTexts, mediaCheckAsync };
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: {
    [pathToFileURL(ROOT + '/lib/init.js').href]: initStub,
    [pathToFileURL(ROOT + '/lib/moderation.js').href]: moderationStub,
    [pathToFileURL(ROOT + '/lib/wechat-sec.js').href]: secStub,
  },
} });

// —— 保险：除了本机的假加工厂，任何出网请求一律当场回空（绝不连线上）——
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const u = String(url && url.url ? url.url : url);
  if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
  return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
};

// —— 假加工厂 ——
const W = { postDelay: 0, jobs: new Map(), seq: 0 };
const worker = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, obj, delay = 0) => setTimeout(() => {
    if (res.destroyed || res.writableEnded) return;
    res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj));
  }, delay);
  if (u.pathname === '/healthz') return send(200, { status: 'ok' });
  if (u.pathname === '/idle' && req.method === 'POST') {
    for await (const _ of req) { /* 读完请求体 */ }
    const jobId = `s${++W.seq}-1`;
    W.jobs.set(jobId, { status: 'running' });
    return send(200, { jobId }, W.postDelay);
  }
  if (u.pathname === '/idle' && req.method === 'GET') {
    const j = W.jobs.get(u.searchParams.get('jobId') || '');
    if (!j) return send(404, { status: 'failed', error: '无此任务' });
    return send(200, j);
  }
  return send(404, { error: 'Not Found' });
});
await new Promise((r) => worker.listen(0, '127.0.0.1', r));

const STORE = mkdtempSync(join(tmpdir(), 'mm-look-'));
process.env.PETVIDEO_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
process.env.SOURCE_GATE = 'off';
process.env.STORAGE_PROVIDER = 'local';
process.env.STORAGE_LOCAL_DIR = STORE;
// 2026-10-01 图审绕过修复起，PATCH 把形象换成「外站」URL 一律 422（api/pets/[petId].js _changedToExternal）。
//   本测试的假图都放在 cos.example.com，得把它登记成自家存储，不然 G 组的「PATCH 换图」被当成外站拦掉、根本走不到作废那一步。
process.env.STORAGE_COS_PUBLIC_BASE = 'https://cos.example.com';
delete process.env.IMAGE_REMBG_URL;
for (const k of ['DEV_BETA_CODES', 'DEV_QUOTA_OPENIDS', 'FREE_TIER_FROM', 'ADMIN_OPENIDS']) delete process.env[k];

const imp = async (p) => (await import(pathToFileURL(ROOT + p).href));
const petsApi = (await imp('/api/pets/index.js')).default;
const petApi = (await imp('/api/pets/[petId].js')).default;
const uploadApi = (await imp('/api/media/upload.js')).default;
const videoApi = (await imp('/api/genai/video.js')).default;
const taskApi = (await imp('/api/genai/task.js')).default;
const { reconcileOwnerPendingVideos } = await imp('/lib/petvideo-reconcile.js');

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { resolve({ status: this.statusCode, body: d == null ? null : d }); return this; },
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

// —— 人和宠物：U1 家里先养了猫 A（最早建），后养了狗 B ——
const U1 = '11111111-1111-4111-8111-111111111111'; const O1 = 'oTestLookVideoAbCdEfGh01';
const U2 = '22222222-2222-4222-8222-222222222222'; const O2 = 'oTestLookVideoAbCdEfGh02';
await db.query(`INSERT INTO users (id, beta_code) VALUES ($1, 'DEMOVIP')`, [U1]);   // vip：会动版 5 次，够这里折腾
await db.query(`INSERT INTO users (id) VALUES ($1)`, [U2]);
for (const [u, o] of [[U1, O1], [U2, O2]]) {
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [u, o]);
}
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url, idle_webp, idle_gif, idle_poster, created_at)
  VALUES ('pa', $1, '咪咪', 'cat', 'ready', 'https://cos.example.com/pets/pa/a1.png', 'https://cos.example.com/pets/idle/a-old.webp', 'https://cos.example.com/pets/idle/a-old.gif', 'https://cos.example.com/pets/idle/a-old.png', now() - interval '2 days')`, [U1]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url, created_at)
  VALUES ('pb', $1, '豆豆', 'dog', 'ready', 'https://cos.example.com/pets/pb/b1.png', now() - interval '1 day')`, [U1]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('px', $1, '别人家', 'cat', 'ready', 'https://cos.example.com/pets/px/x.png')`, [U2]);
// 2026-10-04 起「会动」按绑定金属身份牌解锁（lib/pet-unlock.js）：本测试测的是换样子作废旧单那套，前提是这几只能生成 → 都绑上牌。
for (const [pid, uid] of [['pa', U1], ['pb', U1], ['px', U2]]) {
  await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at, gift_pet_id) VALUES ($1, 'bound', $2, $3, now(), $2)`, ['tag_' + pid, pid, uid]); // 直接插的「绑着牌」也记上挂牌送的那份（排 bug 3-5：生成要绑着牌 + 领过这份；真绑牌走 bindTag / 启动补记会记）
  await db.query(`UPDATE pets SET gift_tag_id = $1 WHERE id = $2`, ['tag_' + pid, pid]);
}

const H1 = { 'x-wx-openid': O1 };
const row = async (id) => (await db.query(`SELECT id, name, species, image_url, idle_webp, idle_gif, idle_poster,
  COALESCE(video_gen_count,0) AS c, pending_video_job AS j, stale_video_job AS s FROM pets WHERE id = $1`, [id])).rows[0];
const gen = (petId, imageUrl) => call(videoApi, { method: 'POST', headers: H1, body: { petId, imageUrl } });
const poll = (taskId) => call(taskApi, { method: 'GET', query: { id: taskId } });
const jobOf = (taskId) => String(taskId || '').slice(5);
const done = (job, name) => W.jobs.set(job, { status: 'succeeded', idleWebp: `https://cos.example.com/pets/idle/${name}.webp`, idleGif: `https://cos.example.com/pets/idle/${name}.gif`, idlePoster: `https://cos.example.com/pets/idle/${name}.png` });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// ───────── A · create-1：给第二只重画 → 回第二只 ─────────
let r = await call(petsApi, { method: 'POST', headers: H1, body: { id: 'pb', name: '豆豆', imageUrl: 'https://cos.example.com/pets/pb/b2.png', species: 'dog' } });
check('A1 重画第二只 → 回的是第二只（不是最早建的猫）', r.status === 200 && r.body && r.body.pet && r.body.pet.id === 'pb' && r.body.updated === true, JSON.stringify(r.body && r.body.pet && r.body.pet.id));
check('A2 新形象落在第二只身上', /b2\.png$/.test((await row('pb')).image_url));
let ra = await row('pa');
check('A3 第一只一个字没动（形象 / 会动版 / 物种都还在）', /a1\.png$/.test(ra.image_url) && /a-old\.webp$/.test(ra.idle_webp || '') && ra.species === 'cat', JSON.stringify(ra));

// ───────── B · create-1：带了 id 却不在名下 → pet_not_found，不回落第一只 ─────────
r = await call(petsApi, { method: 'POST', headers: H1, body: { id: 'px', imageUrl: 'https://cos.example.com/evil.png' } });
check('B1 别人家的 id → 200 + pet_not_found', r.status === 200 && r.body && r.body.code === 'pet_not_found' && !r.body.pet, JSON.stringify(r.body));
r = await call(petsApi, { method: 'POST', headers: H1, body: { id: 'pet_gone', imageUrl: 'https://cos.example.com/new.png' } });
check('B2 已删掉的 id → 200 + pet_not_found', r.status === 200 && r.body && r.body.code === 'pet_not_found', JSON.stringify(r.body));
ra = await row('pa');
check('B3 第一只没被盖、会动版没被清', /a1\.png$/.test(ra.image_url) && /a-old\.webp$/.test(ra.idle_webp || ''), JSON.stringify(ra));
check('B4 别人家那只也没动', /x\.png$/.test((await row('px')).image_url));

// ───────── C · 向后兼容 ─────────
r = await call(petsApi, { method: 'POST', headers: H1, body: { name: '小新', imageUrl: 'https://cos.example.com/pets/new/c1.png', species: 'cat', createNew: true } });
check('C1 createNew 照常新建', r.status === 201 && r.body && r.body.created === true && r.body.pet && r.body.pet.id !== 'pa' && r.body.pet.id !== 'pb', JSON.stringify(r.body && r.body.pet && r.body.pet.id));
r = await call(petsApi, { method: 'POST', headers: H1, body: {} });
check('C2 什么都不带 → 照老样子回第一只', r.status === 200 && r.body && r.body.pet && r.body.pet.id === 'pa' && r.body.created === false);

// ───────── D · 「用我自己的图」：旧会动版清掉 + 在飞那一单作废 ─────────
r = await gen('pa', 'https://cos.example.com/pets/pa/a1.png');
const tD = r.body && r.body.taskId;
check('D0 猫 A 先点了「让 TA 动起来」→ 派出一单', !!tD && (await row('pa')).j === jobOf(tD), JSON.stringify(r.body));
r = await call(uploadApi, { method: 'POST', headers: H1, body: { petId: 'pa', dataUrl: PNG, assetType: 'generated_image' } });
ra = await row('pa');
check('D1 上传成功', r.status === 200 && r.body && r.body.url, JSON.stringify(r.body));
check('D2 换上了新图', ra.image_url && ra.image_url !== 'https://cos.example.com/pets/pa/a1.png', ra.image_url);
check('D3 旧会动版（webp / gif / 首帧）一起清掉', ra.idle_webp === null && ra.idle_gif === null && ra.idle_poster === null, JSON.stringify(ra));
check('D4 在飞的那一单作废：挂起清掉、记进 stale_video_job', ra.j === null && ra.s === jobOf(tD), JSON.stringify(ra));
check('D5 名额不另退（那一单的活照样花了钱）', ra.c === 1, `c=${ra.c}`);

// ───────── E · 作废的那一单做好了 ─────────
r = await poll(tD);
check('E1 还在做时轮询 → failed（前端停止等它）', r.body && r.body.status === 'failed' && r.body.code === 'image_changed', JSON.stringify(r.body));
done(jobOf(tD), 'a-stale');
r = await poll(tD);
check('E2 做好了轮询 → 还是 failed，不把旧样子交给前端', r.body && r.body.status === 'failed' && !r.body.idleWebp, JSON.stringify(r.body));
await reconcileOwnerPendingVideos(U1);
ra = await row('pa');
check('E3 重开 App 兜底也不会把旧样子补写上去', ra.idle_webp === null, JSON.stringify(ra));
const postsBefore = W.seq;
r = await gen('pa', ra.image_url);
check('E4 再点「让 TA 动起来」→ 开新单，不接回旧那单', r.body && r.body.taskId && r.body.taskId !== tD && !r.body.resumed && W.seq === postsBefore + 1, JSON.stringify(r.body));
const tE = r.body && r.body.taskId;
r = await call(videoApi, { method: 'POST', headers: H1, body: { petId: 'pa', taskId: tD, refund: true } });
check('E5 前端照老样子来退旧那单 → 不退（不多退）', r.body && r.body.refunded === false && (await row('pa')).c === 2, JSON.stringify(r.body));

// ───────── I · 正常那一单不受影响 ─────────
done(jobOf(tE), 'a-fresh');
r = await poll(tE);
ra = await row('pa');
check('I1 没换形象的一单 → 照常 succeeded', r.body && r.body.status === 'succeeded' && /a-fresh\.webp$/.test(r.body.idleWebp || ''), JSON.stringify(r.body));
check('I2 照常替主人存上、清挂起', /a-fresh\.webp$/.test(ra.idle_webp || '') && ra.j === null, JSON.stringify(ra));

// ───────── F · 重画（POST 带 id）同样作废在飞那一单 ─────────
r = await gen('pb', 'https://cos.example.com/pets/pb/b2.png');
const tF = r.body && r.body.taskId;
check('F0 狗 B 派出一单', !!tF && (await row('pb')).j === jobOf(tF));
r = await call(petsApi, { method: 'POST', headers: H1, body: { id: 'pb', imageUrl: 'https://cos.example.com/pets/pb/b3.png' } });
let rb = await row('pb');
check('F1 重画后回的还是 B', r.body && r.body.pet && r.body.pet.id === 'pb');
check('F2 在飞那一单作废、次数按老规矩清零', rb.j === null && rb.s === jobOf(tF) && rb.c === 0, JSON.stringify(rb));
done(jobOf(tF), 'b-stale');
r = await poll(tF);
await reconcileOwnerPendingVideos(U1);
rb = await row('pb');
check('F3 旧那单做好了 → 轮询 failed、库里也没被补写', r.body && r.body.status === 'failed' && rb.idle_webp === null, JSON.stringify({ body: r.body, rb }));

// ───────── G · PATCH 换回历史版；只改名字不碰 ─────────
r = await gen('pb', 'https://cos.example.com/pets/pb/b3.png');
const tG = r.body && r.body.taskId;
r = await call(petApi, { method: 'PATCH', query: { petId: 'pb' }, headers: H1, body: { name: '豆豆二号' } });
rb = await row('pb');
check('G1 只改名字的 PATCH → 在飞那一单原样挂着', r.status === 200 && rb.j === jobOf(tG) && rb.name === '豆豆二号', JSON.stringify(rb));
r = await call(petApi, { method: 'PATCH', query: { petId: 'pb' }, headers: H1, body: { imageUrl: 'https://cos.example.com/pets/pb/b2.png' } });
rb = await row('pb');
check('G2 PATCH 换图 → 在飞那一单作废', r.status === 200 && rb.j === null && rb.s === jobOf(tG) && /b2\.png$/.test(rb.image_url), JSON.stringify(rb));
r = await poll(tG);
check('G3 轮询那一单 → failed', r.body && r.body.status === 'failed', JSON.stringify(r.body));
// 会动版做好后前端 PATCH 回 idleWebp（不带新图）→ 不算换形象，不作废
r = await gen('pb', 'https://cos.example.com/pets/pb/b2.png');
const tG4 = r.body && r.body.taskId;
r = await call(petApi, { method: 'PATCH', query: { petId: 'pb' }, headers: H1, body: { idleWebp: 'https://cos.example.com/pets/idle/x.webp', imageUrl: 'https://cos.example.com/pets/pb/b2.png' } });
rb = await row('pb');
check('G4 存会动版的 PATCH（带 idleWebp）→ 不当成换形象', rb.j === jobOf(tG4) && rb.s === jobOf(tG), JSON.stringify(rb));
W.jobs.set(jobOf(tG4), { status: 'failed', error: 'x' });
await poll(tG4);

// ───────── H · 派活那几秒里换了形象 ─────────
W.postDelay = 1500;
const pending = gen('pa', (await row('pa')).image_url);
await new Promise((res) => setTimeout(res, 300));   // 占位已写上、加工厂还没回话
const mid = await row('pa');
check('H0 派活中：挂着的是占位', String(mid.j || '').startsWith('~r:'), JSON.stringify(mid));
r = await call(uploadApi, { method: 'POST', headers: H1, body: { petId: 'pa', dataUrl: PNG, assetType: 'generated_image' } });
r = await pending;
const tH = r.body && r.body.taskId;
ra = await row('pa');
check('H1 这一单照样把 taskId 给前端（活已经派出去了）', !!tH, JSON.stringify(r.body));
check('H2 作废记录从占位换成了真 jobId、挂起是空的', ra.s === jobOf(tH) && ra.j === null, JSON.stringify(ra));
done(jobOf(tH), 'a-mid');
r = await poll(tH);
check('H3 轮询这一单 → failed（旧样子不会被存回新形象）', r.body && r.body.status === 'failed', JSON.stringify(r.body));
W.postDelay = 0;

worker.closeAllConnections?.();
worker.close();
try { rmSync(STORE, { recursive: true, force: true }); } catch (e) {}
console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
