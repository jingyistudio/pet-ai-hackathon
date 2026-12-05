// api/pet/watch.js — 「我帮看的」临时货架的加入/移除（路由 /api/pet/watch，NEXT-2）。
//   寄养人（也是登录用户）把「帮朋友看的」宠物放进自己「我的」页一个独立小角落，和自有宠物分开、token 同寿命。
//   POST { token }   → 加入（幂等复活）
//   DELETE { token } → 软移除（不删行，留 removed_at）
//
//   🔒 红线（EXEC_BRIEF_FOSTER §4）：
//   · 纯引用零副本：boarding_watchers 只存「谁-哪张卡-哪只宠物」，【表内零主人隐私字段】(名字/头像/联系方式全实时回源，作废即消失)。
//   · 只读：本表不改主人任何资料。
//   · 同寿命可作废：加入前 resolveBoardingToken 判活；展示端(api/me watching) JOIN token 实时判活，作废/过期即从货架消失。
//   · 无奖励：加入不给任何生成次数/积分。
//   · 自己扫自己的码不入库：pet.ownerId==auth.userId 直接返回 ok(不占货架、getMe 也再过滤一层)。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { boardingTokenKey, resolveBoardingToken } from '../../lib/boarding.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

// 懒建表(不动 init.js·仿 invites/assistant_usage 先例)。全 ON DELETE CASCADE，但作废不靠 CASCADE(revoke 只改 status)——
//   失效唯一真相=展示时实时回源判活(api/me watching 的 JOIN 过滤)。
let _ready = false;
async function ensureWatchersTable() {
  if (_ready) return;
  await sql`CREATE TABLE IF NOT EXISTS boarding_watchers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    watcher_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL REFERENCES boarding_tokens(token) ON DELETE CASCADE,
    pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ DEFAULT now(),
    removed_at TIMESTAMPTZ,
    UNIQUE (watcher_id, token)
  )`;
  _ready = true;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const method = req.method;
  if (method !== 'POST' && method !== 'DELETE') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const token = String(body.token || '').trim();
    if (!token) return json(res, 400, { error: 'token required' }, req);
    await ensureWatchersTable();

    if (method === 'DELETE') {
      // 软移除：不删行，留 removed_at（幂等：不在货架里也返回 ok）。
      const key = boardingTokenKey(token);
      await sql`UPDATE boarding_watchers SET removed_at = now() WHERE watcher_id = ${auth.userId}::uuid AND token IN (${key}, ${token})`;
      return json(res, 200, { ok: true }, req);
    }

    // POST：加入。先实时判活（作废/过期不能加入）。
    const resolved = await resolveBoardingToken(token);
    if (!resolved) return json(res, 200, { ok: false, reason: 'expired' }, req);
    const pet = await getPetById(resolved.petId);
    if (!pet) return json(res, 200, { ok: false, reason: 'expired' }, req);
    // 自己扫自己的码：不入货架（自有宠物在「我的宝贝」里，货架只放「帮别人看的」）。
    if (pet.ownerId === auth.userId) return json(res, 200, { ok: true, self: true }, req);

    // 幂等复活：之前移除过(removed_at 有值)再加入 → 复活同一行。
    await sql`
      INSERT INTO boarding_watchers (watcher_id, token, pet_id)
      VALUES (${auth.userId}::uuid, ${resolved.tokenKey}, ${resolved.petId})
      ON CONFLICT (watcher_id, token) DO UPDATE SET removed_at = NULL
    `;
    return json(res, 200, { ok: true }, req);
  } catch (e) {
    return error(res, e);
  }
}
