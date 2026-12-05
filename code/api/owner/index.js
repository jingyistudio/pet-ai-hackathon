// /api/owner —— 主人（用户级）联系方式：GET 取 / POST 存（执行端 B · 2026-07-04）。
//   前端 owner-info 页「改即存」同步到这，换设备不丢；寄养交接卡(api/pet/boarding)读它保证号码最新。
// 🔒 仅本人可读写（resolveUser 按 openid 鉴权）；无登录态（开发预览）返回 401，前端静默降级为仅本地。
import { ensureReady } from '../../lib/init.js';
import { resolveUser } from '../../lib/auth.js';
import { getOwnerContact, saveOwnerContact } from '../../lib/owner.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    const auth = await resolveUser(req).catch(() => null);
    if (!auth || !auth.userId) return json(res, 401, { error: '未登录' }, req);

    if (req.method === 'GET') {
      const contact = await getOwnerContact(auth.userId);
      return json(res, 200, { contact: contact || null }, req);
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      const saved = await saveOwnerContact(auth.userId, body || {});
      return json(res, 200, { ok: true, contact: saved }, req);
    }
    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) { return error(res, e); }
}
