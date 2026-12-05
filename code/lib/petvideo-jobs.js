//
// 一只宠物同一时间最多一单在飞，就记在 pets.pending_video_job 这一列上（老列，不加表、不加列）：
//   '~r:<随机>'  名额已预扣、这个请求正在把活派给加工厂（几秒内就会换成 jobId，或者退掉）
//   '<jobId>'    已派出、加工厂在做，名额已扣
//   NULL         没有在飞的单
// 三条规矩（全是单条 SQL，靠「WHERE pending_video_job = 某个值」定谁先到——本仓没有事务）：
//   ① 预扣名额和占位是同一条 UPDATE，且只在 pending 为空时成立 → 连点、两台手机同时点，只扣一次、只派一单。
//   ② 退名额和清占位也是同一条 UPDATE，且 pending 必须还是这一单 → 轮询、重开 App、前端退还请求，
//      谁先看到失败谁退，只退一次；已经退过的再来退，一个字都不改（堵「一单失败能退无数次」的白嫖口子）。
//      查不到（冷启动先回的 503 / 超时）≠ 失败，绝不退。
// 调试档（无限次）预扣时不加 1；退的时候统一用 GREATEST(…,0) 兜着，不会写成负数。
// ④ 换了形象（重画 / 用自己的图 / 换回历史版，2026-09-19 · M-LOOK-VIDEO）：换图那条 UPDATE 顺手把在飞的这一单
//      记进 stale_video_job、清掉 pending_video_job——那一单是拿旧形象派的活，从此谁都不替它落库、不接着等它；
//      前端还在轮询它的，/api/genai/task 看 stale_video_job 回「失败」（isStaleVideoJob）。名额不另退。
//      v91 时代「请求挂 51s 被前端 15s 掐断、taskId 丢了没人退款」烧掉的旧账，和「换形象把会动版清掉」留下的新账，
//      都是这个状态：它永远卡在「生成次数用完」，免费档（上限 1 次）一次都做不出来，界面也没有任何出路。
//      自愈＝再点「生成」时把名额退回 1 次、当场重开一单。三个条件全中才退：没在飞单 + 没有会动版 + 还没自愈过
//      只在用户真的再点时才触发，不做全表扫：没来要的 never 白退，/healthz video.selfHeal 看总量。
//
//   请求里等加工厂醒 20~51s，而微信 callContainer 最多等 15s——前端先报错说「不扣」，后台却扣了、还把活派了；
//   用户再点就是第二次扣。前端根本拿不到第一单的 taskId，也就没人替它退。现在：再点会接着等那一单，
//   它失败了由最先看到的人退掉。
import { randomUUID } from 'node:crypto';
import { sql } from './db.js';
import { noteVideo, failKind } from './video-stats.js';
import { noteArkError } from './ark-arrears.js';

export const RESERVE_PREFIX = '~r:';
// 预扣占位超过这么久还没换成 jobId = 那个请求半路死了（正常几秒内就换掉）→ 当作没派出去，退回名额。
export const RESERVE_STALE_MS = 2 * 60 * 1000;
// 「重做」做好了、结果还没交到前端手里的单，保留这么久等主人回来挑；过了就当看过了
//   （和「关掉原版 vs 新版对比框算用掉」一个口径）。第一次做的不受它管——那种直接替主人存上。
export const RESULT_FRESH_MS = 15 * 60 * 1000;

export const workerBase = () => String(process.env.PETVIDEO_WORKER_URL || '').trim().replace(/\/$/, '');
export const isReservation = (v) => String(v || '').startsWith(RESERVE_PREFIX);

// 同一张会动图？只比文件名（加工厂产的文件名带 jobId + 时间戳，天然唯一），不管域名和 ?v= 之类的尾巴。
export function sameFile(a, b) {
  const tail = (u) => String(u || '').split('#')[0].split('?')[0].split('/').pop();
  const ta = tail(a);
  return !!ta && ta === tail(b);
}

// 加工厂里这一单现在怎样 → { state: 'running' | 'succeeded' | 'failed' | 'lost' | 'unreachable', … }
export async function workerJobStatus(jobId, timeoutMs) {
  const base = workerBase();
  if (!base || !jobId) return { state: 'unreachable' };
  try {
    const wr = await fetch(`${base}/idle?jobId=${encodeURIComponent(jobId)}`, {
      signal: AbortSignal.timeout(Math.max(300, timeoutMs || 6000)),
    });
    const wj = await wr.json().catch(() => null);
    // 冷启动时网关先回的 503 是一页 HTML（解析不出来）→「还没醒、说不上来」，不是失败。
    if (!wj || typeof wj !== 'object') return { state: 'unreachable' };
    if (wr.status === 404) return { state: 'lost', error: String(wj.error || '') };
    if (!wr.ok) return { state: 'unreachable' };
    if (wj.status === 'succeeded' && wj.idleWebp) {
      return { state: 'succeeded', idleWebp: String(wj.idleWebp), idleGif: wj.idleGif ? String(wj.idleGif) : '', idlePoster: wj.idlePoster ? String(wj.idlePoster) : '' };
    }
    // 说做好了却没给会动图 = 用户什么都看不到，按失败算（该退）。
    if (wj.status === 'failed' || wj.status === 'succeeded') return { state: 'failed', error: String(wj.error || '') };
    return { state: 'running' };
  } catch (e) {
    return { state: 'unreachable' };
  }
}

