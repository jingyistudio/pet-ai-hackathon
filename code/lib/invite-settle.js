// lib/invite-settle.js — 被邀请的朋友建好第一只宠物，才扣邀请人的名额、才算「带进来一位」（2026-10-13 · 排 bug 2-6）
//
// 以前（api/invite POST）：朋友点开邀请卡就扣名额、就计数——点开看一眼就走的也算，邀请人那边写着
//   「已经有 N 位朋友带着自己家的 TA 加入了」，其实一个都没加入。现在点开只记一条 counted=false 的「请过」，
//   建好第一只时（api/pets/index.js 新建那条路，建之前名下 0 只）在这里一条语句里：
//   ① 找这位被邀请人还没算数的那条邀请 → ② 邀请人名额 > 0 才扣一个 → ③ 扣成了才把那条标成算数。
//   名额这时已经用完 → 不扣、不算（关系还在：圈子成员照旧，见 lib/circle.js），回 false。
//   一条语句做完，两个请求同时建第一只也只扣一次（第二个找不到 counted=false 的那条）。
import { sql } from './db.js';

export async function settleInviteOnFirstPet(inviteeId) {
  if (!inviteeId) return false;
  const { rows } = await sql`
    WITH inv AS (
      SELECT id, inviter_id FROM invites
      WHERE invitee_id = ${inviteeId}::uuid AND counted = false
      LIMIT 1
    ), dec AS (
      UPDATE users u SET invite_quota = COALESCE(u.invite_quota, 5) - 1
      FROM inv WHERE u.id = inv.inviter_id AND COALESCE(u.invite_quota, 5) > 0
      RETURNING u.id
    ), upd AS (
      UPDATE invites i SET counted = true, counted_at = now()
      FROM inv, dec WHERE i.id = inv.id AND i.counted = false
      RETURNING i.id
    )
    SELECT (SELECT id FROM upd) AS counted
  `;
  return !!(rows[0] && rows[0].counted);
}
