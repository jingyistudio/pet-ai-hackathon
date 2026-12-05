// api/follows/index.js — 当前用户关注的公开宠物列表（P3 轻社交）。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { ensureSocial } from '../../lib/social.js';
import { isOfficialPetId } from '../../lib/official-pets.js';
import { corsPreflight, json, error } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);

  try {
    await ensureReady();
    await ensureSocial();
    const auth = await requireAuth(req);
    const { rows } = await sql`
      SELECT f.pet_id, f.source, f.created_at,
             p.name, p.persona_type, p.persona_name, p.persona_emoji, p.image_url,
             (SELECT count(*)::int FROM pet_follows ff WHERE ff.pet_id = p.id) AS followers,
             (SELECT count(*)::int FROM card_collections cc WHERE cc.pet_id = p.id) AS collected
      FROM pet_follows f
      JOIN pets p ON p.id = f.pet_id
      WHERE f.follower_id = ${auth.userId}::uuid
      ORDER BY f.created_at DESC
    `;

    const items = await Promise.all(rows.map(async (r) => {
      const approved = await isPublicImageApproved(r.pet_id, r.image_url);
      // persona 只用「四字母 · 人格名」，不带 persona_emoji —— 全 App 去 emoji（UI_ICON_PLAYBOOK 2026-07-01 加强版）。
      const persona = [r.persona_type, r.persona_name].filter(Boolean).join(' · ');
      return {
        petId: r.pet_id,
        name: r.name || '这位朋友',
        persona,
        source: r.source || 'visitor',
        // 只认显式白名单，不用「没有主人」推断（商家预置宠物同样没有主人）。T-HANDOFF。
        official: isOfficialPetId(r.pet_id),
        image: approved ? (resolveStoredMediaUrl(r.image_url) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
        followedAt: r.created_at,
        followers: r.followers || 0,
        collected: r.collected || 0,
      };
    }));
    return json(res, 200, { items }, req);
  } catch (e) {
    return error(res, e);
  }
}
