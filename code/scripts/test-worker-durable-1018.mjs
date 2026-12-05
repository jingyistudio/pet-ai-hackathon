/**
 *
 * 跑法：node scripts/test-worker-durable-1018.mjs
 *
 * 背景：15:27 派出的一单，约 9 分钟后接手它的加工厂实例没了（日志里 15:36:05 新开机），后台问进度回 404，当丢单退了次数，出片钱已烧。
 *   原因两种还没分开：① 扩容出第二台、问进度被分到新那台；② 实例被杀 / OOM。任务表只在内存里，两种都会 404。
 *
 *   D1 桶里那份记录是白名单：单号 / 状态 / 步骤 / 时间戳 / 成品地址（+ 做片检查的数）；petId / owner / openid / 待机图地址一个字都不放
 *   D2 问进度的人看到什么（纯函数）：心跳新＝还在做；2 分钟 / 4 分 59 秒没刷新仍＝还在做；满 5 分钟＝worker_died；有结局直接回结局
 *   D3 单号格式：不是我们生成的格式一律 404、不去读桶（防拼路径）
 *   D4 一台写、另一台读（扩容出第二台）：还在做 / 做完了 / 心跳停了判死 / 桶里没有 404 / 读桶失败 503（后台当「联系不上」不动不退）
 *   D5 写桶失败不拦着做片：写不上只记日志、记 stats；结局那次多试几次
 *   D6 🔴 同步调用卡主线程不能被判死：真的把主线程同步卡住一段（按比例缩放：卡 1.2 秒、阈值 3 秒 ＝ 真实 120 秒 / 300 秒），
 *      卡住期间心跳确实停了（说明为什么要在同步前后补写），卡完 / 卡之前的补写让记录始终是新的、不会被判死
 *   D7 日志一行带齐：单号 / 步骤 / 进程内存 / 容器内存（含上限、峰值）/ 开机标识 / 哪台 / 活了多久；不带宠物信息
 *   D8 真起两个 worker 进程共用一个存储：A 做完一单，B（另一台）从桶里答出同样结局；手写「心跳新」→ running、「心跳停 10 分钟」→ worker_died、没有 → 404；
 *      /healthz 带 boot / mem / state；/idle-diag 默认 404（不再被外人一打就卡事件循环）
 *   D9 接线（静态）：frameDataUrl 有 30 秒上限；judgeAll 里同步调用前后补写心跳；idle-worker 派活落桶、问进度落另一台读桶、做完收心跳
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS = await import(pathToFileURL(ROOT + '/tools/pet-video-pipeline/job-state.mjs').href);
const { createJobStore, makeRecord, view, logLine, memSnapshot, SAFE_JOB_ID, stateKey } = JS;

let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 假存储：Map；可注入「写失败 n 次」
function fakeStorage() {
  const m = new Map(); const st = { putFail: 0, puts: 0 };
  return {
    m, st,
    put: async (key, data) => { st.puts += 1; if (st.putFail > 0) { st.putFail -= 1; throw new Error('cos down'); } m.set(key, Buffer.from(data)); return { key, url: 'mem://' + key }; },
    get: async (key) => m.get(key) || null,
    publicUrl: (key) => 'mem://' + key,
    activeProvider: () => 'local',
  };
}
const readerOf = (storage, mode = {}) => async (jobId) => {
  if (mode.error) return { state: 'error' };
  const b = storage.m.get(stateKey(jobId));
  return b ? { state: 'ok', rec: JSON.parse(b.toString('utf8')) } : { state: 'missing' };
};
const recOf = (storage, id) => JSON.parse(storage.m.get(stateKey(id)).toString('utf8'));

// ── D1 ───────────────────────────────────────────────────────
section('D1 桶里记录是白名单');
{
  const dirty = {
    status: 'succeeded', step: 'upload', kind: 'skill', petId: 'pet_SECRET', ownerId: 'u-SECRET', openid: 'oSECRET', idleWebp: 'https://x/pets/idle/PETIDLE.webp', poster: 'https://x/pets/idle/POSTER.png',
    workDir: '/tmp/skill-abc', clips: { shake: { webp: 'https://b/pets/skill/skill-a-1-shake.webp', gif: 'https://b/pets/skill/skill-a-1-shake.gif', petId: 'pet_SECRET' }, bad: { webp: 'file:///etc/passwd', gif: 'x' } },
    failed: ['highfive'], tokens: 1234, checks: { shake: { attempts: 1, why: '', seamFirst: 3.2 } },
  };
  const rec = makeRecord('skill-abc12345-1', dirty, { createdAt: '2026-10-18T07:27:19.000Z', startedAt: '2026-10-18T07:27:20.000Z', now: Date.parse('2026-10-18T07:40:00.000Z'), bootId: 'ab12cd' });
  const s = JSON.stringify(rec);
  check('D1 没有 petId / owner / openid / 待机图 / 首帧 / 工作目录', !/SECRET|PETIDLE|POSTER|workDir|skill-abc\b|passwd/.test(s), s.slice(0, 220));
  check('D1 有：单号 / 状态 / 步骤 / 时间戳 / 成品地址 / 失败的是哪几段 / 开机标识', rec.jobId === 'skill-abc12345-1' && rec.status === 'succeeded' && rec.step === 'upload' && rec.createdAt && rec.startedAt && rec.updatedAt && rec.finishedAt
    && rec.clips.shake.webp.startsWith('https://b/') && rec.failed.join() === 'highfive' && rec.boot === 'ab12cd');
  check('D1 成品地址只认 http(s)：file:// 之类的不放；成品里多出来的字段（petId）也不抄', Object.keys(rec.clips).join() === 'shake' && Object.keys(rec.clips.shake).sort().join() === 'gif,webp');
  // 10-19 起 checks 多了贴边哪一边 / 每次出片 tries / 缩略图地址，上限 6KB → 12KB
  const big = makeRecord('skill-abc12345-2', { status: 'succeeded', clips: {}, failed: [], checks: { x: 'y'.repeat(13000) } }, { createdAt: '', now: 0, bootId: '' });
  check('D1 做片检查的数太大（>12KB）就不放', JSON.stringify(big.checks) === '{}');
  const mid = makeRecord('skill-abc12345-2', { status: 'succeeded', clips: {}, failed: [], checks: { x: 'y'.repeat(7000) } }, { createdAt: '', now: 0, bootId: '' });
  check('D1 7KB 的（四段都带 tries / 贴边）照放', JSON.stringify(mid.checks).length > 7000);
  const run = makeRecord('skill-abc12345-3', { status: 'running', step: 'gen', clips: { shake: { webp: 'https://b/x', gif: 'https://b/y' } } }, { createdAt: '', now: 0, bootId: '' });
  check('D1 还在做的那份没有 clips / failed（只有结局才带）', run.clips === undefined && run.failed === undefined && run.finishedAt === null);
  const ff = makeRecord('skill-abc12345-4', { status: 'failed', error: 'e'.repeat(500) }, { createdAt: '', now: 0, bootId: '' });
  check('D1 失败原因限长 200', ff.error.length === 200);
}

// ── D2 ───────────────────────────────────────────────────────
section('D2 问进度的人看到什么（view）');
{
  const base = Date.parse('2026-10-18T07:40:00.000Z');
  const mk = (status, agoMs) => ({ status, step: 'gen', updatedAt: new Date(base - agoMs).toISOString() });
  const STALE = 5 * 60 * 1000;
  check('D2 心跳 20 秒前 → 还在做', view(mk('running', 20000), base, STALE).status === 'running');
  check('D2 排队中、心跳新 → queued', view(mk('queued', 5000), base, STALE).status === 'queued');
  check('D2 🔴 心跳 2 分钟前（一步同步卡 2 分钟）→ 仍是还在做，不能判死', view(mk('running', 120000), base, STALE).status === 'running');
  check('D2 心跳 4 分 59 秒前 → 仍是还在做', view(mk('running', 299000), base, STALE).status === 'running');
  const dead = view(mk('running', 300000), base, STALE);
  check('D2 满 5 分钟没刷新 → failed / worker_died（后台一问就退次数）', dead.status === 'failed' && dead.error === 'worker_died');
  check('D2 时间戳坏了 → 当 worker_died（不能永远「还在做」）', view({ status: 'running', updatedAt: 'x' }, base, STALE).error === 'worker_died');
  const ok = view({ status: 'succeeded', clips: { shake: { webp: 'w', gif: 'g' } }, failed: ['spin'], checks: { a: 1 }, tokens: 9, updatedAt: new Date(base - 3600000).toISOString() }, base, STALE);
  check('D2 已有结局的：不管心跳多旧都直接回结局（成品在桶里）', ok.status === 'succeeded' && ok.clips.shake.webp === 'w' && ok.failed.join() === 'spin' && ok.tokens === 9);
  check('D2 failed 结局直接回', view({ status: 'failed', error: 'job_timeout', updatedAt: new Date(base - 3600000).toISOString() }, base, STALE).error === 'job_timeout');
}

// ── D3 ───────────────────────────────────────────────────────
section('D3 单号格式');
{
  const ids = ['skill-mvdi62to-1', 'skill-abcd-12'];
  check('D3 我们生成的格式认', ids.every((i) => SAFE_JOB_ID.test(i)));
  const bad = ['../etc/passwd', 'skill-../x-1', 'skill-A-1', 'idle-abc-1', 'skill-mvdi62to-', 'skill-mvdi62to-1/../../x', '', 'skill-' + 'a'.repeat(30) + '-1'];
  check('D3 别的格式一律不认', bad.every((i) => !SAFE_JOB_ID.test(i)), bad.filter((i) => SAFE_JOB_ID.test(i)).join());
  let called = 0;
  const store = createJobStore({ storage: fakeStorage(), read: async () => { called += 1; return { state: 'missing' }; } });
  const r = await store.lookup('../../etc/passwd');
  check('D3 不认的单号：404，且根本没去读桶', r.code === 404 && called === 0);
  store.close();
}

// ── D4 ───────────────────────────────────────────────────────
section('D4 一台写、另一台读（扩容出了第二台）');
{
  process.env.SKILL_HEARTBEAT_MS = '60';
  const storage = fakeStorage();
  let clock = Date.parse('2026-10-18T07:27:20.000Z');
  const A = createJobStore({ storage, bootId: 'A', now: () => clock });
  const B = createJobStore({ storage, bootId: 'B', now: () => clock, read: readerOf(storage) });
  const ID = 'skill-mvdi62to-1';
  await A.begin(ID);
  check('D4 派活时先落一份 queued', recOf(storage, ID).status === 'queued' && recOf(storage, ID).boot === 'A');
  A.track(ID, { status: 'running', kind: 'skill', step: 'gen' });
  await sleep(30);
  check('D4 状态变了就写：running / gen', recOf(storage, ID).status === 'running' && recOf(storage, ID).step === 'gen' && !!recOf(storage, ID).startedAt);
  let r = await B.lookup(ID);
  check('D4 另一台问：心跳新 → 200 还在做（不再 404）', r.code === 200 && r.body.status === 'running' && r.body.step === 'gen', JSON.stringify(r));
  // 心跳：时间往前走，tick 会刷新 updatedAt
  const u0 = recOf(storage, ID).updatedAt;
  clock += 20000; await sleep(200);
  check('D4 心跳在刷新 updatedAt', recOf(storage, ID).updatedAt > u0);
  // 做完
  A.track(ID, { status: 'succeeded', kind: 'skill', step: 'upload', clips: { shake: { webp: 'https://b/p/skill-mvdi62to-1-shake.webp', gif: 'https://b/p/skill-mvdi62to-1-shake.gif' } }, failed: ['highfive', 'spin'], checks: { shake: { attempts: 1 } }, tokens: 777 });
  await A.end(ID);
  r = await B.lookup(ID);
  check('D4 做完了：另一台直接回结局（成品地址 / 没做好的几段 / 检查）——结果有人取了', r.code === 200 && r.body.status === 'succeeded' && r.body.clips.shake.webp.endsWith('shake.webp') && r.body.failed.join() === 'highfive,spin' && r.body.tokens === 777);
  // 实例没了：心跳停
  const ID2 = 'skill-mvdi62to-2';
  await A.begin(ID2); A.track(ID2, { status: 'running', kind: 'skill', step: 'gen' }); await sleep(30);
  A.close(); // 模拟 A 这台没了：不再写
  clock += 4 * 60 * 1000;
  check('D4 实例没了 4 分钟：另一台问仍是还在做（没到 5 分钟，不误判）', (await B.lookup(ID2)).body.status === 'running');
  clock += 61 * 1000;
  r = await B.lookup(ID2);
  check('D4 满 5 分钟：failed / worker_died（后台一问就按失败结账、退次数）', r.code === 200 && r.body.status === 'failed' && r.body.error === 'worker_died', JSON.stringify(r));
  check('D4 桶里没有这一单 → 404（真的无此任务）', (await B.lookup('skill-mvdi62to-9')).code === 404);
  const Be = createJobStore({ storage, read: readerOf(storage, { error: true }) });
  check('D4 读桶失败（网络 / 5xx）→ 503，不是 404（后台当「联系不上」：不动、不退）', (await Be.lookup(ID)).code === 503);
  const st = B.stats();
  check('D4 stats：读了几次 / 404 几次 / 从桶里答了几次', st.reads >= 5 && st.readMissing >= 1 && st.servedFromStore >= 3, JSON.stringify(st));
  B.close(); Be.close();
  delete process.env.SKILL_HEARTBEAT_MS;
}

// ── D5 ───────────────────────────────────────────────────────
section('D5 写桶失败不拦着做片');
{
  const storage = fakeStorage(); const logs = [];
  const S = createJobStore({ storage, bootId: 'X', log: (l) => logs.push(l) });
  storage.st.putFail = 99;
  const t0 = Date.now();
  await S.begin('skill-aaaa1111-1');
  check('D5 派活时写不上：最多等 2.5 秒就放行（不拦着派活）', Date.now() - t0 < 3500);
  S.track('skill-aaaa1111-1', { status: 'running', step: 'gen' });
  S.track('skill-aaaa1111-1', { status: 'succeeded', clips: {}, failed: [], checks: {}, tokens: 0 });
  await S.end('skill-aaaa1111-1');
  check('D5 一直写不上：不抛错、记 stats.fails、记一行日志', S.stats().fails >= 3 && /state-write-failed/.test(logs.join('\n')));
  storage.st.putFail = 2;
  const S2 = createJobStore({ storage, bootId: 'X', log: () => {} });
  await S2.begin('skill-aaaa1111-2');
  storage.st.putFail = 2; // 结局那次前两次写不上、第三次成
  S2.track('skill-aaaa1111-2', { status: 'succeeded', clips: {}, failed: ['shake'], checks: {}, tokens: 0 });
  await S2.end('skill-aaaa1111-2');
  check('D5 结局那次多试几次：前两次写不上、第三次成了 → 桶里是结局', storage.m.has(stateKey('skill-aaaa1111-2')) && recOf(storage, 'skill-aaaa1111-2').status === 'succeeded');
  S.close(); S2.close();
}

// ── D6 🔴 同步卡主线程 ─────────────────────────────────────────
section('D6 同步调用卡住主线程不能被判死（按比例缩放：卡 1.2 秒、阈值 3 秒 ＝ 真实 120 秒 / 300 秒）');
{
  process.env.SKILL_HEARTBEAT_MS = '100'; process.env.SKILL_STALE_MS = '3000';
  const storage = fakeStorage();
  const S = createJobStore({ storage, bootId: 'S' });
  const ID = 'skill-bbbb2222-1';
  await S.begin(ID); S.track(ID, { status: 'running', step: 'judge' });
  await sleep(250); // 让心跳走几下
  const writesBefore = S.stats().writes;
  await S.beat(ID); // 同步调用前补写
  const blockStart = Date.now();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); // 真·同步卡住主线程 1.2 秒（等价于 spawnSync 卡住）
  const blocked = Date.now() - blockStart;
  const hbDuring = S.stats().writes - writesBefore; // 卡住期间：setInterval 的回调一次都没执行（只有刚才那次补写）
  const midRec = recOf(storage, ID); const age = Date.now() - Date.parse(midRec.updatedAt);
  check('D6 主线程确实被卡住了 ≥1.2 秒', blocked >= 1150, blocked + 'ms');
  check('D6 卡住期间心跳没走（这就是要在同步调用前后补写的原因）：除了卡前那次补写，没有新的写', hbDuring <= 1, 'writes during block=' + hbDuring);
  check('D6 🔴 卡完立刻看：记录年龄 ≈ 卡住的时长（1.2 秒）< 阈值 3 秒 → 不会被判死', age >= 1100 && age < 3000 && view(midRec, Date.now(), 3000).status === 'running', 'age=' + age + 'ms');
  await S.beat(ID); // 同步调用后补写
  const afterRec = recOf(storage, ID);
  check('D6 卡完补写一次：记录重新变新（年龄 <300ms）', Date.now() - Date.parse(afterRec.updatedAt) < 300);
  check('D6 比例：卡住时长 / 阈值 = 0.4，等价真实「卡 2 分钟 / 阈值 5 分钟」', Math.abs(1200 / 3000 - 120 / 300) < 1e-9);
  // 要是不补写、心跳也被饿到超过阈值（只作对照：真实代码里每处同步最长 30 秒，远低于 5 分钟）
  const old = { ...afterRec, updatedAt: new Date(Date.now() - 3100).toISOString() };
  check('D6 对照：真超过阈值（3.1 秒没刷新）才会判死 —— 所以同步阻塞必须「明显短于阈值」，真实代码里最长 30 秒（frameDataUrl 加了 timeout）', view(old, Date.now(), 3000).error === 'worker_died');
  // 日志里的 lagMs：主线程被同步调用卡住 1.2 秒，卡完下一行日志必须能看出来（线上排「是不是被卡死」就靠它）
  logLine('skill-bbbb2222-1', 'judge', 'S'); // 先读一次把计数清零
  await sleep(100);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
  await sleep(100); // 让监测的定时器有机会醒来记一笔
  const lagLine = logLine('skill-bbbb2222-1', 'judge', 'S');
  const lagN = Number((/lagMs=(\d+)/.exec(lagLine) || [])[1]);
  check('D6 日志里 lagMs 能看见刚才那次卡住（≥1000 毫秒）', lagN >= 1000, lagLine.match(/lagMs=\S+/)[0]);
  const calm = (await sleep(150), logLine('skill-bbbb2222-1', 'judge', 'S'));
  check('D6 之后没再卡：下一行 lagMs 回到正常（<300 毫秒）', Number((/lagMs=(\d+)/.exec(calm) || [])[1]) < 300, calm.match(/lagMs=\S+/)[0]);
  S.close(); delete process.env.SKILL_HEARTBEAT_MS; delete process.env.SKILL_STALE_MS;
}

// ── D7 日志 ──────────────────────────────────────────────────
section('D7 日志一行带齐');
{
  const line = logLine('skill-cccc3333-1', 'gen', 'ab12cd', 'hb');
  check('D7 单号 / 步骤 / 进程内存 / 峰值 / 容器内存 / 开机标识 / 哪台 / 活了多久 都在',
    /job=skill-cccc3333-1 step=gen rss=\d+MB peakRss=(\d+MB|-) cg=(\S+) cgPeak=(\S+) cpuMs=(\d+|-) tmpFree=(\d+\/\d+MB|-) lagMs=(\d+|-) boot=ab12cd host=\S+ up=\d+s hb$/.test(line), line);
  check('D7 host 是本机主机名；不带宠物 / 用户 / 图片地址', line.includes('host=' + os.hostname()) && !/pet|owner|openid|http/i.test(line.replace('host=' + os.hostname(), '')));
  const m = memSnapshot();
  check('D7 memSnapshot 形状：rss 是数、容器内存本机没有就是 null', typeof m.rssMB === 'number' && 'cgMB' in m && 'cgLimitMB' in m && 'cgPeakMB' in m);
}

// ── D8 真起进程 ──────────────────────────────────────────────
section('D8 真起两个 worker 进程共用一个存储（A 写、B 读＝扩容出的第二台）');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wkstore-'));
  const mkEnv = (port, extra = {}) => Object.assign({}, process.env, {
    PORT: String(port), ARK_API_KEY: 'dry-no-call', STORAGE_PROVIDER: 'local', STORAGE_LOCAL_DIR: dir,
    STORAGE_COS_PUBLIC_BASE: 'https://mm-1234.cos.ap-shanghai.myqcloud.com', STORAGE_COS_BUCKET: 'mm-1234', SKILL_JOB_MAX_MS: '20000', NODE_NO_WARNINGS: '1',
  }, extra);
  const portA = 21000 + Math.floor(Math.random() * 9000); const portB = portA + 1;
  const spawnW = (port, extra) => spawn('node', [ROOT + '/tools/pet-video-pipeline/idle-worker.mjs'], { env: mkEnv(port, extra), stdio: ['ignore', 'ignore', 'ignore'] });
  const A = spawnW(portA); const B = spawnW(portB);
  const get = async (port, p2) => { try { const r = await fetch(`http://127.0.0.1:${port}${p2}`, { signal: AbortSignal.timeout(4000) }); let b = null; try { b = await r.json(); } catch (e) { /* 非 JSON */ } return { code: r.status, body: b }; } catch (e) { return null; } };
  const up = async (port) => { for (let i = 0; i < 60; i++) { const h = await get(port, '/healthz'); if (h && h.code === 200) return h.body; await sleep(150); } return null; };
  const hA = await up(portA); const hB = await up(portB);
  check('D8 两个 worker 起来了：版本 trial-wl-2026-11-16、不同的 boot 标识、带 mem / state / uptimeSec', !!hA && !!hB && hA.version === 'trial-wl-2026-11-16' && hA.boot !== hB.boot && hA.mem && hA.state && typeof hA.uptimeSec === 'number', hA && JSON.stringify({ boot: hA.boot, state: hA.state }));
  if (hA && hB) {
    const post = await fetch(`http://127.0.0.1:${portA}/skill`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idleWebp: 'https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/idle/zz-1.webp', kind: '小狗', skills: ['shake'] }) }).then((r) => r.json());
    const id = post.jobId;
    check('D8 A 派出一单、单号格式合规', SAFE_JOB_ID.test(id || ''), id);
    let sa = null; for (let i = 0; i < 100; i++) { sa = await get(portA, '/skill?jobId=' + id); if (sa && sa.body && (sa.body.status === 'succeeded' || sa.body.status === 'failed')) break; await sleep(200); }
    check('D8 A 这一单有了结局（做不成也是结局，不会一直 running）', !!sa && ['succeeded', 'failed'].includes(sa.body.status), JSON.stringify(sa && sa.body).slice(0, 120));
    const sb = await get(portB, '/skill?jobId=' + id);
    check('D8 🔴 B（另一台，内存里没有这一单）从桶里答出一样的结局——不再 404', !!sb && sb.code === 200 && sb.body.status === sa.body.status, JSON.stringify(sb));
    const hB2 = (await get(portB, '/healthz')).body;
    check('D8 B 的 /healthz：state.servedFromStore ≥ 1（这次是从桶里答的）', hB2.state.servedFromStore >= 1, JSON.stringify(hB2.state));
    const hA2 = (await get(portA, '/healthz')).body;
    check('D8 A 的 /healthz：state.writes ≥ 2（写了桶）、busy 回 0', hA2.state.writes >= 2 && hA2.busy === 0, JSON.stringify(hA2.state));
    // 手写：心跳新 / 心跳停 10 分钟（A 这台没了）
    const FRESH = 'skill-handfr1-1'; const DEAD = 'skill-handdd1-2';
    const put = (jid, rec) => { const f = path.join(dir, stateKey(jid)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(rec)); };
    put(FRESH, { v: 1, jobId: FRESH, status: 'running', step: 'gen', createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: null, boot: 'zz' });
    put(DEAD, { v: 1, jobId: DEAD, status: 'running', step: 'gen', createdAt: new Date(Date.now() - 900000).toISOString(), startedAt: new Date(Date.now() - 900000).toISOString(), updatedAt: new Date(Date.now() - 600000).toISOString(), finishedAt: null, boot: 'zz' });
    const f1 = await get(portB, '/skill?jobId=' + FRESH);
    check('D8 心跳新的（另一台还在做）→ B 回 running', f1.code === 200 && f1.body.status === 'running' && f1.body.step === 'gen', JSON.stringify(f1));
    const d1 = await get(portB, '/skill?jobId=' + DEAD);
    check('D8 心跳停了 10 分钟（做这一单的那台没了）→ B 回 failed / worker_died', d1.code === 200 && d1.body.status === 'failed' && d1.body.error === 'worker_died', JSON.stringify(d1));
    const n1 = await get(portB, '/skill?jobId=skill-nothere1-3');
    check('D8 桶里也没有 → 404（真的无此任务）', n1.code === 404 && n1.body.status === 'failed');
    const n2 = await get(portB, '/skill?jobId=' + encodeURIComponent('../../etc/passwd'));
    check('D8 不合格式的单号 → 404，不读任何文件', n2.code === 404);
    // /idle-diag 默认关
    const t0 = Date.now(); const dg = await get(portB, '/idle-diag');
    check('D8 /idle-diag 默认 404 且立刻回（不再被外人一打就同步卡 20 秒）', dg && dg.code === 404 && Date.now() - t0 < 2000, JSON.stringify(dg));
  }
  for (const p of [A, B]) { try { p.kill('SIGKILL'); } catch (e) { /* 已退 */ } }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 不影响 */ }
}

