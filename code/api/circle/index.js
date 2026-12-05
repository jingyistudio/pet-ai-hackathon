// GET /api/circle → { member:boolean, via:'invite'|'legacy'|null }。整个 App 的门用它判"放不放这个人进来"。
//   member = 被邀请过 或 已有宠物(存量豁免)（判定唯一出处 lib/circle.js）。🔴 兑码不开门（方案A：码=门内福利）。
//   前端仅当 /api/config inviteOnly=true 时才拿它拦人；开关默认关 = 门不露面。
// 🔴 与 lib/quota.js 生成额度完全无关：本门只管"能不能进"，不碰任何次数。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getCircleStatus } from '../../lib/circle.js';
import { corsPreflight, json, error } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const st = await getCircleStatus(auth.userId);
    return json(res, 200, st, req);
  } catch (e) { return error(res, e); }
}
