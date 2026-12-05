//
// 为什么要有这个：加工厂的任务表（idle-worker.mjs 的 jobs）是进程内存里的 Map。2026-10-18 15:27 派出的一单，约 9 分钟后接手它的实例没了、
//   换成新的一台（日志里 15:36:05 新开机；后台问进度回 404「无此任务」，当成丢单退了次数），出片的钱已经烧了。
//   原因有两种还没分开：① 平台因这一单吃 CPU 扩出第二台、问进度的请求被分到新那台（新那台内存里没有这一单）；② 实例被杀 / OOM。
//   这个模块对两种都管用：状态不只放在某一台的内存里，每一单把状态写一份小 JSON 到我们自己的桶，
//     · 问进度落到另一台 → 读桶里这份：心跳新＝「还在做」、已有结局＝直接回结局（不管是哪台做的）；
//     · 实例没了 → 心跳停了，超过 STALE_MS（默认 5 分钟）还没刷新＝「worker_died」，后台一问就按失败结账、退次数（不用等 3 小时）；
//     · 桶里也没有 → 才是真的「无此任务」（404）；读桶失败（网络 / 5xx）→ 回 503，后台当「联系不上」不动、不退（绝不把还在跑的当丢了）。
//
// 🔴 桶是公开可读的：这份 JSON 里【只放】单号、状态、做到哪一步、各时间戳、已经出来的成品地址（和做片检查的数、失败的是哪几段）。
//   petId / owner / openid / 用户原图或待机图的地址一律不放——就算都是已公开的东西，也不把「哪只宠物、哪个人」和单号连在一起。
//   makeRecord 是白名单：不认识的字段一个也不抄。
//
// 🔴 心跳不能被同步调用饿死：心跳是 setInterval，主线程一被同步调用卡住它就停了；跑过 STALE_MS 没刷新会被误判成 worker_died、白退款。
//   worker 进程里同步阻塞的地方（逐处核过，2026-10-18）：
//     ① skill-job.mjs frameDataUrl：spawnSync python3（取一帧发给视觉模型，正常 <2 秒）——原来没有上限，现在 timeout 30 秒；调用前后各补写一次心跳（beat）；
//     ② idle-worker.mjs /idle-diag：公开诊断接口，同步跑 9 个 ffmpeg（每个 60 秒上限）——早年调 qtrle 崩溃留下的，现在默认关闭（WORKER_DIAG=1 才开）；
//     ③ fs.readFileSync / writeFileSync 读写几 MB 的成品、JSON.parse 小文件：毫秒级。
//   所以最长一次同步阻塞 ≈ 30 秒，比 5 分钟的阈值短一个数量级；再加调用前后各补写一次心跳。
//
// 判死以后原来那台要是其实还活着、把结果写回来：后台那边 pending 已经因 worker_died 清掉并退了次数，不会再结账（同一单只结一次的守卫），
//   这批成品会留在桶里但不会并进宠物——**这是故意的，不是 bug**：用户再点一次「做成动作」重新出一单就行。宁可偶尔多烧一单钱，
//   也不让「到底做没做成」一直悬着。
import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import fs from 'node:fs';

export const STATE_PREFIX = 'pets/skill/_jobs/';
export const stateKey = (jobId) => `${STATE_PREFIX}${jobId}.json`;
// 只认我们自己生成的单号（idle-worker.mjs：skill-<Date.now() 36 进制>-<序号>）：读的时候防拼出别的路径
export const SAFE_JOB_ID = /^skill-[a-z0-9]{4,16}-\d{1,6}$/;

export const heartbeatMs = () => Math.max(50, Number(process.env.SKILL_HEARTBEAT_MS) || 20000);
export const staleMs = () => Math.max(500, Number(process.env.SKILL_STALE_MS) || 5 * 60 * 1000);

