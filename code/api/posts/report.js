// api/posts/report.js — 举报（A-5）。
//   GET  → 返回可选举报原因列表（前端 actionSheet 用）。
//   POST { postId, reason, detail }                  → 举报一条动态（进后台待人工处理）
//   POST { targetType:'pet', petId, reason, detail }  → 举报一个人（T-ECHO 第一刀）
//
// 为什么多出「举报一个人」：第一刀开始把「谁关注了我 / 谁给我点了心心」露出来，骚扰就可能
//   不落在任何一条具体内容上（对方一条动态都没发）。复用同一张 post_reports 与同一个后台队列。
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { ensureSocial, reportPost, reportPetOwner, REPORT_REASONS } from '../../lib/social.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    await ensureSocial();

    if (req.method === 'GET') {
      return json(res, 200, { reasons: REPORT_REASONS }, req);
    }
    if (req.method === 'POST') {
      const auth = await optionalAuth(req); // 匿名也可举报，登录则记举报人
      const body = await readJson(req);

      // 举报一个人（不是举报某条内容）：走 pets 校验，post_id 落空 + target_type='pet'。
      if (body.targetType === 'pet') {
        const petId = (body.petId || '').toString().trim();
        if (!petId) return json(res, 400, { error: '请选择要举报的对象' }, req);
        const r = await reportPetOwner({
          petId,
          reporterId: auth && auth.userId,
          reason: body.reason,
          detail: body.detail,
        });
        return json(res, 200, Object.assign({ ok: true }, r), req);
      }

      const postId = (body.postId || '').toString().trim();
      if (!postId) return json(res, 400, { error: 'postId required' }, req);
      const r = await reportPost({
        postId,
        reporterId: auth && auth.userId,
        reason: body.reason,
        detail: body.detail,
        commentId: body.commentId, // 可选：带上=举报该帖下的某条评论（2026-08-06）
      });
      return json(res, 200, Object.assign({ ok: true }, r), req);
    }
    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e, req); // 要传 req：不传就回落 CORS 白名单首项
  }
}
