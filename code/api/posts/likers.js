// api/posts/likers.js — 谁给这条动态点了心心（T-ECHO 第三刀 · 只给作者本人看的名单）。
//   GET /api/posts/likers?postId=<uuid>&before=<cursor> → { items, nextCursor }
//
// 🔴 红线一：**数字公开、名单私有**。心心的「数量」一直是公开的（toPostView 的 likes 对所有人返回，
//    api/pet/public.js 也对任何访客返回 followers 数）；但「都有谁」属于作者的私有信息 ——
//    本接口只认帖子作者（pet_posts.owner_id === auth.userId），其他人一律 403。
//    别在任何公开接口里回这份名单，也别在这里再回一次总数（前端用已有的 likes 字段）。
//
// 🔴 红线二：**虚拟数只允许出现在 owner_id IS NULL 的官方种子帖上**（lib/social.js 的 like_seed）。
//    真实用户帖的心心数字必须恒等于这份名单的长度 —— 本接口一个假数据都不许造、一行都不许补。
//    官方种子帖没有 owner_id、没有真实作者，天然过不了上面那道作者门，永远调不到这里。
//
// 身份口径：一个人在全 App 永远以「最早做的那只宠物」出现 → 统一走 resolveActorPetCard()，
//    别在这里另写一份 SELECT，否则同一个人在评论区叫豆豆、在心心名单里叫团子。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { ensureSocial } from '../../lib/social.js';
import { resolveActorPetCard } from '../../lib/social-notify.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { isOfficialPetId } from '../../lib/official-pets.js';
import { corsPreflight, json, error } from '../../lib/http.js';

const PAGE = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 游标 = "<最后一条的 created_at ISO>~<最后一条的 user_id>"。
// 用 (created_at, user_id) 复合游标而不是单纯时间戳：同一秒内多个人点心心时，
// 单列游标会漏人或重复（本仓 feed 也是这个口径，见 lib/social.js 分页）。
function parseCursor(raw) {
  const s = (raw || '').toString().trim();
  if (!s) return null;
  const i = s.lastIndexOf('~');
  if (i <= 0) return null;
  const at = s.slice(0, i);
  const uid = s.slice(i + 1);
  if (!at || !UUID_RE.test(uid)) return null;
  if (Number.isNaN(new Date(at).getTime())) return null;
  return { at, uid };
}

// 时间部分优先用数据库格式化好的微秒串 cur_ts（2026-09-19 · social-14）：驱动把 timestamptz 解析成 JS Date 只剩毫秒，
//   拿它拼游标，和游标行同一毫秒、微秒更小（更早）的那几个人会被下一页的 `(created_at,user_id) < (游标)` 整段排掉。
//   parseCursor 本来就把时间原样交给 ::timestamptz，老的毫秒游标照样认。
function makeCursor(row) {
  if (row.cur_ts) return row.cur_ts + '~' + row.user_id;
  const at = row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString();
  return at + '~' + row.user_id;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);

  try {
    await ensureReady();
    await ensureSocial();
    const auth = await requireAuth(req);

    const postId = ((req.query && req.query.postId) || '').toString().trim();
    // 先自己校验 uuid 形状：直接丢给 ::uuid 转型，Postgres 的原始报错会被 error() 原样回给用户。
    if (!UUID_RE.test(postId)) return json(res, 404, { error: '这条动态已经不在了' }, req);

    const { rows: postRows } = await sql`
      SELECT owner_id, removed_by FROM pet_posts WHERE id = ${postId}::uuid LIMIT 1
    `;
    if (!postRows.length || postRows[0].removed_by) {
      return json(res, 404, { error: '这条动态已经不在了' }, req);
    }
    // 🔴 名单只有动态的主人看得到（见文件头红线一）。
    if (!postRows[0].owner_id || String(postRows[0].owner_id) !== String(auth.userId)) {
      return json(res, 403, { error: '这份名单只有动态的主人看得到' }, req);
    }

    // 排除「作者给自己的帖点心心」那一行——库里真实存在，混进名单会变成自己关注自己。
    const cur = parseCursor(req.query && req.query.before);
    const params = [postId, auth.userId];
    let where = 'l.post_id = $1::uuid AND l.user_id <> $2::uuid';
    if (cur) {
      params.push(cur.at, cur.uid);
      where += ' AND (l.created_at, l.user_id) < ($3::timestamptz, $4::uuid)';
    }
    params.push(PAGE + 1);
    const { rows } = await sql.query(
      `SELECT l.user_id, l.created_at,
              to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur_ts
       FROM post_likes l
       WHERE ${where}
       ORDER BY l.created_at DESC, l.user_id DESC
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = rows.length > PAGE;
    const page = hasMore ? rows.slice(0, PAGE) : rows;
    const nextCursor = hasMore && page.length ? makeCursor(page[page.length - 1]) : null;

    // 每个点赞者 → TA 的宠物名片（统一口径，见文件头）。没名片的回 placeholder，
    // 前端把这些人合并成一句不点名的话，不单独占位（防匿名号刷曝光位）。
    const cards = await Promise.all(page.map((r) => (
      Promise.resolve()
        .then(() => resolveActorPetCard(r.user_id))
        .catch(() => ({ placeholder: true }))
    )));

    const petIds = cards.filter((c) => c && c.petId).map((c) => c.petId);
    const petMap = new Map();
    const followed = new Set();
    if (petIds.length) {
      // 头像 gate 与关系态各一条批量查，避免 20 行 × 2 次往返。
      const [petRes, followRes] = await Promise.all([
        sql`SELECT id, name, image_url, persona_type, persona_name FROM pets WHERE id = ANY(${petIds}::text[])`,
        sql`SELECT DISTINCT pet_id FROM pet_follows
            WHERE follower_id = ${auth.userId}::uuid AND pet_id = ANY(${petIds}::text[])`,
      ]);
      petRes.rows.forEach((p) => petMap.set(p.id, p));
      followRes.rows.forEach((f) => followed.add(f.pet_id));
    }

    const items = await Promise.all(page.map(async (r, i) => {
      const card = cards[i] || {};
      if (!card.petId) return { placeholder: true, likedAt: r.created_at };
      const pet = petMap.get(card.petId) || {};
      const raw = pet.image_url || null;
      // 头像一律过审核 gate，未过审回落默认头像（照 api/follows/index.js:42）。
      const approved = await isPublicImageApproved(card.petId, raw);
      // persona 只用「四字母 · 人格名」，不带 persona_emoji —— 全 App 去 emoji。
      const persona = [pet.persona_type, pet.persona_name].filter(Boolean).join(' · ') || (card.persona || '');
      return {
        petId: card.petId,
        name: pet.name || card.name || '一位朋友',
        avatar: approved ? (resolveStoredMediaUrl(raw) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
        persona,
        // isFollowing = 我（作者）有没有关注 TA 的这张名片；按钮点的就是这只，口径必须与按钮一致。
        isFollowing: followed.has(card.petId),
        // 只认显式白名单，不用「没有主人」推断（商家预置宠物同样没有主人）。
        official: isOfficialPetId(card.petId),
        likedAt: r.created_at,
      };
    }));

    return json(res, 200, { items, nextCursor }, req);
  } catch (e) {
    return error(res, e, req);
  }
}
