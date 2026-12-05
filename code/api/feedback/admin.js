//   GET  ?view=open|done|all&before=<游标> → 反馈列表 + 未处理条数
//   GET  ?view=count                      → 只回未处理条数（管理后台入口上那个小红点）
//   POST { id, op }                       → op: read(看过了) / done(处理完了) / reopen(退回未处理)
//
// 鉴权走 lib/admin-auth.js（ADMIN_OPENIDS 白名单 或 X-Admin-Key == env ADMIN_KEY），
// 与订单 / 内容审核 / 运营看板后台同一套。两者都没配 → 一律 403（绝不默认放开）。
import { ensureReady } from '../../lib/init.js';
import { isAdminRequest } from '../../lib/admin-auth.js';
import { listFeedback, countNewFeedback, actFeedback } from '../../lib/feedback.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' }, req);
    await ensureReady();

    if (req.method === 'GET') {
      const q = req.query || {};
      if (q.view === 'count') return json(res, 200, { newCount: await countNewFeedback() }, req);
      const data = await listFeedback({ view: q.view, before: q.before });
      return json(res, 200, data, req);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const id = (body.id || '').toString().trim();
      const op = (body.op || '').toString().trim();
      if (!id || !op) return json(res, 400, { error: 'id and op required' }, req);
      const r = await actFeedback(id, op);
      return json(res, 200, Object.assign({ ok: true }, r), req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e, req);
  }
}
