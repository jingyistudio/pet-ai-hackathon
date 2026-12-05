// lib/social-notify.js — 「最近的问候」通知数据层（T-ECHO 第一刀）。
//
// 🔴 三条不许改回去的地基（每一条都是第一版被证伪后改的）：
//   ① **append-only**：绝不从 pet_follows / post_likes「读时派生」消息。那两张表是【当前状态表】，
//      取关是 DELETE、撤赞是 DELETE、认领卡还会成批删关注 —— 读时派生 = 已经发出的问候会凭空消失、
//      未读数往回退，而且同一个人反复点赞取消能无限刷亮圆点。所以另建这张只增不改的表。
//   ② **ON CONFLICT 只加 agg_count / 只推 latest_at，绝不动 created_at**。已读水位比的是 created_at，
//      一旦让重复动作把 created_at 顶新，反复点赞取消照样能把圆点刷亮 —— ①白建了。
//   ③ **未读比较一律 `ts > COALESCE(水位, NOTIFY_LAUNCH_AT)`**。新加的 TIMESTAMPTZ 列默认 NULL，
//      而 `ts > NULL` 恒为假 → 未读恒为 0、功能上线当天静默哑掉且不报任何错。COALESCE 回落到
//      「上线时刻」还顺带实现了「历史关注不回溯披露」（上线前发生的事不追着补通知）。
//
// 写入守卫放在【写入层】（本文件 notify 里），不放读取层：自己的动作不通知自己、没有主人的
//   官方宠物不产生通知 —— 这两条一旦漏在读取层，库里就会堆一批永远读不出来的垃圾行。
//
// 表都在本文件懒建（ensureNotifySchema），由 lib/social.js ensureSocial 串一次；
//   ⚠️ 索引也放这里，**不要塞进 lib/db.js 硬 ALTER**：pet_posts / post_likes 是 social 懒建的，
//   全新库跑 ensureSchema 时它们还不存在，会把整个建库流程炸掉（同 lib/db.js:309-312 踩过的坑）。
import { sql } from './db.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from './pet-media.js';
import { isPublicImageApproved } from './moderation.js';

// 🔴 已读水位的兜底基准 = 本功能上线时刻。所有未读判定都写成
//   `created_at > COALESCE(inbox_read_xxx_at, NOTIFY_LAUNCH_AT::timestamptz)`。
//   改这个常量 = 把一批老通知重新点亮，别随手动。
export const NOTIFY_LAUNCH_AT = '2026-08-08T00:00:00Z';

// 通知类型（与 api/social/inbox.js 的文案表、前端条目渲染一一对应）。
//   不点名的一类：visit / tag_scan / boarding_open / gift_open / care_note —— 只说「有人来过」「朋友记了一笔」，绝不点名
//   （点名会让人不敢随便点开别人的名片，见规格 §7；care_note 是 2026-09-15 照护卡「记一笔」加的，记的人本来就没有身份）。
//   点名的一类：follow / like / comment。official_welcome 是读取时合成的，从不落库。
// family_checkin（2026-10-07 入场券批 F）：家人打卡，点名（家里人之间本来就认识），收件人是主人和其他家人，一人一只一天一项一条。
// skill_done（2026-10-11 首页 E7 · 技能动画批）：「把本领做成动作」那一单做完了，告诉主人学会了哪几样、哪样这次没做好（次数已退回）。
// sighting（2026-10-19）：路人告诉主人在哪里看到 TA——不点名（actor 不写），一个位置一条（dedupe 用那条位置的 id）。
export const NOTIFY_TYPES = ['visit', 'tag_scan', 'boarding_open', 'gift_open', 'care_note', 'follow', 'like', 'comment', 'family_checkin', 'family_post', 'skill_done', 'family_record', 'sighting'];

