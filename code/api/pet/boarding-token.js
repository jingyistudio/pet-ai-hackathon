// 寄养交接卡「限时链接/二维码」token 管理（冷启动 §C）——仅宠物主人可调。
//   GET  /api/pet/boarding-token?petId=<id>            → 查当前有效 token 状态（不新建）
//   POST /api/pet/boarding-token { petId, days? }       → 生成/复用有效 token（默认 14 天）
//   POST /api/pet/boarding-token { petId, revoke:true }  → 一键作废该宠物所有有效 token
// 🔒 只签发/管理 token，本身不返回任何照护数据；店家看卡走公开的 api/pet/boarding?token=。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { sql } from '../../lib/db.js';
import {
  getActiveBoardingToken,
  createOrReuseBoardingToken,
  revokeBoardingTokens,
} from '../../lib/boarding.js';
import { corsPreflight, json, error, noStore, readJson } from '../../lib/http.js';

// 只有该宠物主人能管理其交接 token。
async function requireOwnedPet(req, petId) {
  const auth = await requireAuth(req);
  if (!petId) { const e = new Error('petId required'); e.status = 400; throw e; }
  const pet = await getPetById(petId);
  if (!pet) { const e = new Error('Pet not found'); e.status = 404; throw e; }
  if (pet.ownerId !== auth.userId) { const e = new Error('Forbidden'); e.status = 403; throw e; }
  return { auth, pet };
}

export default async function handler(req, res) {
  corsPreflight(res);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();

    if (req.method === 'GET') {
      const petId = (req.query?.petId || '').trim();
      const { auth } = await requireOwnedPet(req, petId);
      const active = await getActiveBoardingToken(petId, auth.userId);
      return json(res, 200, { ok: true, active: !!active, token: active?.token || null, expiresAt: active?.expiresAt || null });
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const petId = (body.petId || '').trim();
      const { auth } = await requireOwnedPet(req, petId);

      if (body.revoke === true) {
        const n = await revokeBoardingTokens(petId, auth.userId);
        return json(res, 200, { ok: true, revoked: n });
      }

      const r = await createOrReuseBoardingToken(petId, auth.userId, body.days);
      // 埋点（喂 B 看板「寄养卡使用数」）：仅本次真正新建时记 created，复用不重复计数。
      if (r.created) {
        try {
          await sql`
            INSERT INTO events (event_name, pet_id, user_id, source, payload)
            VALUES ('boarding_card_created', ${petId}, ${auth.userId}::uuid, 'boarding', '{}'::jsonb)
          `;
        } catch (e) { /* 埋点失败不影响主流程 */ }
      }
      return json(res, 200, { ok: true, token: r.token, expiresAt: r.expiresAt, created: r.created });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (e) { return error(res, e); }
}
