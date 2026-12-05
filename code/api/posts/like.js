// api/posts/like.js — 给动态点赞/取消赞（A-5 互动）。POST { postId, on }。
// 红线③：赞只记关系、不发放任何奖励/积分/额度。
//
// T-ECHO 第一刀补两件：
//   · 频率限制 120 次/小时（此前零限流，换个 deviceId 就是新匿名号，能把别人的问候页刷满）；
//   · 点赞成功后给作者留一条「最近的问候」。写失败绝不能让点赞失败。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { ensureSocial, toggleLike } from '../../lib/social.js';
import { notify } from '../../lib/social-notify.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    await ensureSocial();
    const auth = await requireAuth(req);
    // 按人限。阈值比关注宽（正常翻广场一路点下去很容易几十个），超了抛 429「请求太频繁，请稍后再试」。
    await assertRateLimit({ scope: 'post_like', subject: auth.userId, limit: 120, windowSeconds: 3600 });
    const body = await readJson(req);
    const postId = (body.postId || '').toString().trim();
    if (!postId) return json(res, 400, { error: 'postId required' }, req);
    const on = body.on !== false;
    const r = await toggleLike({ postId, userId: auth.userId, on });

    if (on) {
      // 作者给自己的帖点赞的行【真实存在】，所以这里显式排掉（notify 内部也有同一道守卫，
      //   两处都留着：写入层守卫是唯一事实来源，这里省一次没必要的查询）。
      try {
        const { rows } = await sql`
          SELECT id, pet_id, owner_id FROM pet_posts WHERE id = ${postId}::uuid LIMIT 1
        `;
        const post = rows[0];
        if (post && post.owner_id && String(post.owner_id) !== String(auth.userId)) {
          await notify({
            targetOwnerId: post.owner_id,
            targetPetId: post.pet_id,
            type: 'like',
            actorUserId: auth.userId,
            subjectId: String(post.id), // 用库里回来的 id（恒小写），别用客户端传的原串
          });
        }
      } catch (e) { console.warn('[like] 心心问候写入失败（不影响点赞本身）:', e && e.message); }
    }

    return json(res, 200, Object.assign({ ok: true }, r), req);
  } catch (e) {
    return error(res, e, req); // 要传 req：不传就回落 CORS 白名单首项
  }
}
