// api/posts/comments.js — 动态评论（朋友圈式互动闭环）。
//   GET    /api/posts/comments?postId=<id>        → 评论列表
//   POST   /api/posts/comments { postId, text }   → 发评论（文本同步过审 fail-closed 才落库；无任何奖励）
//   DELETE /api/posts/comments?id=<commentId>      → 删自己的评论
import { ensureReady } from '../../lib/init.js';
import { optionalAuth, requireAuth } from '../../lib/auth.js';
import { ensureSocial, listComments, addComment, deleteOwnComment } from '../../lib/social.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    await ensureSocial();

    if (req.method === 'GET') {
      const auth = await optionalAuth(req);
      const postId = (req.query && req.query.postId || '').toString().trim();
      if (!postId) return json(res, 400, { error: 'postId required' }, req);
      const comments = await listComments({ postId, viewerId: auth && auth.userId });
      return json(res, 200, { comments }, req);
    }
    if (req.method === 'POST') {
      const auth = await requireAuth(req);
      const body = await readJson(req);
      const postId = (body.postId || '').toString().trim();
      if (!postId) return json(res, 400, { error: 'postId required' }, req);
      const comment = await addComment({ postId, userId: auth.userId, openid: auth.openid, text: body.text, req });
      return json(res, 200, { ok: true, comment }, req);
    }
    if (req.method === 'DELETE') {
      const auth = await requireAuth(req);
      const commentId = (req.query && req.query.id || '').toString().trim();
      if (!commentId) return json(res, 400, { error: 'id required' }, req);
      const ok = await deleteOwnComment({ commentId, userId: auth.userId });
      return json(res, 200, { ok }, req);
    }
    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