// 「按天合并」的类型走本地日历日（Asia/Shanghai）。用 UTC 会让 00:00–08:00 的访问被并进前一天，
//   而条目文案写的是「今天」——不是小事，直接说错话。
export function cstDay(at) {
  const t = at ? new Date(at) : new Date();
  const ms = t.getTime();
  if (!Number.isFinite(ms)) return new Date().toISOString().slice(0, 10);
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// 该日历日在 UTC 轴上的起点（给「同一个访客今天是不是已经数过一次」那类查询当参数用）。
export function cstDayStartIso(day) {
  return `${day || cstDay()}T00:00:00+08:00`;
}

// dedupe_key 规则（唯一索引打在这一列上，决定「什么算同一条问候」）：
//   like                → like|actorUserId|subjectId      同一个人对同一条动态只占一条
//   comment（带评论 id）→ comment|actor|subject|commentId 每条评论一行（2026-09-19 · social-12）
//   comment（老数据）   → comment|actorUserId|subjectId   修之前落库的行，照旧认
//   follow              → follow|actorUserId|petId|日期    同一个人同一天关注同一只只占一条
//   visit / tag_scan /  → type|petId|日期                  actor **不参与** = 条目里不点名
//   boarding_open / gift_open
// 为什么评论要每条一行：撞键只 +1、不动 created_at（防「反复点赞取消」刷圆点，见文件头②）——
//   套在评论上，朋友过几天再回一句，主人的圆点不亮、条目也停在旧位置，很可能错过回复。
//   评论每条都是新内容，还要过内容安全，不存在刷圆点的问题。
//   🚫 别改成「撞键时给评论推进 created_at」：那会挪动已有行在 (created_at,id) 游标里的位置，翻页会重复或漏条。
export function buildDedupeKey({ type, actorUserId, targetPetId, subjectId, commentId, at }) {
  const day = cstDay(at);
  if (type === 'comment' && commentId) {
    return `comment|${actorUserId || 'anon'}|${subjectId || ''}|${commentId}`;
  }
  if (type === 'like' || type === 'comment') {
    return `${type}|${actorUserId || 'anon'}|${subjectId || ''}`;
  }
  if (type === 'follow') {
    return `follow|${actorUserId || 'anon'}|${targetPetId || ''}|${day}`;
  }
  return `${type}|${targetPetId || ''}|${day}`;
}

let notifyReady = false;

// 建表/加列/建索引，全部幂等，可重复执行。
export async function ensureNotifySchema() {
  if (notifyReady) return;
  // 只增不改的问候流。
  //   · 不加外键：target_owner_id 是【写入时的快照】——宠物转让后旧问候仍归旧主人，天然不串号
  //     （挂 pets 外键反而会跟着宠物走）。代价是注销时得显式清理，见 api/account/index.js。
  //   · dedupe_key UNIQUE = ON CONFLICT 的落点。
  await sql.query(`
    CREATE TABLE IF NOT EXISTS social_notifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      target_owner_id UUID NOT NULL,
      target_pet_id TEXT,
      type TEXT,
      actor_user_id UUID,
      actor_pet_id TEXT,
      subject_id TEXT,
      dedupe_key TEXT UNIQUE,
      agg_count INT DEFAULT 1,
      latest_at TIMESTAMPTZ DEFAULT now(),
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await sql.query(`CREATE INDEX IF NOT EXISTS idx_social_notifications_target
    ON social_notifications(target_owner_id, created_at DESC)`);
  // 拉黑：披露与救济必须同批上线（规格 §2-6）。第一刀把骚扰单位从「内容」变成「人」，
  //   没有拉黑就等于只给了披露、没给救济。
  await sql.query(`
    CREATE TABLE IF NOT EXISTS pet_follow_blocks (
      owner_id UUID NOT NULL,
      blocked_user_id UUID NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (owner_id, blocked_user_id)
    )
  `);
  // 三条已读水位（照 lib/db.js:201 的幂等 ALTER 写法）。默认 NULL —— 所以读取侧必须 COALESCE，见文件头③。
  await sql.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS inbox_read_like_at TIMESTAMPTZ');
  await sql.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS inbox_read_comment_at TIMESTAMPTZ');
  await sql.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS inbox_read_follow_at TIMESTAMPTZ');
  // 评论问候对应的是哪一条评论（2026-09-19 · social-12）。幂等补列：老行为 NULL，读取侧按老规则（动态+说话的人）反查正文。
  //   有了它：① 问候页按评论 id 取正文，同一个人留几句就显示几句；② 评论被删时能精确撤掉对应那条问候。
  await sql.query('ALTER TABLE social_notifications ADD COLUMN IF NOT EXISTS comment_id UUID');
  await sql.query(`CREATE INDEX IF NOT EXISTS idx_social_notifications_comment
    ON social_notifications(comment_id) WHERE comment_id IS NOT NULL`);

  // 这两条索引服务的表是 lib/social.js 懒建的：先确认存在再建，否则全新库第一次跑就炸。
  //   建不出来只是慢一点，绝不能让它挡住问候页。
  for (const [table, ddl] of [
    ['pet_posts', 'CREATE INDEX IF NOT EXISTS idx_pet_posts_owner ON pet_posts(owner_id, created_at DESC)'],
    ['post_likes', 'CREATE INDEX IF NOT EXISTS idx_post_likes_post_created ON post_likes(post_id, created_at DESC)'],
  ]) {
    try {
      const { rows } = await sql.query('SELECT to_regclass($1) AS t', ['public.' + table]);
      if (rows[0] && rows[0].t) await sql.query(ddl);
    } catch (e) {
      console.warn(`[social-notify] 建索引跳过 table=${table}:`, e && e.message);
    }
  }
  notifyReady = true;
}

// 写一条问候。返回该行 id（新建或合并都返回）；被守卫挡下返回 null。
//
// 🔴 ON CONFLICT 只做两件事：agg_count +1、latest_at 推到现在。**不碰 created_at**（见文件头②）。
// 守卫（写入层）：
//   · 没有收件人（target_owner_id 为空，例如官方宠物 owner_id IS NULL）→ 不写；
//   · 自己的动作不通知自己（actorUserId === targetOwnerId）→ 不写。
export async function notify({
  targetOwnerId, targetPetId, type,
  actorUserId = null, actorPetId = null, subjectId = null, dedupeKey = null, commentId = null,
} = {}) {
  if (!targetOwnerId || !type) return null;
  if (actorUserId && String(actorUserId) === String(targetOwnerId)) return null;
  await ensureNotifySchema();
  const cid = type === 'comment' && commentId ? String(commentId) : null;
  const key = dedupeKey || buildDedupeKey({ type, actorUserId, targetPetId, subjectId, commentId: cid });
  const { rows } = await sql`
    INSERT INTO social_notifications
      (target_owner_id, target_pet_id, type, actor_user_id, actor_pet_id, subject_id, dedupe_key, comment_id)
    VALUES (
      ${targetOwnerId}::uuid, ${targetPetId || null}, ${type},
      ${actorUserId || null}::uuid, ${actorPetId || null}, ${subjectId || null}, ${key}, ${cid}::uuid
    )
    ON CONFLICT (dedupe_key) DO UPDATE
      SET agg_count = social_notifications.agg_count + 1,
          latest_at = now()
    RETURNING id
  `;
  return (rows[0] && rows[0].id) || null;
}

// 评论被删（写的人自己删 / 后台删）时，撤掉它留下的那条「留了言」问候（2026-09-19 · social-12）。
//   只认带 comment_id 的新行；修之前的老行没有评论 id，读取侧反查正文时会自然跳过已删的评论。
export async function forgetCommentNotification(commentId) {
  if (!commentId) return 0;
  await ensureNotifySchema();
  const { rowCount } = await sql`DELETE FROM social_notifications WHERE comment_id = ${String(commentId)}::uuid`;
  return rowCount || 0;
}

// 「TA 不能再关注我了」。查不到表 / 查询异常 → 返回 false（放行）：拉黑判定失灵时
//   宁可漏拦一次关注，也不能把所有人的关注都拦死。
export async function isBlocked(ownerId, userId) {
  if (!ownerId || !userId) return false;
  try {
    await ensureNotifySchema();
    const { rows } = await sql`
      SELECT 1 FROM pet_follow_blocks
      WHERE owner_id = ${ownerId}::uuid AND blocked_user_id = ${userId}::uuid
      LIMIT 1
    `;
    return rows.length > 0;
  } catch (e) {
    console.warn('[social-notify] isBlocked 查询失败，本次按未拉黑放行:', e && e.message);
    return false;
  }
}

// 一个人在全 App 里长什么样 = TA【最早做的那只】宠物的名片。
//   口径与 lib/social.js addComment 完全一致，评论 / 问候 / 点赞名单 / 关注按钮全部调它 ——
//   否则同一个人在评论区叫豆豆、在问候里叫团子，用户会以为是两个人。
// 头像过 isPublicImageApproved，没过审回落默认头像（照 api/follows/index.js:42）。
// 没有宠物 → { placeholder: true }：这类人不单独成条，由读取层合并成一句「他们还没做名片」。
export async function resolveActorPetCard(userId) {
  if (!userId) return { placeholder: true };
  const cards = await resolveActorPetCards([userId]);
  return cards[String(userId)] || { placeholder: true };
}

// 批量版（问候页一页最多 20 条，逐条查会把一次翻页变成几十次往返）。
// 返回 { [userId]: { petId, name, avatar, persona } }；没有宠物的人不在返回里，调用方按 placeholder 处理。
export async function resolveActorPetCards(userIds) {
  const ids = Array.from(new Set((userIds || []).map((x) => (x == null ? '' : String(x))).filter(Boolean)));
  if (!ids.length) return {};
  let rows = [];
  try {
    const r = await sql`
      SELECT DISTINCT ON (owner_id)
             owner_id, id, name, image_url, persona_type, persona_name
      FROM pets
      WHERE owner_id = ANY(${ids}::uuid[])
      ORDER BY owner_id, created_at ASC
    `;
    rows = r.rows;
  } catch (e) {
    console.warn('[social-notify] resolveActorPetCards 失败，本批按「还没做名片」处理:', e && e.message);
    return {};
  }
  const out = {};
  await Promise.all(rows.map(async (r) => {
    let ok = true;
    try { ok = await isPublicImageApproved(r.id, r.image_url); } catch (e) { ok = false; }
    out[String(r.owner_id)] = {
      petId: r.id,
      name: r.name || '一位朋友',
      avatar: ok ? (resolveStoredMediaUrl(r.image_url) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
      persona: [r.persona_type, r.persona_name].filter(Boolean).join(' · '),
    };
  }));
  return out;
}

export default {
  ensureNotifySchema, notify, forgetCommentNotification, isBlocked, resolveActorPetCard, resolveActorPetCards,
  buildDedupeKey, cstDay, cstDayStartIso, NOTIFY_LAUNCH_AT, NOTIFY_TYPES,
};
