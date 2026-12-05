//
// 不重新生成、不花出片钱：每只宠物云上都有自己那段清楚版 webp（苹果用的），出片 worker 的 /regif 拿它重压成
//   400 宽的高清 gif（规格同 PET_ANIM_ASSET_PLAYBOOK 第 10 条），存成同目录 -hq.gif，这里把 pets.idle_gif 换成新地址。
//   苹果那份（idle_webp）一个字节都不动。
//
// 规矩：
//   · 先点数（survey）再动手：有会动版的几只、其中几只真有清楚版（更早那批可能只有 gif——那几只这里做不了，单独报）。
//   · 一只一只来（worker 那边也排队），失败的记下原因、不重试也不影响下一只；整批可以再跑一次（已经是高清的会跳过）。
//   · 已经是高清的跳过：库里地址以 -hq.gif 结尾，或者 gif 本身已经 ≥ 400 宽（09-30 以后新生成的就是 400 宽）。
//   · 不改 updated_at：这只宠物的内容没变，别让它在按更新时间排序的地方突然跳到最前面。
//   · 进度只在内存里（主容器重启就没了，重跑一次即可——已经换好的会跳过）。
import { sql } from './db.js';
import { workerBase } from './petvideo-jobs.js';
import { resolveStoredMediaUrl } from './pet-media.js';

const HQ_MIN_WIDTH = 400;
const POLL_MS = Number(process.env.REGIF_POLL_MS || 4000);
const RETRY_MS = Number(process.env.REGIF_RETRY_MS || 10000);   // worker 冷启动回 503 后隔多久再敲（测试里调小）
const JOB_WAIT_MS = 5 * 60 * 1000;

let state = fresh();
function fresh() {
  return { running: false, startedAt: null, finishedAt: null, total: 0, done: 0, alreadyHq: 0, changed: 0, failed: 0, lastError: '', lastPetId: '' };
}
export function regifState() { return Object.assign({}, state); }
export function _resetRegif() { state = fresh(); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function survey() {
  const { rows } = await sql`
    SELECT
      count(*)::int AS pets,
      count(*) FILTER (WHERE COALESCE(idle_gif, '') <> '' OR COALESCE(idle_webp, '') <> '')::int AS animated,
      count(*) FILTER (WHERE COALESCE(idle_gif, '') <> '' AND COALESCE(idle_webp, '') <> '')::int AS both,
      count(*) FILTER (WHERE COALESCE(idle_gif, '') <> '' AND COALESCE(idle_webp, '') = '')::int AS gif_only,
      count(*) FILTER (WHERE COALESCE(idle_webp, '') <> '' AND COALESCE(idle_gif, '') = '')::int AS webp_only,
      count(*) FILTER (WHERE idle_gif LIKE '%-hq.gif')::int AS already_hq
    FROM pets`;
  const { rows: gifOnly } = await sql`
    SELECT id, name, created_at FROM pets
    WHERE COALESCE(idle_gif, '') <> '' AND COALESCE(idle_webp, '') = ''
    ORDER BY created_at DESC LIMIT 100`;
  return Object.assign({}, rows[0], { gif_only_list: gifOnly.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at })) });
}

// gif 文件头第 6、7 字节是宽度（小端）。取不到就当 0（照样去重压）。
export async function gifWidth(url) {
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-9' }, signal: AbortSignal.timeout(10000) });
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length < 8 || b.slice(0, 3).toString() !== 'GIF') return 0;
    return b[6] | (b[7] << 8);
  } catch (e) { return 0; }
}

async function dispatch(src) {
  const base = workerBase();
  if (!base) throw new Error('没配 PETVIDEO_WORKER_URL');
  // worker 缩容到 0 时第一发先回 503（冷启动），隔一会儿再敲
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${base}/regif`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ src }), signal: AbortSignal.timeout(40000) }).catch((e) => ({ ok: false, status: 0, _e: e }));
    if (r.ok) { const j = await r.json(); if (j.jobId) return j.jobId; throw new Error('worker 没给任务号'); }
    if (r.status === 400) throw new Error('worker 不收这个原料（不在我们的桶里 / 不是 .webp）');
    await sleep(RETRY_MS * (i + 1));
  }
  throw new Error('worker 叫不醒');
}

async function waitJob(jobId) {
  const base = workerBase();
  const until = Date.now() + JOB_WAIT_MS;
  while (Date.now() < until) {
    await sleep(POLL_MS);
    const r = await fetch(`${base}/regif?jobId=${encodeURIComponent(jobId)}`, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r || !r.ok) continue;
    const j = await r.json().catch(() => ({}));
    if (j.status === 'succeeded' && j.gif) return j.gif;
    if (j.status === 'failed') throw new Error(j.error || 'worker 报失败');
  }
  throw new Error('等太久了');
}

async function one(row) {
  const oldGif = row.idle_gif;
  if (/-hq\.gif(\?|$)/.test(oldGif)) { state.alreadyHq += 1; return; }
  if ((await gifWidth(resolveStoredMediaUrl(oldGif))) >= HQ_MIN_WIDTH) { state.alreadyHq += 1; return; }
  const jobId = await dispatch(resolveStoredMediaUrl(row.idle_webp));
  const gif = await waitJob(jobId);
  const { rows } = await sql`UPDATE pets SET idle_gif = ${gif} WHERE id = ${row.id} AND idle_gif = ${oldGif} RETURNING id`;
  if (rows[0]) state.done += 1; else state.changed += 1;
}

// 开始跑（立刻返回；在后台一只一只做）。正在跑就不重复开。
//   其余等「点数」核过再整批跑）。
export async function startRegif({ limit = 500, petIds = null } = {}) {
  if (state.running) return { started: false, reason: 'running', state: regifState() };
  const n = Math.max(1, Math.min(2000, Number(limit) || 500));
  const only = Array.isArray(petIds) ? petIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20) : null;
  const { rows } = only
    ? await sql`
      SELECT id, idle_webp, idle_gif FROM pets
      WHERE id = ANY(${only}::text[]) AND COALESCE(idle_webp, '') <> '' AND COALESCE(idle_gif, '') <> '' AND idle_gif NOT LIKE '%-hq.gif'`
    : await sql`
      SELECT id, idle_webp, idle_gif FROM pets
      WHERE COALESCE(idle_webp, '') <> '' AND COALESCE(idle_gif, '') <> '' AND idle_gif NOT LIKE '%-hq.gif'
      ORDER BY created_at DESC
      LIMIT ${n}`;
  state = fresh();
  state.running = true;
  state.startedAt = Date.now();
  state.total = rows.length;
  const run = (async () => {
    for (const row of rows) {
      state.lastPetId = row.id;
      try { await one(row); } catch (e) { state.failed += 1; state.lastError = `${row.id}: ${String((e && e.message) || e).slice(0, 200)}`; }
    }
  })();
  run.finally(() => { state.running = false; state.finishedAt = Date.now(); });
  return { started: true, total: rows.length, state: regifState(), _run: run };
}