const TERMINAL = new Set(['succeeded', 'failed']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// ── 内存 / 容器内存快照（日志 + /healthz 用）。cgroup v2 / v1 都试；读不到就是 null（本机 Mac 没有）。
const MB = 1024 * 1024;
function readNum(p) {
  try { const s = fs.readFileSync(p, 'utf8').trim(); if (!s || s === 'max') return null; const n = Number(s); return Number.isFinite(n) ? n : null; } catch (e) { return null; }
}
export function memSnapshot() {
  const m = process.memoryUsage();
  let peakRss = null; try { peakRss = process.resourceUsage().maxRSS / 1024; } catch (e) { /* 老版本没有 */ }
  const cur = readNum('/sys/fs/cgroup/memory.current') ?? readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  const lim = readNum('/sys/fs/cgroup/memory.max') ?? readNum('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const peak = readNum('/sys/fs/cgroup/memory.peak') ?? readNum('/sys/fs/cgroup/memory/memory.max_usage_in_bytes');
  const r = (n) => (n == null ? null : Math.round(n / MB));
  return {
    rssMB: r(m.rss), peakRssMB: peakRss == null ? null : Math.round(peakRss),
    cgMB: r(cur), cgLimitMB: lim != null && lim < 2 ** 50 ? r(lim) : null, cgPeakMB: r(peak),
  };
}
// 一行日志：哪一单、做到哪一步、进程 / 容器内存（含容器上限和峰值——判 OOM 就看它）、哪次开机、哪台、活了多久
// 事件循环卡顿：从上一行日志到这一行之间，主线程最长一次没空理事件循环多少毫秒（每 20 毫秒记一次，被同步调用卡住时这个数会变大）。
//   线上日志里一直是几十毫秒＝主线程没被卡过；某一行突然几万＝当时被同步调用 / 死循环卡住（平台探活答不上就可能被杀）。
const lagHist = (() => { try { const h = monitorEventLoopDelay({ resolution: 20 }); h.enable(); return h; } catch (e) { return null; } })();
function lagMs() {
  if (!lagHist) return null;
  const n = Number(lagHist.max) / 1e6; lagHist.reset();
  return Number.isFinite(n) ? Math.round(n) : null;
}
// 容器累计用掉的 CPU（毫秒）。两行日志相减＝这段时间吃了多少 CPU，对着控制台的 CPU 曲线看（v2 / v1 都试；读不到＝null）。
function cgCpuMs() {
  try {
    const t = fs.readFileSync('/sys/fs/cgroup/cpu.stat', 'utf8');
    const m = /usage_usec\s+(\d+)/.exec(t); if (m) return Math.round(Number(m[1]) / 1000);
  } catch (e) { /* v1 或没有 */ }
  const ns = readNum('/sys/fs/cgroup/cpuacct/cpuacct.usage') ?? readNum('/sys/fs/cgroup/cpu/cpuacct.usage');
  return ns == null ? null : Math.round(ns / 1e6);
}
// /tmp 所在磁盘还剩多少 / 一共多少（MB）。长命实例里临时文件涨了，这个数会一路掉；读不到（老 Node / 没权限）就是 '-'。
export function tmpDisk() {
  try { const st = fs.statfsSync(os.tmpdir()); return `${Math.round(st.bavail * st.bsize / MB)}/${Math.round(st.blocks * st.bsize / MB)}MB`; } catch (e) { return '-'; }
}
export function logLine(jobId, step, bootId, extra = '') {
  const m = memSnapshot();
  const lag = lagMs(); const cpu = cgCpuMs();
  const cg = m.cgMB == null ? '-' : `${m.cgMB}/${m.cgLimitMB == null ? '?' : m.cgLimitMB}MB`;
  return `[skill] job=${jobId} step=${step} rss=${m.rssMB}MB peakRss=${m.peakRssMB == null ? '-' : m.peakRssMB + 'MB'} cg=${cg} cgPeak=${m.cgPeakMB == null ? '-' : m.cgPeakMB + 'MB'} cpuMs=${cpu == null ? '-' : cpu} tmpFree=${tmpDisk()} lagMs=${lag == null ? '-' : lag} boot=${bootId} host=${os.hostname()} up=${Math.round(process.uptime())}s${extra ? ' ' + extra : ''}`;
}

function pickClips(clips) {
  const out = {};
  for (const [k, c] of Object.entries(clips || {})) {
    if (c && /^https?:\/\//.test(String(c.webp || '')) && /^https?:\/\//.test(String(c.gif || ''))) out[String(k).slice(0, 16)] = { webp: String(c.webp), gif: String(c.gif), ...(Number.isFinite(Number(c.ms)) && Number(c.ms) >= 1000 && Number(c.ms) <= 30000 ? { ms: Math.round(Number(c.ms)) } : {}) };
  }
  return out;
}

// 桶里那份记录（白名单：不认识的字段一个也不抄）
export function makeRecord(jobId, v, meta) {
  const x = v || {};
  const iso = (t) => new Date(t).toISOString();
  const rec = {
    v: 1, jobId,
    status: String(x.status || 'running'),
    step: String(x.step || meta.step || '').slice(0, 24),
    createdAt: meta.createdAt, startedAt: meta.startedAt || null,
    updatedAt: iso(meta.now), // 心跳：每次写都刷新它；超过 STALE_MS 没刷新＝这一单的那台没了
    finishedAt: TERMINAL.has(x.status) ? iso(meta.now) : null,
    boot: meta.bootId || '',
  };
  if (x.status === 'succeeded') {
    rec.clips = pickClips(x.clips);
    rec.failed = (Array.isArray(x.failed) ? x.failed : []).slice(0, 8).map((k) => String(k).slice(0, 16));
    rec.tokens = Number(x.tokens) || 0;
    const ck = x.checks && typeof x.checks === 'object' ? x.checks : {};
    rec.checks = JSON.stringify(ck).length <= 12000 ? ck : {}; // 只是几个数（接缝差 / 眨眼帧数 / 视觉判断 / 贴边哪一边 / 每次出片），太大就不放（10-19 加了几项，6000 → 12000）
  }
  if (x.status === 'failed') rec.error = String(x.error || '').slice(0, 200);
  // alert（2026-10-19）：这一单碰上的「不是片子的问题」——目前只有 account_overdue（火山欠费）。后台据此在 /healthz 亮出来。
  if (TERMINAL.has(x.status) && /^[a-z_]{1,40}$/.test(String(x.alert || ''))) rec.alert = String(x.alert);
  // 出片子进程没跑通的那几次（退出码 + stderr 尾巴，skill-job.mjs diagOf 已经抹掉网址；这里再抹一道、限长）。2026-10-19：
  //   线上「对齐那一步 import cv2 崩了」整整四单没人知道，就是因为这句报错没地方放。
  if (TERMINAL.has(x.status) && x.diag && Array.isArray(x.diag.bad) && x.diag.bad.length) rec.diag = pickDiag(x.diag);
  return rec;
}

function pickDiag(d) {
  return {
    runs: Number(d.runs) || 0,
    // 关键行在前、尾巴在后（skill-job.mjs scrubErr 排好的）：从头截，别从尾巴截——截尾巴会把关键那句丢掉
    bad: d.bad.slice(-2).map((b) => ({ code: b && b.code != null ? Number(b.code) : null, err: String((b && b.err) || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 1900) })),
  };
}
// 日志里那一小截：最后一次没跑通的退出码 + stderr 最后一行（一行装得下）
export function diagLine(d) {
  if (!d || !Array.isArray(d.bad) || !d.bad.length) return '';
  const b = d.bad[d.bad.length - 1] || {};
  const lines = String(b.err || '').replace(/https?:\/\/\S+/g, '<url>').trim().split('\n').filter(Boolean);
  return `diag=code:${b.code} ${(lines[lines.length - 1] || '').slice(0, 160)}`;
}

// 问进度的人该看到什么（纯函数，好测）。now 毫秒。
export function view(rec, now, stale = staleMs()) {
  if (rec.status === 'succeeded') return { status: 'succeeded', kind: 'skill', clips: rec.clips || {}, failed: rec.failed || [], checks: rec.checks || {}, tokens: rec.tokens || 0, ...(rec.alert ? { alert: rec.alert } : {}) };
  if (rec.status === 'failed') return { status: 'failed', kind: 'skill', error: rec.error || '' };
  const t = Date.parse(rec.updatedAt || '');
  if (!Number.isFinite(t) || now - t >= stale) return { status: 'failed', kind: 'skill', error: 'worker_died' }; // 心跳停了：做这一单的那台没了
  return { status: rec.status === 'queued' ? 'queued' : 'running', kind: 'skill', step: rec.step || '' };
}

// 默认读法：本地存储（测试 / 本机）走 storage.get；云存储走公开地址的 fetch——能分清「没有这个文件」(403/404) 和「读失败」(网络 / 5xx)。
//   storage.get 会把所有错误都吞成 null，分不清；读失败时不能说「丢单」（会把还在跑的退款）。
export function makeReader(storage) {
  return async function read(jobId) {
    try {
      if (typeof storage.activeProvider === 'function' && storage.activeProvider() === 'local') {
        const b = await withTimeout(Promise.resolve(storage.get(stateKey(jobId))), 4000);
        if (!b) return { state: 'missing' };
        return { state: 'ok', rec: JSON.parse(Buffer.from(b).toString('utf8')) };
      }
      const r = await fetch(`${storage.publicUrl(stateKey(jobId))}?t=${Date.now()}`, { signal: AbortSignal.timeout(4000) });
      if (r.status === 403 || r.status === 404) return { state: 'missing' };
      if (r.status !== 200) return { state: 'error', status: r.status };
      return { state: 'ok', rec: await r.json() };
    } catch (e) { return { state: 'error' }; }
  };
}

export function createJobStore({ storage, bootId = '', now = Date.now, log = () => {}, read = null } = {}) {
  const active = new Map(); // jobId → { createdAt, startedAt, snap, chain }
  const stats = { writes: 0, fails: 0, lastErr: '', lastWriteAt: null, reads: 0, readMissing: 0, readErrors: 0, servedFromStore: 0 };
  const reader = read || makeReader(storage);
  let timer = null; let ticks = 0;

  async function writeOnce(jobId, tries) {
    const a = active.get(jobId); if (!a) return false;
    for (let i = 1; i <= tries; i++) {
      // 每次写都取最新快照 + 现在的时间（心跳）
      const rec = makeRecord(jobId, a.snap, { createdAt: a.createdAt, startedAt: a.startedAt, now: now(), bootId });
      try {
        await withTimeout(Promise.resolve(storage.put(stateKey(jobId), Buffer.from(JSON.stringify(rec)), { contentType: 'application/json' })), 8000);
        stats.writes += 1; stats.lastWriteAt = new Date(now()).toISOString();
        return true;
      } catch (e) {
        stats.fails += 1; stats.lastErr = String((e && e.message) || e).slice(0, 120);
        if (i < tries) await sleep(400 * i);
      }
    }
    log(`[skill] state-write-failed job=${jobId} boot=${bootId} err=${stats.lastErr}`);
    return false;
  }
  // 同一单的写串起来：后一次写拿最新快照，连续几次 set 自然合并成一次
  function write(jobId, tries = 1) {
    const a = active.get(jobId); if (!a) return Promise.resolve(false);
    a.chain = a.chain.then(() => writeOnce(jobId, tries)).catch(() => false);
    return a.chain;
  }
  function tick() {
    ticks += 1;
    for (const id of active.keys()) {
      write(id);
      if (ticks % 3 === 0) log(logLine(id, (active.get(id).snap || {}).step || (active.get(id).snap || {}).status || 'running', bootId, 'hb'));
    }
  }
  function ensureTimer() { if (!timer && active.size) { timer = setInterval(tick, heartbeatMs()); } }
  function stopTimerIfIdle() { if (timer && !active.size) { clearInterval(timer); timer = null; } }

  return {
    stats: () => Object.assign({ active: active.size }, stats),
    // 一单进队列：先写一份「queued」（最多等 2.5 秒，写不上也不拦着派活），开始心跳
    async begin(jobId) {
      active.set(jobId, { createdAt: new Date(now()).toISOString(), startedAt: null, snap: { status: 'queued', kind: 'skill', step: 'queued' }, chain: Promise.resolve() });
      ensureTimer();
      log(logLine(jobId, 'queued', bootId));
      await Promise.race([write(jobId, 2), sleep(2500)]);
    },
    // 状态变了（runSkillJob 每次 jobs.set 都会走到这里）：更新快照、立刻写一份；结局那次多试几次
    track(jobId, v) {
      const a = active.get(jobId); if (!a) return;
      a.snap = v || a.snap;
      if (v && v.status === 'running' && !a.startedAt) a.startedAt = new Date(now()).toISOString();
      const terminal = !!(v && TERMINAL.has(v.status));
      log(logLine(jobId, (v && (v.step || v.status)) || 'running', bootId, terminal ? [`status=${v.status}${v.error ? ' error=' + String(v.error).slice(0, 60) : ''}`, diagLine(v.diag)].filter(Boolean).join(' ') : ''));
      write(jobId, terminal ? 3 : 1);
    },
    // 同步调用前后补写一次心跳（别指望 setInterval：主线程被卡住它就不走）
    beat(jobId) { return write(jobId, 1); },
    // 一单做完 / 出局：等写完再收；全空了就停心跳
    async end(jobId) {
      const a = active.get(jobId);
      if (a) { try { await a.chain; } catch (e) { /* 写失败已记 */ } }
      active.delete(jobId);
      stopTimerIfIdle();
    },
    // 问进度：这一台内存里没有这一单（扩容出了第二台 / 这一台是重启后的新实例）→ 读桶里那份
    async lookup(jobId) {
      if (!SAFE_JOB_ID.test(String(jobId || ''))) return { code: 404 };
      stats.reads += 1;
      const r = await reader(jobId);
      if (r.state === 'missing') { stats.readMissing += 1; return { code: 404 }; }
      if (r.state === 'error') { stats.readErrors += 1; return { code: 503 }; }
      const rec = r.rec;
      if (!rec || rec.v !== 1 || rec.jobId !== jobId) { stats.readMissing += 1; return { code: 404 }; }
      stats.servedFromStore += 1;
      return { code: 200, body: view(rec, now()) };
    },
    close() { if (timer) { clearInterval(timer); timer = null; } active.clear(); },
  };
}

export default { createJobStore, makeRecord, view, makeReader, memSnapshot, logLine, stateKey, SAFE_JOB_ID, heartbeatMs, staleMs };
