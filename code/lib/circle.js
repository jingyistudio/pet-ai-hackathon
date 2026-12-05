// lib/circle.js — 成员判定（全封闭邀请制大门 · 方案A · 单一事实来源 · EXEC_BRIEF_INVITE_ONLY_GATE_2026-07-08）。
//   member = 被邀请过(invites 有我为 invitee) 或 已有宠物(存量豁免) 或 是某只的家人(2026-09-30)。三者 OR。
//   🔴 方案A核心：**兑过内测码不算进门凭据**（通用码可无限转发=后门，会架空"每人 N 个名额"）——
//     码退化成门内福利(生成档/带人额度分档，见 lib/quota.js)，别在这加回任何 viaCode 分支。
//   🔴 与 lib/quota.js 生成额度完全无关：这里只回答"能不能进门"，不碰任何次数。
import { sql } from './db.js';

export async function getCircleStatus(userId) {
  if (!userId) return { member: false, via: null };
  let viaInvite = false, viaPet = false;
  try {
    const { rows } = await sql`SELECT 1 FROM invites WHERE invitee_id = ${userId}::uuid LIMIT 1`;
    viaInvite = rows.length > 0;
  } catch (e) { /* invites 表还没懒建 → 视作没被邀请 */ }
  try {
    // 存量豁免：门上线前已有宠物的老用户 = 一律放行。全封闭下陌生人做不了宠物(被门挡)，
    // 故这条只命中"已在用"的真实用户，不会放进陌生人。
    const { rows } = await sql`SELECT 1 FROM pets WHERE owner_id = ${userId}::uuid LIMIT 1`;
    viaPet = rows.length > 0;
  } catch (e) { /* 表/列异常 → 视作无宠物，继续 */ }
  // 家人一起养（2026-09-30 · 第二期 2c）：被主人同意加进家人名单的，也算进了门——
  //   只有一起养的宠物、自己一只都没有的人（妈妈帮着养），不能被当成陌生人挡在外面。
  //   只认主人点过同意的（pet_members active）；光发了申请不算。
  let viaFamily = false;
  if (!viaInvite && !viaPet) {
    try {
      const { rows } = await sql`SELECT 1 FROM pet_members WHERE user_id = ${userId}::uuid AND status = 'active' LIMIT 1`;
      viaFamily = rows.length > 0;
    } catch (e) { /* 表还没建 → 视作不是家人 */ }
  }
  const member = viaInvite || viaPet || viaFamily;
  return { member, via: viaInvite ? 'invite' : (viaPet ? 'legacy' : (viaFamily ? 'family' : null)) };
}
