// lib/provision-origin.js — 送养方的「原始动态」：建档时存进来，领养人领走那一刻自动成为 TA 的第一条日常
//
// 存法：pets.provision.originPost = { photos:[url…≤6], text:'≤60 字', at }——不加表，录入台 op:'origin-photo' / 'origin-text' 写。
// 领走时（api/pet/claim.js）调 createOriginPost(petId, userId)，一条语句做完：
//   · 发帖人＝领养人：算他的，能删、进「我的记录」，和他自己发的一样管；
//   · source='provision'：表里本来就有这一列；lib/social.js 的「谁发的」看到它就显示 title，不显示「你」；
//   · title＝「来自 <店名>」（店名取录入台 provision.merchant.name，落库存快照，以后店名改了这条不跟着变）；
//   照片录入时已逐张送内容安全（source_photo），展示照旧走 approvedImageSet（没过审的图不显示）；
//   那句话录入时已过文字审核 → text_ok=true。
// 只发一次：同一条语句里在 provision 记下 originPostId；记过就不再发——哪怕领养人后来把这条删了，再输一次码也不会冒出来。
//   另有部分唯一索引 uq_pet_posts_provision（lib/social.js ensureSocial）兜并发。
// 没录原始动态（没照片也没字）的宠物：什么都不做，和以前一样。
import { sql } from './db.js';
import { ensureSocial, approvedImageSet } from './social.js';
import { resolveStoredMediaUrl } from './pet-media.js';

export const ORIGIN_MAX_PHOTOS = 6;
export const ORIGIN_TEXT_MAX = 60;
export const ORIGIN_THUMBS = 3;

// 录入台回给自己人看的那一份
export function originOf(provision) {
  const o = (provision && provision.originPost) || {};
  return {
    photos: Array.isArray(o.photos) ? o.photos.filter((u) => typeof u === 'string' && u) : [],
    text: typeof o.text === 'string' ? o.text : '',
    postId: (provision && provision.originPostId) || null,
  };
}

export function cleanOriginText(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, ORIGIN_TEXT_MAX);
}

// 领取成功那屏要的小图：按录入顺序取前 3 张【过了图审的】（approvedImageSet，没过审 / 查询出错 → 不给）。
async function originThumbs(images) {
  const raw = (Array.isArray(images) ? images : []).filter((u) => typeof u === 'string' && u);
  if (!raw.length) return [];
  const ok = await approvedImageSet(raw);
  return raw.filter((u) => ok.has(u)).slice(0, ORIGIN_THUMBS).map((u) => resolveStoredMediaUrl(u));
}

/**
 * 领走那一刻发第一条日常。返回 { id, createdAt, title, thumbs }；没录原始动态 / 已经发过 / 主人对不上 → null。
 * 出错由调用方兜住（领取必须照样成功）。
 */
export async function createOriginPost(petId, userId) {
  if (!petId || !userId) return null;
  await ensureSocial();
  const { rows } = await sql`
    WITH src AS (
      SELECT p.id AS pet_id,
             NULLIF('来自 ' || left(btrim(COALESCE(p.provision->'merchant'->>'name', '')), 20), '来自 ') AS title,
             COALESCE(p.provision->'originPost'->'photos', '[]'::jsonb) AS photos,
             left(btrim(COALESCE(p.provision->'originPost'->>'text', '')), ${ORIGIN_TEXT_MAX}) AS body,
             CASE WHEN COALESCE(p.provision->>'intakeAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                  THEN (p.provision->>'intakeAt')::timestamptz ELSE now() END AS at
        FROM pets p
       WHERE p.id = ${petId} AND p.owner_id = ${userId}::uuid
         AND COALESCE(p.provision->>'originPostId', '') = ''
         AND jsonb_typeof(COALESCE(p.provision->'originPost'->'photos', '[]'::jsonb)) = 'array'
         AND (jsonb_array_length(COALESCE(p.provision->'originPost'->'photos', '[]'::jsonb)) > 0
              OR btrim(COALESCE(p.provision->'originPost'->>'text', '')) <> '')
    ), ins AS (
      INSERT INTO pet_posts (pet_id, also_pet_ids, owner_id, title, images, text, tags, visibility, private_reason, aigc, text_ok, moderation_status, source, created_at)
      SELECT pet_id, '{}'::text[], ${userId}::uuid, title, photos, body, '[]'::jsonb, 'family', NULL, false, true, 'pending', 'provision', at
        FROM src
      ON CONFLICT DO NOTHING
      RETURNING id, pet_id, created_at, title, images
    ), mark AS (
      UPDATE pets SET provision = COALESCE(provision, '{}'::jsonb) || jsonb_build_object('originPostId', ins.id::text)
        FROM ins WHERE pets.id = ins.pet_id
      RETURNING pets.id
    )
    SELECT ins.id, ins.created_at, ins.title, ins.images FROM ins
  `;
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, createdAt: row.created_at, title: row.title || '', thumbs: await originThumbs(row.images) };
}

/**
 * 绝不回任何内容、任何领养人身份：只有 领走几只 / 领走后一共发了几条日常 / 最近 30 天有新日常的几只。
 * 「发了几条」只数领养人领走之后自己发的（source='user'），不算自动那条，也不算被删 / 被撤下的。
 */
export async function originBatchStats(batch) {
  await ensureSocial();
  const { rows } = await sql`
    WITH b AS (
      SELECT p.id, p.owner_id, c.claimed_at
        FROM pets p
        LEFT JOIN LATERAL (
          SELECT claimed_at FROM claim_codes c2 WHERE c2.pet_id = p.id AND c2.status = 'claimed'
           ORDER BY c2.claimed_at DESC LIMIT 1
        ) c ON true
       WHERE p.provision->>'batch' = ${String(batch || '')}
    ), posts AS (
      SELECT x.pet_id, x.created_at FROM pet_posts x JOIN b ON b.id = x.pet_id
       WHERE b.claimed_at IS NOT NULL AND x.source = 'user' AND x.removed_by IS NULL AND x.created_at >= b.claimed_at
    )
    SELECT (SELECT COUNT(*) FROM b)::int AS total,
           (SELECT COUNT(*) FROM b WHERE claimed_at IS NOT NULL)::int AS claimed,
           (SELECT COUNT(*) FROM posts)::int AS posts,
           (SELECT COUNT(DISTINCT pet_id) FROM posts WHERE created_at >= now() - interval '30 days')::int AS active30d
  `;
  const r = rows[0] || {};
  return { total: r.total || 0, claimed: r.claimed || 0, posts: r.posts || 0, active30d: r.active30d || 0 };
}
