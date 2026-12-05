// 家人也收到期提醒（家人一起养 第二期 2e · 2026-09-30 · CARE_SHARING_PLAN §3「提醒」那一行 + §10.2）
//
// 规矩：
//   · 只发「到期类」（疫苗 / 驱虫 / 护理 / 药）——成长、一周没来、节气节日、默认养护日程、照护卡快到期都只给主人；
//   · 家人默认收，自己那边能关（pet_members.prefs.due=false）；
//   · 要他自己点过「允许」才收得到（一次性订阅的票是每个人自己的）；没票（43101）不记，下一晚再试，他点了「允许」就能收到；
//   · 每个人各有一份去重（pet_reminder_pushes：同一条到期提醒 × 这个人），和主人那份（pet_reminders.pushed_at）互不影响；
//   · 「一个人一晚最多一条」照旧按人算：家人今晚已经收到别的（比如他自己家那只的）就让掉；
//   · 谁点了「已经做了」两边都关：到期是按健康记录现算的，记录一改，这件事就不在到期清单里了，不用另外通知谁。
import { sql } from './db.js';

// 这只宠物开着到期提醒的家人（带 openid；没有 openid 的也回，调用方数一下「没 openid」这个出口）。
export async function familyDueRecipients(petId) {
  const { rows } = await sql`
    SELECT m.user_id, ui.provider_uid AS openid, COALESCE((m.prefs->>'due')::boolean, true) AS due_on
    FROM pet_members m
    LEFT JOIN user_identities ui ON ui.user_id = m.user_id AND ui.provider = 'wx-openid'
    WHERE m.pet_id = ${petId} AND m.status = 'active'
    ORDER BY m.slot ASC`;
  return rows;
}

// 已经发给这个人的那几条到期（去重键）。
export async function familyPushedKeys(petId, userId) {
  const { rows } = await sql`
    SELECT r.dedupe_key FROM pet_reminder_pushes x JOIN pet_reminders r ON r.id = x.reminder_id
    WHERE r.pet_id = ${petId} AND x.user_id = ${userId}::uuid`;
  return new Set(rows.map((r) => r.dedupe_key));
}

export async function markFamilyPushed(reminderId, userId, channel = 'wechat') {
  await sql`
    INSERT INTO pet_reminder_pushes (reminder_id, user_id, channel) VALUES (${reminderId}, ${userId}::uuid, ${channel})
    ON CONFLICT (reminder_id, user_id) DO NOTHING`;
}

// 家人自己那边的开关（现在只有「到期提醒」一个）。只收真的布尔值。
export async function setMemberPrefs(petId, userId, prefs) {
  const clean = {};
  if (typeof (prefs && prefs.due) === 'boolean') clean.due = prefs.due;
  const { rows } = await sql`
    UPDATE pet_members SET prefs = prefs || ${JSON.stringify(clean)}::jsonb
    WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'active'
    RETURNING prefs`;
  return rows[0] ? rows[0].prefs : null;
}

// 一个用户的微信 openid（共养三条推送要用：推给主人 / 推给某个家人）。查不到回空串，调用方据此跳过微信那条。
export async function openidOf(userId) {
  if (!userId) return '';
  try {
    const { rows } = await sql`
      SELECT provider_uid FROM user_identities
      WHERE user_id = ${userId}::uuid AND provider = 'wx-openid' LIMIT 1`;
    return (rows[0] && rows[0].provider_uid) || '';
  } catch (e) { return ''; }
}
