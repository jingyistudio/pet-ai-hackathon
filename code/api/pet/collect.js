// POST /api/pet/collect  { petId, source? }
// 收藏一张名片，记真实社交计数。登录(或 callContainer openid)则记名入 card_collections；
// 匿名也返回当前计数（前端无 token 时优雅降级）。返回 { collected, recorded }。
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { sql } from '../../lib/db.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  try {
    await ensureReady();
    const body = await readJson(req);
    const petId = (body.petId || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' });

    const pet = await getPetById(petId);
    if (!pet) return json(res, 404, { error: 'Pet not found' });
    // 商家预置、还没被领走的宠物不进任何人的收藏——卡还在店里时被好奇扫到，
    // 不该在陌生人的名片夹里留下痕迹。T-HANDOFF。
    if (pet.status === 'provisioned') return json(res, 404, { error: 'Pet not found' });

    const user = await optionalAuth(req);
    let recorded = false;
    if (user && user.userId) {
      await sql`
        INSERT INTO card_collections (viewer_id, pet_id, source)
        VALUES (${user.userId}::uuid, ${petId}, ${body.source || 'share'})
        ON CONFLICT (viewer_id, pet_id) DO UPDATE SET source = EXCLUDED.source
      `;
      recorded = true;
    }
    const { rows } = await sql`SELECT count(*)::int AS n FROM card_collections WHERE pet_id = ${petId}`;
    return json(res, 200, { collected: (rows[0] && rows[0].n) || 0, recorded });
  } catch (e) {
    return error(res, e);
  }
}
