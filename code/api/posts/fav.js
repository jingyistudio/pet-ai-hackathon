// api/posts/fav.js — 收藏/取消收藏动态（A-5 互动）。POST { postId, on }。
// 红线③：收藏只记关系、不发放任何奖励/积分/额度。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { ensureSocial, toggleFav } from '../../lib/social.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    await ensureSocial();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const postId = (body.postId || '').toString().trim();
    if (!postId) return json(res, 400, { error: 'postId required' }, req);
    const r = await toggleFav({ postId, userId: auth.userId, on: body.on !== false });
    return json(res, 200, Object.assign({ ok: true }, r), req);
  } catch (e) {
    return error(res, e);
  }
}