export async function readPending(petId) {
  const { rows } = await sql`SELECT pending_video_job, pending_video_at, idle_webp, COALESCE(video_gen_count,0) AS c
    FROM pets WHERE id = ${petId} LIMIT 1`;
  const r = rows[0];
  if (!r) return null;
  return {
    job: r.pending_video_job ? String(r.pending_video_job) : '',
    at: r.pending_video_at ? new Date(r.pending_video_at).getTime() : 0,
    idleWebp: r.idle_webp ? String(r.idle_webp) : '',
    count: Number(r.c) || 0,
  };
}

export async function currentCount(petId) {
  try {
    const { rows } = await sql`SELECT COALESCE(video_gen_count,0) AS c FROM pets WHERE id = ${petId}`;
    return rows.length ? Number(rows[0].c) : null;
  } catch (e) { return null; }
}

// ① 预扣 + 占位（一条 UPDATE）。charge=false（调试档）只占位不扣。
//   成 → { ok:true, token, count }；不成（已经有单在飞 / 到顶了）→ { ok:false }，调用方再读一次看是哪种。
export async function reserveSlot(petId, { charge, limit }) {
  const token = RESERVE_PREFIX + randomUUID().replace(/-/g, '').slice(0, 20);
  const inc = charge ? 1 : 0;
  const cap = charge && Number.isFinite(Number(limit)) ? Number(limit) : 0;   // 调试档的 Infinity 绝不进 SQL
  const { rows } = await sql`UPDATE pets
      SET video_gen_count = COALESCE(video_gen_count,0) + ${inc},
          pending_video_job = ${token}, pending_video_at = now()
    WHERE id = ${petId} AND pending_video_job IS NULL
      AND (${!charge}::boolean OR COALESCE(video_gen_count,0) < ${cap})
    RETURNING video_gen_count`;
  if (!rows.length) return { ok: false };
  return { ok: true, token, count: Number(rows[0].video_gen_count) || 0 };
}

// 派出去了：占位换成 jobId（只换还是自己那个占位的）。
export async function commitSlot(petId, token, jobId) {
  const { rows } = await sql`UPDATE pets SET pending_video_job = ${jobId}, pending_video_at = now()
    WHERE id = ${petId} AND pending_video_job = ${token} RETURNING id`;
  return rows.length > 0;
}

// 派不出去 / 占位过期：退回预扣 + 清占位（只动还等于这个占位的那一行）。返回退完后的次数；没动到 → null。
export async function releaseSlot(petId, token, charged) {
  const { rows } = await sql`UPDATE pets
      SET video_gen_count = GREATEST(COALESCE(video_gen_count,0) - ${charged ? 1 : 0}, 0),
          pending_video_job = NULL, pending_video_at = NULL
    WHERE id = ${petId} AND pending_video_job = ${token}
    RETURNING video_gen_count`;
  return rows.length ? Number(rows[0].video_gen_count) || 0 : null;
}

// 派出去了、占位却已经不是自己的了：多半是这几秒里主人换了形象（换图那条 UPDATE 把占位记进了 stale_video_job）。
//   把那个占位换成真 jobId，前端轮询这一单时才认得出「作废了」。只动 stale_video_job 还等于这个占位的那一行，
//   别的原因（宠物转走 / 占位过期被退）碰不到。返回有没有改到。
export async function markStaleIfVoided(petId, token, jobId) {
  if (!petId || !token || !jobId) return false;
  const { rows } = await sql`UPDATE pets SET stale_video_job = ${jobId}
    WHERE id = ${petId} AND stale_video_job = ${token} RETURNING id`;
  return rows.length > 0;
}

// ⑤ 困死自愈（规矩见文件头⑤）。一条 UPDATE 自带全部判据 + 并发防重：
//   没在飞单 + 没有会动版 + 名额 ≥1 + 没自愈过 → 退 1 次并在 selfheal 记号 +1。
//   条件不中（已经有会动版 / 在飞单 / 已自愈过 / 没扣过名额）一行都不改，返回 null，调用方照旧回「用完」。
export async function selfHealStranded(petId) {
  const { rows } = await sql`UPDATE pets
      SET video_gen_count = GREATEST(COALESCE(video_gen_count,0) - 1, 0),
          video_selfheal_count = COALESCE(video_selfheal_count,0) + 1
    WHERE id = ${petId} AND pending_video_job IS NULL
      AND COALESCE(idle_webp,'') = ''
      AND COALESCE(video_selfheal_count,0) < 1
      AND COALESCE(video_gen_count,0) >= 1
    RETURNING video_gen_count`;
  return rows.length ? Number(rows[0].video_gen_count) || 0 : null;
}

