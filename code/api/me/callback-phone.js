// 「新功能先问你」：自愿留回访电话（2026-10-20 · 1.4.2 B；规矩见 lib/callback-phone.js 文件头）。都要登录。
// GET  /api/me/callback-phone                                → { ok, left, masked }（只给脱敏号）
// POST /api/me/callback-phone?action=consent {}               → { ok, consent }：当前这一版说明 + 同意过没有
// POST /api/me/callback-phone?action=consent { accept:true, version } → 记下同意（版本过期 409）
// POST /api/me/callback-phone { phone }                       → 用户自己填的手机号，格式对就存 → { ok, left:true, masked }
//                                                                没同意 428 consent_required（什么都不存）；格式不对 400
// POST /api/me/callback-phone?action=delete                   → 删掉 → { ok, left:false }
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { corsPreflight, error, json, readJson } from '../../lib/http.js';
import { KIND_CALLBACK, consentStatusFor, recordConsentFor } from '../../lib/consent.js';
import { callbackStatus, saveCallbackPhone, deleteCallbackPhone } from '../../lib/callback-phone.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    if (req.method === 'GET') {
      const st = await callbackStatus(auth.userId);
      return json(res, 200, { ok: true, left: st.left, masked: st.masked }, req);
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
    const action = String((req.query && req.query.action) || '');
    const body = (await readJson(req)) || {};
    if (action === 'consent') {
      if (body.accept === true) return json(res, 200, { ok: true, consent: await recordConsentFor(KIND_CALLBACK, auth.userId, body.version) }, req);
      return json(res, 200, { ok: true, consent: await consentStatusFor(KIND_CALLBACK, auth.userId) }, req);
    }
    if (action === 'delete') return json(res, 200, await deleteCallbackPhone(auth.userId), req);
    if (action) return json(res, 400, { error: 'unknown action' }, req);
    return json(res, 200, await saveCallbackPhone({ userId: auth.userId, phone: body.phone }), req);
  } catch (e) { return error(res, e, req); }
}
