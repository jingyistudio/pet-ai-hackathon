// lib/genai/image-log.js — 宠物形象出图「每一次发起」落库（2026-09-07）。
//
// 为什么要有：漏斗里 generating→candidate 掉 21%，而失败率此前【统计不出来】——
//   · /healthz 的 img 计数是进程内存（容器重启归零、多实例各算各的）；
//   · /api/admin/stats 只数 generation_result ok=true 的分子，没有发起数分母、没有失败原因；
//   · 失败只剩 provider.js 里一句 console 警告，没人守着看。
// 规则：① 成功 / 失败 / 额度拦下 各写一行  ② 写库失败绝不阻断出图（这里吞掉，只打一句 warn）
//       ③ 不存照片、不存口令，只存结果与原因码（无个人信息，user_id 是内部 uuid）。
//
// 一条 SQL 回答「最近 7 天发起 N 次、成功 M 次、失败按原因分布」（与 /api/admin/stats 的 imageGen7d 同口径）：
//   SELECT CASE WHEN ok THEN 'ok' ELSE COALESCE(error_code, 'unknown') END AS bucket,
//          count(*)::int AS n, round(avg(ms))::int AS avg_ms
//   FROM genai_image_log
//   WHERE created_at >= CURRENT_DATE - 7
//   GROUP BY 1 ORDER BY n DESC;
//   （bucket='quota_limit' 是「额度不够被拦下」，没真出图；算失败率时把它从分母里去掉。）
//
// 原因码 error_code 字典（前端看板按它翻人话：miniprogram/pages/admin-stats/admin-stats.js ERR_NAMES）：
//   quota_limit 额度不够被拦 · timeout 火山超时 · network 出网不通 · rate_limited 火山限流 ·
//   upstream_5xx 火山 5xx · upstream_4xx 请求被拒 · content_blocked 内容审核拦截 ·
//   prepare_failed 备料失败(读口令/缩图) · exception 程序异常 · unknown ·
//   account_overdue 火山账户欠费（2026-10-19 加；前端看板还没有这个词，会照原样显示）
// mode：first / reroll / again，2026-10-19 加 trial＝管理员这一单换模型试（lib/genai/model-choice.js），算成功率时去掉它。
import { sql } from '../db.js';

function str(v, max) { if (v === undefined || v === null || v === '') return null; return String(v).slice(0, max); }
function int(v) { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : null; }

/**
 * 写一行出图日志。永不 reject（内部吞错），调用方 await 与否都安全。
 * @param {object} row { taskId, userId, petId, mode, rerollReason, ok, rung, attempts, ms, model, errorCode, errorMsg, mock }
 */
export async function logImageResult(row) {
  const r = row || {};
  try {
    await sql`
      INSERT INTO genai_image_log
        (task_id, user_id, pet_id, mode, reroll_reason, ok, rung, attempts, ms, model, error_code, error_msg, mock)
      VALUES
        (${str(r.taskId, 40)}, ${r.userId || null}, ${str(r.petId, 64)}, ${str(r.mode, 24)}, ${str(r.rerollReason, 24)},
         ${!!r.ok}, ${str(r.rung, 16)}, ${int(r.attempts) || 0}, ${int(r.ms)}, ${str(r.model, 64)},
         ${r.ok ? null : str(r.errorCode || 'unknown', 32)}, ${r.ok ? null : str(r.errorMsg, 300)}, ${!!r.mock})
    `;
  } catch (e) {
    console.warn('[genai/image-log] 落库失败（不阻断出图）:', e && e.message);
  }
}

export default { logImageResult };
