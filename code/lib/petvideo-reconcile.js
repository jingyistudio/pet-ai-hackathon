// lib/petvideo-reconcile.js · 会动版「兜底结账」(服务端权威，不依赖前端盯着)
//
// 背景：点「让 TA 动起来」后，真正的生成跑在云端 worker(切走/关 App 也继续)；但前端只在宠物房里盯进度，
//   用户【关掉小程序】后没人接，结果就丢了、失败了也没人退次数。
// 这里做服务端兜底：发起生成时 worker 的 jobId 记在 pets.pending_video_job（记账规矩见 lib/petvideo-jobs.js）；
//   用户重开 App（任何页都会拉 /api/me）时反查 worker：
//     做好了 → 第一次做的替主人存上；重做的交给前端挑，放太久就当看过了
//     失败了 / 单丢了 → 退回那一次名额（2026-09-14 前这里只清标记【不退】，关了 App 的人失败一次就白丢一次）
//     还在做 / 加工厂在睡 → 不动，下次再来（查不到 ≠ 失败，绝不退）
//   预扣占位半路死掉的（请求没活到把占位换成 jobId）→ 过 2 分钟当没派出去，退回。
import { sql } from './db.js';
import {
  workerBase, workerJobStatus, readPending, isReservation, sameFile,
  releaseSlot, refundFailedJob, settleSucceededJob, RESERVE_STALE_MS, RESULT_FRESH_MS,
} from './petvideo-jobs.js';
import { noteVideo } from './video-stats.js';

const STALE_MS = 15 * 60 * 1000; // 没配 worker 时：挂起超过 15 分钟的标记直接清掉，免一直空查

// 对单只宠物做一次兜底结账。幂等、失败静默（查不到就保留标记下次再来，绝不抛错阻断 /api/me）。
export async function reconcilePendingVideo(petId) {
  let p;
  try { p = await readPending(petId); } catch (e) { return; }
  if (!p || !p.job) return;
  const age = Date.now() - (p.at || 0);
  try {
    if (isReservation(p.job)) {
      if (age > RESERVE_STALE_MS && (await releaseSlot(petId, p.job, true)) !== null) noteVideo('refunded');
      return;
    }
    if (!workerBase()) {
      if (age > STALE_MS) await sql`UPDATE pets SET pending_video_job = NULL, pending_video_at = NULL WHERE id = ${petId} AND pending_video_job = ${p.job}`;
      return;
    }
    const st = await workerJobStatus(p.job, 6000);
    if (st.state === 'failed' || st.state === 'lost') { await refundFailedJob(p.job, st, petId); return; }
    if (st.state === 'succeeded') {
      // ★ 第一次做：把云端跑完的透明会动名片(COS 稳定 URL)落回宠物，下次进房直接显示会动的。
      //   重做：已经换上了 / 放太久没人来挑 → 了结；否则留着，等主人回宠物房时前端接着弹「原版 vs 新版」。
      if (!p.idleWebp || sameFile(st.idleWebp, p.idleWebp) || age > RESULT_FRESH_MS) await settleSucceededJob(p.job, st);
    }
    // running / unreachable → 不动，下次 /api/me 再来。
  } catch (e) { /* 结账失败 → 保留标记，下次再试 */ }
}

// 批量：用户的所有挂起任务都兜一遍（并发，单只失败不影响其它）。/api/me 调用。
export async function reconcileOwnerPendingVideos(ownerId) {
  try {
    const { rows } = await sql`SELECT id FROM pets WHERE owner_id = ${ownerId}::uuid AND pending_video_job IS NOT NULL`;
    if (!rows.length) return;
    await Promise.all(rows.map((r) => reconcilePendingVideo(r.id).catch(() => {})));
  } catch (e) { /* 兜底失败绝不阻断 /api/me */ }
}
