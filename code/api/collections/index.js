import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      const { rows } = await sql`
        SELECT c.pet_id, c.source, c.created_at,
               p.name, p.persona_type, p.persona_name, p.image_url
        FROM card_collections c
        JOIN pets p ON p.id = c.pet_id
        WHERE c.viewer_id = ${auth.userId}::uuid
        ORDER BY c.created_at DESC
      `;
      // §3 UGC fail-closed：收藏列表展示的是他人公开名片——未过审的形象图隐藏，回退默认头像。
      const items = await Promise.all(rows.map(async (r) => {
        const approved = await isPublicImageApproved(r.pet_id, r.image_url);
        return {
          petId: r.pet_id,
          name: r.name,
          persona: `${r.persona_type || ''} ${r.persona_name || ''}`.trim(),
          source: r.source || 'share',
          image: approved ? (resolveStoredMediaUrl(r.image_url) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
          collectedAt: r.created_at,
        };
      }));
      return json(res, 200, { items });
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const petId = (body.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' });

      const pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: 'Pet not found' });

      const source = body.source || 'share';
      await sql`
        INSERT INTO card_collections (viewer_id, pet_id, source)
        VALUES (${auth.userId}::uuid, ${petId}, ${source})
        ON CONFLICT (viewer_id, pet_id) DO UPDATE SET source = EXCLUDED.source
      `;

      const approved = await isPublicImageApproved(pet.id, pet.imageUrlRaw);
      return json(res, 200, {
        ok: true,
        item: {
          petId,
          name: pet.name,
          persona: `${pet.personaType || ''} ${pet.personaName || ''}`.trim(),
          source,
          image: approved ? (pet.imageUrl || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
        },
      });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    return error(res, e);
  }
}