// 这一单是不是因为换了形象被作废了（④）。查不到 / 列还没迁移 → 当作没作废（照老样子），绝不因此卡住轮询。
export async function isStaleVideoJob(jobId) {
  if (!jobId || isReservation(jobId)) return false;
  try {
    const { rows } = await sql`SELECT 1 FROM pets WHERE stale_video_job = ${jobId} LIMIT 1`;
    return rows.length > 0;
  } catch (e) {
    console.warn('[petvideo] 查作废单失败，按没作废处理:', (e && e.message) || e);
    return false;
  }
}

// ② 这一单确实失败了（st 来自 workerJobStatus，只认 failed / lost）→ 退一次名额 + 清占位。
//   同一单只会退成一次。petId 可选：带上就多一道「确实是这只的单」。
export async function refundFailedJob(jobId, st, petId) {
  if (!jobId || isReservation(jobId)) return { refunded: false };
  const { rows } = petId
    ? await sql`UPDATE pets SET video_gen_count = GREATEST(COALESCE(video_gen_count,0) - 1, 0),
          pending_video_job = NULL, pending_video_at = NULL
        WHERE id = ${petId} AND pending_video_job = ${jobId} RETURNING id, video_gen_count`
    : await sql`UPDATE pets SET video_gen_count = GREATEST(COALESCE(video_gen_count,0) - 1, 0),
          pending_video_job = NULL, pending_video_at = NULL
        WHERE pending_video_job = ${jobId} RETURNING id, video_gen_count`;
  if (!rows.length) return { refunded: false };
  noteVideo('failed', failKind(st && st.state, st && st.error));
  noteArkError('idle', '', st && st.error); // 呼吸在加工厂失败、报错里认出欠费 → /healthz arrears 亮灯（2026-10-19；同一单只退一次，所以也只记一次）
  noteVideo('refunded');
  return { refunded: true, petId: rows[0].id, count: Number(rows[0].video_gen_count) || 0 };
}

// 这一单做好了，而且结果已经交到前端手里（轮询拿到了），或者该替主人兜底了 → 清占位。
//   第一次做（宠物还没有会动版）顺手把结果存上（和前端存的是同一份地址，重复写无害）；
//   重做（已经有会动版）只清占位，换不换由主人在「原版 vs 新版」里自己挑。同一单只生效一次。
export async function settleSucceededJob(jobId, st) {
  if (!jobId || isReservation(jobId) || !st || !st.idleWebp) return { settled: false };
  const { rows } = await sql`UPDATE pets SET
      idle_webp   = CASE WHEN COALESCE(idle_webp,'') = '' THEN ${st.idleWebp} ELSE idle_webp END,
      idle_gif    = CASE WHEN COALESCE(idle_webp,'') = '' THEN ${st.idleGif || null} ELSE idle_gif END,
      idle_poster = CASE WHEN COALESCE(idle_webp,'') = '' THEN ${st.idlePoster || null} ELSE idle_poster END,
      updated_at  = CASE WHEN COALESCE(idle_webp,'') = '' THEN now() ELSE updated_at END,
      pending_video_job = NULL, pending_video_at = NULL
    WHERE pending_video_job = ${jobId} RETURNING id`;
  if (!rows.length) return { settled: false };
  noteVideo('succeeded');
  return { settled: true, petId: rows[0].id };
}

// 点「生成」时这只宠物已经挂着一单 → 这次怎么办（三种结局都不扣钱）：
//   'resume' 接着等那一单：把它的 taskId 还给前端，前端照常轮询（老版本小程序也认——它只看有没有 taskId）
//   'wait'   那一单一时说不清（加工厂在睡 / 另一个请求正在派活）→ 回「还在叫醒」，前端 15s 后自己再来
//   'clear'  那一单已经了结（失败已退 / 做好已交 / 过期）→ 可以正常扣名额开新单
export async function resolvePending(petId, p, timeoutMs) {
  if (!p || !p.job) return { action: 'clear' };
  const age = Date.now() - (p.at || 0);
  if (isReservation(p.job)) {
    if (age <= RESERVE_STALE_MS) return { action: 'wait' };
    if ((await releaseSlot(petId, p.job, true)) !== null) noteVideo('refunded');
    return { action: 'clear' };
  }
  const st = await workerJobStatus(p.job, timeoutMs);
  if (st.state === 'running') return { action: 'resume', taskId: 'idle:' + p.job };
  if (st.state === 'unreachable') return { action: 'wait' };
  if (st.state === 'failed' || st.state === 'lost') {
    await refundFailedJob(p.job, st, petId);
    return { action: 'clear' };
  }
  // 做好了、但前端一直没接到（回包丢了）：第一次做 → 替主人存上，再把 taskId 还给前端让它照常显示。
  if (!p.idleWebp) {
    await settleSucceededJob(p.job, st);
    return { action: 'resume', taskId: 'idle:' + p.job };
  }
  // 重做：已经换上了 / 放太久了 → 了结；否则把这版交给前端去弹「原版 vs 新版」。
  if (sameFile(st.idleWebp, p.idleWebp) || age > RESULT_FRESH_MS) {
    await settleSucceededJob(p.job, st);
    return { action: 'clear' };
  }
  return { action: 'resume', taskId: 'idle:' + p.job };
}
