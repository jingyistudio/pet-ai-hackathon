// api/posts/detail.js — 单条动态详情（帖子详情页）。GET /api/posts/detail?id=<postId>。
// 只回可展示的帖（作者本人可看自己审核中的）。
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { ensureSocial, getPost } from '../../lib/social.js';
import { corsPreflight, json, error } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    await ensureSocial();
    const auth = await optionalAuth(req);
    const postId = (req.query && req.query.id || '').toString().trim();
    if (!postId) return json(res, 400, { error: 'id required' }, req);
    const post = await getPost({ postId, viewerId: auth && auth.userId });
    if (!post) return json(res, 404, { error: '内容不存在或已下架' }, req);
    return json(res, 200, { post }, req);
  } catch (e) {
    return error(res, e);
  }
}
