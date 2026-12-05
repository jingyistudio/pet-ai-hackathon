// api/pet/follow.js — P3 公开宠物主页关注关系。
// GET  ?petId=                                  → { stats, relationship }
// POST { petId, following }                     → 关注/取消关注 → { ok, stats, relationship }
// POST { action:'block', targetUserId, on }     → 不让 TA 再关注我 → { ok, blocked }（T-ECHO 第一刀）
//
// 🔴 拉黑为什么必须跟「回音」同一批上线（规格 §2-6）：第一刀开始把「谁关注了我」露出来，
//   骚扰的单位就从【内容】变成了【人】。先给披露、后给救济 = 真会被用的口子。
//   同批还补上了这个接口的频率限制（此前零限流，换 deviceId 就能开新匿名账号无限刷关注）。
import { ensureReady } from '../../lib/init.js';
import { optionalAuth, requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { sql } from '../../lib/db.js';
import { ensureSocial, socialSlimOn } from '../../lib/social.js';
import { ensureNotifySchema, notify, isBlocked } from '../../lib/social-notify.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { canonicalOfficialPetId } from '../../lib/official-pets.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// 「不让 TA 再关注我」。三件事一起做，缺一件都不算真的拦住：
//   ① 记下拉黑关系（往后的关注在写入前就被挡掉）；
//   ② 删掉 TA 已经建立的关注（只删【我自己宠物】上的，绝不越界动别人的关系）；
//   ③ 删掉 TA 在我问候页里留下的关注条目（否则拉黑了，那条「XX 关注了小白」还挂在页面上）。
// 🔒 全程不给对方任何提示 —— 拉黑要静悄悄，被拉黑的人不该知道自己被拉黑了。
async function setBlock({ ownerId, targetUserId, on }) {
  if (on) {
    await sql`
      INSERT INTO pet_follow_blocks (owner_id, blocked_user_id)
      VALUES (${ownerId}::uuid, ${targetUserId}::uuid)
      ON CONFLICT DO NOTHING
    `;
    await sql`
      DELETE FROM pet_follows
      WHERE follower_id = ${targetUserId}::uuid
        AND pet_id IN (SELECT id FROM pets WHERE owner_id = ${ownerId}::uuid)
    `;
    await sql`
      DELETE FROM social_notifications
      WHERE target_owner_id = ${ownerId}::uuid
        AND actor_user_id = ${targetUserId}::uuid
        AND type = 'follow'
    `;
  } else {
    await sql`
      DELETE FROM pet_follow_blocks
      WHERE owner_id = ${ownerId}::uuid AND blocked_user_id = ${targetUserId}::uuid
    `;
  }
  return { ok: true, blocked: !!on };
}

async function socialStats(pet, viewerId) {
  const ownerId = pet && pet.ownerId;
  const { rows } = await sql`
    SELECT
      (SELECT count(*)::int FROM card_collections WHERE pet_id = ${pet.id}) AS collected,
      (SELECT count(*)::int FROM pet_follows WHERE pet_id = ${pet.id}) AS followers,
      (SELECT count(*)::int FROM pet_follows WHERE follower_id = ${ownerId || null}::uuid) AS following,
      (SELECT count(*)::int FROM pet_follows WHERE pet_id = ${pet.id} AND follower_id = ${viewerId || null}::uuid) AS is_following
  `;
  const r = rows[0] || {};
  return {
    stats: {
      collected: r.collected || 0,
      followers: r.followers || 0,
      following: r.following || 0,
    },
    relationship: {
      isFollowing: !!r.is_following,
      canFollow: !!viewerId && (!ownerId || ownerId !== viewerId) && !socialSlimOn(),
    },
  };
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    await ensureSocial(); // 官方伙伴可在首次被关注时懒创建，关系始终落真实 pet_follows。

    if (req.method === 'GET') {
      const auth = await optionalAuth(req);
      const petId = canonicalOfficialPetId(req.query.petId);
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: 'Pet not found' }, req);
      // 商家预置、还没被领走的宠物不可被关注：否则卡在店里躺几周被好奇扫过的人，
      // 会在宠物卖出后持续收到新主人家的动态。T-HANDOFF。
      if (pet.status === 'provisioned') return json(res, 404, { error: 'Pet not found' }, req);
      return json(res, 200, await socialStats(pet, auth && auth.userId), req);
    }

    if (req.method === 'POST') {
      const auth = await requireAuth(req);
      const body = await readJson(req);

      // ⚠️ 拉黑分支放在关注限流【之前】，并且用自己的一档配额：拉黑是自我保护动作，
      //   绝不能因为"今天关注点太多了"而被挡住。真被骚扰的人往往正好在短时间里操作很多次。
      if (body.action === 'block') {
        await assertRateLimit({ scope: 'pet_follow_block', subject: auth.userId, limit: 60, windowSeconds: 3600 });
        await ensureNotifySchema();
        const target = String(body.targetUserId || '').trim();
        if (!UUID_RE.test(target)) return json(res, 400, { error: '没找到这位朋友' }, req);
        if (target === String(auth.userId)) return json(res, 400, { error: '这是你自己呀' }, req);
        const r = await setBlock({ ownerId: auth.userId, targetUserId: target, on: body.on !== false });
        return json(res, 200, r, req);
      }

      // 频率限制（PRODUCT_AUDIT P1-11，此前完全没有）：关注是零成本写入，换个 deviceId 就是新匿名号，
      //   不限就能把一个人的问候页刷满。按人限，30 次/小时；超了 assertRateLimit 抛 429「请求太频繁，请稍后再试」。
      await assertRateLimit({ scope: 'pet_follow', subject: auth.userId, limit: 30, windowSeconds: 3600 });

      const petId = canonicalOfficialPetId(body.petId);
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: 'Pet not found' }, req);
      // 商家预置、还没被领走的宠物不可被关注：否则卡在店里躺几周被好奇扫过的人，
      // 会在宠物卖出后持续收到新主人家的动态。T-HANDOFF。
      if (pet.status === 'provisioned') return json(res, 404, { error: 'Pet not found' }, req);

      const canFollow = !pet.ownerId || pet.ownerId !== auth.userId;
      const following = body.following !== false;
      if (following && !canFollow) return json(res, 403, { error: '不能关注自己的宠物' }, req);
      //   新前端开着时根本看不到「关注」；这里拦的是老版本 / 绕过前端的请求。
      if (following && socialSlimOn()) return json(res, 403, { error: '现在没法关注 TA 啦', code: 'social_slim' }, req);

      // 🔒 被主人拉黑过的人：**返回 200 假成功、不落库、不提示「你被拉黑了」**。
      //   告诉对方"你被拉黑了"只会把一次静默的拒绝变成一次冲突，主人反而更不安全。
      //   界面上按钮照常变成「已关注」，但库里没有这条关系，主人也收不到任何问候。
      const blocked = following && canFollow && pet.ownerId
        ? await isBlocked(pet.ownerId, auth.userId)
        : false;

      if (blocked) {
        const payload = await socialStats(pet, auth.userId);
        payload.relationship.isFollowing = true; // 只做表面态，不碰粉丝数（那是别人名片上的真实数字）
        return json(res, 200, Object.assign({ ok: true }, payload), req);
      }

      if (canFollow && following) {
        await sql`
          INSERT INTO pet_follows (follower_id, pet_id, source)
          VALUES (${auth.userId}::uuid, ${petId}, ${body.source || 'visitor'})
          ON CONFLICT (follower_id, pet_id) DO UPDATE SET source = EXCLUDED.source
        `;
        // 「最近的问候」：给主人留一条回音。写失败绝不能让关注失败 —— 关系已经建立了，
        //   这时抛错会让用户看到「关注失败」然后反复点。官方伙伴没有主人（owner_id IS NULL），
        //   notify 内部守卫会直接跳过，不会产生"官方在关注你"这种条目。
        try {
          await notify({
            targetOwnerId: pet.ownerId,
            targetPetId: petId,
            type: 'follow',
            actorUserId: auth.userId,
          });
        } catch (e) { console.warn('[follow] 关注问候写入失败（不影响关注本身）:', e && e.message); }
      } else {
        await sql`DELETE FROM pet_follows WHERE follower_id = ${auth.userId}::uuid AND pet_id = ${petId}`;
      }

      const payload = await socialStats(pet, auth.userId);
      if (!canFollow) payload.relationship.canFollow = false;
      return json(res, 200, Object.assign({ ok: true }, payload), req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e, req); // 要传 req：不传就回落 CORS 白名单首项
  }
}
