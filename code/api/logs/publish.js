// api/logs/publish.js — 「公开到广场」：把一条私密日记(pet_logs)转成公开动态(pet_posts)。§6.3
//   POST   { logId, agreeSensitive } → re-moderate + 图重传 post_image + 建 post + log 存 publishedPostId 回链
//   DELETE ?logId=<id>               → 设为私密：删掉已建的公开 post + 清回链
// 🔒 红线：转公开 = 重新过内容安全 + 图默认隐藏待回调 pass；含真实照片必须敏感信息单独同意(agreeSensitive)。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { ensureSocial, publishLogToFeed, unpublishLog } from '../../lib/social.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    await ensureSocial();
    const auth = await requireAuth(req);

    if (req.method === 'POST') {
      const body = await readJson(req);
      const logId = (body.logId || '').toString().trim();
      if (!logId) return json(res, 400, { error: 'logId required' }, req);
      const r = await publishLogToFeed({
        logId, ownerId: auth.userId, openid: auth.openid,
        title: body.title, agreeSensitive: body.agreeSensitive === true, req,
      });
      return json(res, 200, r, req);
    }
    if (req.method === 'DELETE') {
      const logId = (req.query && req.query.logId || '').toString().trim();
      if (!logId) return json(res, 400, { error: 'logId required' }, req);
      const r = await unpublishLog({ logId, ownerId: auth.userId });
      return json(res, 200, r, req);
    }
    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
