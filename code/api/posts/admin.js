//   GET  /api/posts/admin?view=reports|pending → 被举报的帖 / 图审未过的帖
//   POST /api/posts/admin { postId, op }       → op: hide(下架) / restore(恢复) / dismiss(举报不成立，可带 scope:'post' 只关帖子本身的举报)
//                                                    / approve_images(人工复核放行该帖配图：兜 review/误杀/回调没配的死局；不放行 risky)
//   POST /api/posts/admin { commentId, op:'remove_comment' } → 删一条被举报的评论并关掉它的举报（2026-09-19）
//   POST /api/posts/admin { petId, op:'resolve_pet' }        → 「举报 TA」（举报一个人）处理完（2026-09-19）
//
//   · 管理员 openid 白名单：env ADMIN_OPENIDS（逗号分隔），callContainer 注入的 x-wx-openid 命中即放行。
//   · 管理口令：请求头 X-Admin-Key == env ADMIN_KEY（给测试/网页后台用）。
import { ensureReady } from '../../lib/init.js';
import { getWxOpenid } from '../../lib/auth.js';
import { ensureSocial, adminList, adminAct, moderationReady, ADMIN_OPS } from '../../lib/social.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { isAdminRequest } from '../../lib/admin-auth.js';

// 🔴 2026-08-27：这里原来自己抄了一份和 lib/admin-auth.js 一模一样的判断，于是那边加的
//   来源闸这里没有——公网 `curl -H 'x-wx-openid: <管理员的>'` 照样是管理员（审计 P0-2）。
//   改成直接用唯一事实来源，别再抄第三份。
const isAdmin = (req) => isAdminRequest(req);

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    if (!isAdmin(req)) return json(res, 403, { error: '无权限' }, req);
    await ensureReady();
    await ensureSocial();

    if (req.method === 'GET') {
      const view = (req.query && req.query.view) === 'pending' ? 'pending' : 'reports';
      const data = await adminList({ view });
      // secReady：内容安全 API 是否已配通。false=检测会 skipped 直接放行(危险，提审前必须配)。
      data.secReady = moderationReady();
      // ops：这个后端认得哪些处理动作。新版后台页据此决定显不显示「删这条评论」「处理完了」——
      //   后端还没部署到这一版时这两颗按钮不出现，而不是点了报「处理失败」（2026-09-19）。
      data.ops = ADMIN_OPS;
      return json(res, 200, data, req);
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      const postId = (body.postId || '').toString().trim();
      const op = (body.op || '').toString().trim();
      if (!op) return json(res, 400, { error: 'op required' }, req);
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      let r;
      if (op === 'remove_comment') {
        const commentId = (body.commentId || '').toString().trim();
        if (!UUID_RE.test(commentId)) return json(res, 400, { error: 'commentId required' }, req);
        r = await adminAct({ op, commentId });
      } else if (op === 'resolve_pet') {
        const petId = (body.petId || '').toString().trim();
        if (!petId) return json(res, 400, { error: 'petId required' }, req);
        r = await adminAct({ op, petId });
      } else {
        if (!postId) return json(res, 400, { error: 'postId and op required' }, req);
        r = await adminAct({ postId, op, scope: (body.scope || '').toString().trim() });
      }
      return json(res, 200, Object.assign({ ok: true }, r), req);
    }
    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