// ── D9 静态接线 ──────────────────────────────────────────────
section('D9 接线（静态）');
{
  const sj = fs.readFileSync(ROOT + '/tools/pet-video-pipeline/skill-job.mjs', 'utf8');
  check('D9 frameDataUrl 的 spawnSync 有 30 秒上限 + SIGKILL', /spawnSync\('python3', \['-c', py, file\], \{[^}]*timeout: 30000, killSignal: 'SIGKILL'/.test(sj));
  const lines = sj.split('\n'); const calls = lines.map((l, i) => (/frameDataUrl\(/.test(l) && !/^function /.test(l.trim()) && !/^\s*\/\//.test(l) ? i : -1)).filter((i) => i >= 0);
  check('D9 judgeAll：每一处同步调用 frameDataUrl，紧邻的前一行和后一行都是 await beat()（共 2 处调用）', calls.length === 2 && calls.every((i) => /await beat\(\)/.test(lines[i - 1]) && /await beat\(\)/.test(lines[i + 1])), 'calls at lines ' + calls.map((i) => i + 1).join());
  check('D9 步骤：gen / judge / regen / upload 都 set 了 step', ['gen', 'judge', 'regen', 'upload'].every((s) => new RegExp(`step: '${s}'`).test(sj)));
  const iw = fs.readFileSync(ROOT + '/tools/pet-video-pipeline/idle-worker.mjs', 'utf8');
  check('D9 worker 派活：先 store.begin（落 queued + 开心跳）、runSkillJob 用 skillJobs（落桶）+ beat、finally 里 store.end', /await store\.begin\(jobId\)/.test(iw) && /runSkillJob\(jobId, \{ idleWebp, poster, kind, skills(, \.\.\.\(trialModel \? \{ model: trialModel \} : \{\}\))? \}, skillJobs, \{ storage, beat: \(\) => store\.beat\(jobId\) \}\)/.test(iw) && /store\.end\(jobId\)/.test(iw));
  check('D9 worker 问进度：内存没有 → store.lookup（200 / 503 / 404 三种）', /const r = await store\.lookup\(id\)/.test(iw) && /r\.code === 503/.test(iw));
  check('D9 /idle-diag 要 WORKER_DIAG=1 才开', /u\.pathname === '\/idle-diag' && process\.env\.WORKER_DIAG === '1'/.test(iw));
  const js = fs.readFileSync(ROOT + '/tools/pet-video-pipeline/job-state.mjs', 'utf8');
  check('D9 注释里写明：判死后晚到的结果不再结账是故意的（不是 bug）', /这是故意的，不是 bug/.test(js));
  check('D9 注释里逐处列了同步阻塞点和最长卡多久', /最长一次同步阻塞 ≈ 30 秒/.test(js) && /idle-diag/.test(js));
}

// ── D10 临时文件不再越攒越多 ──────────────────────────────────
section('D10 子进程的临时目录跟着这一单走（不再在长命实例的 /tmp 里一路涨）');
{
  process.env.ARK_API_KEY = 'dry-no-call'; process.env.STORAGE_COS_BUCKET = 'mm-1234'; process.env.STORAGE_COS_PUBLIC_BASE = 'https://mm-1234.cos.ap-shanghai.myqcloud.com';
  const { runSkillJob } = await import(pathToFileURL(ROOT + '/tools/pet-video-pipeline/skill-job.mjs').href);
  let seen = null; let leaked = null;
  const fakeSet = async (args, deadlineAt, tmp) => {
    seen = tmp;
    // 模拟 python 的 mkdtemp（去边 / 规格化各自拆一堆帧、不删）：落在传进来的临时目录里
    leaked = path.join(tmp, 'defr_leak'); fs.mkdirSync(leaked, { recursive: true }); fs.writeFileSync(path.join(leaked, 'f_0001.png'), Buffer.alloc(200000));
    return { code: 0, err: '' };
  };
  await runSkillJob('d10', { idleWebp: 'https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/idle/abc-1.webp', kind: '小狗', skills: ['shake'], deadlineMs: 5000 }, new Map(), { runSet: fakeSet, check: async () => ({ ok: true, same: true, deformed: false }), storage: { put: async (k) => ({ key: k, url: 'https://x/' + k }) } });
  check('D10 出片那一步拿到了这一单自己的临时目录（在 work 底下）', !!seen && /skill-[^/]+\/tmp$/.test(seen), String(seen));
  check('D10 单子做完（不管成败）：临时目录连同里面“漏掉”的帧一起删光', !!leaked && !fs.existsSync(leaked) && !fs.existsSync(seen));
  const sj2 = fs.readFileSync(ROOT + '/tools/pet-video-pipeline/skill-job.mjs', 'utf8');
  // 10-19：两次出片都改走 runGen（顺手记退出码 + stderr），runGen 里统一传 tmpDir（＝work/tmp）——重出单段那条路照样拿到它
  check('D10 子进程环境里 TMPDIR / TMP / TEMP 都指向它；重出单段那条路也传了', /TMPDIR: tmp, TMP: tmp, TEMP: tmp/.test(sj2)
    && /const tmpDir = path\.join\(work, 'tmp'\)/.test(sj2)
    && /const runGen = async \(args\) => \{\n\s*const r = await runSetFn\(args, deadlineAt, tmpDir\);/.test(sj2)
    && /await runGen\(\[\.\.\.base, '--skills', skills\.join\(','\), '--only', k, '--seed', seed\]\);/.test(sj2));
  const iw2 = fs.readFileSync(ROOT + '/tools/pet-video-pipeline/idle-worker.mjs', 'utf8');
  check('D10 /idle 那条路（呼吸）同样把 TMPDIR 指进它的 work', /TMPDIR: work, TMP: work, TEMP: work/.test(iw2));
  check('D10 日志里能看到 /tmp 还剩多少（tmpFree=剩余/总量，涨满前就能看出来）', /tmpFree=(\d+\/\d+MB|-)/.test(logLine('x', 'y', 'z')));
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
