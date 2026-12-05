// POST /api/pet/sighting { petId, tag | nfcToken, latitude, longitude, name, address }
//   回 { ok:true }——不回任何主人的信息。规矩见 lib/pet-sighting.js 文件头。
// GET  /api/pet/sighting?petId=   主人看最近几条（只主人）：{ items:[{id, latitude, longitude, name, address, at}], retainDays }
// POST /api/pet/sighting?action=consent {}                  发位置之前的「单独同意」：当前文案 + 同意过没有（2026-10-20，和收货地址同一个做法）
// POST /api/pet/sighting?action=consent { accept:true, version } 记下同意（版本过期 409）；没同意就发位置 → 428 consent_required
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { corsPreflight, error, json, readJson } from '../../lib/http.js';
import { createSighting, listSightingsForOwner, RETAIN_DAYS } from '../../lib/pet-sighting.js';
import { maybePushSightingWeChat } from '../../lib/tag-scan-echo.js';
import { KIND_SIGHTING, consentStatusFor, recordConsentFor } from '../../lib/consent.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    if (req.method === 'GET') {
      const petId = String((req.query && req.query.petId) || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const items = await listSightingsForOwner(petId, auth.userId);
      return json(res, 200, { items, retainDays: RETAIN_DAYS }, req);
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
    const body = await readJson(req);
    if (String((req.query && req.query.action) || '') === 'consent') {
      if (body && body.accept === true) return json(res, 200, { ok: true, consent: await recordConsentFor(KIND_SIGHTING, auth.userId, body.version) }, req);
      return json(res, 200, { ok: true, consent: await consentStatusFor(KIND_SIGHTING, auth.userId) }, req);
    }
    const r = await createSighting({
      petId: body && body.petId, reporterId: auth.userId,
      tagId: body && body.tag, nfcToken: body && body.nfcToken,
      latitude: body && body.latitude, longitude: body && body.longitude,
      name: body && body.name, address: body && body.address,
    });
    // 微信推送：best-effort，推不出去不影响「已告诉主人」（问候页那条已经记了）
    try { await maybePushSightingWeChat(r.ownerId, String(body.petId || ''), r.placeName, req); } catch (e) { /* 只站内 */ }
    return json(res, 200, { ok: true }, req);
  } catch (e) { return error(res, e, req); }
}
