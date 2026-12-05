// GET /api/nfc/scheme?petId=<id> | ?token=<token>
// 主人端生成/读取一条可写入 NFC Tools 的永久微信 URL Link。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById, getNfcToken, ensureNfcToken, saveNfcUrlLink } from '../../lib/pets.js';
import { generateNfcUrlLink, nfcLinkConfig } from '../../lib/nfc-link.js';
import { corsPreflight, json, error } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    let petId = String(req.query.petId || '').trim();
    const requestedToken = String(req.query.token || '').trim();
    let tokenRow = requestedToken ? await getNfcToken(requestedToken) : null;
    if (requestedToken && (!tokenRow || tokenRow.owner_id !== auth.userId)) return json(res, 403, { error: 'Forbidden' }, req);
    if (!petId && tokenRow) petId = tokenRow.pet_id;
    if (!petId) return json(res, 400, { error: 'petId or token required' }, req);

    const pet = await getPetById(petId);
    if (!pet || pet.ownerId !== auth.userId) return json(res, 403, { error: 'Forbidden' }, req);
    tokenRow = tokenRow || await ensureNfcToken(petId, auth.userId);
    if (!tokenRow) return json(res, 500, { error: 'NFC token unavailable' }, req);
    const envVersion = nfcLinkConfig().envVersion;
    if (tokenRow.url_link && tokenRow.url_link_env_version === envVersion) return json(res, 200, { ready: true, urlLink: tokenRow.url_link, nfcToken: tokenRow.token, envVersion, cached: true }, req);

    const generated = await generateNfcUrlLink(tokenRow.token, req);
    if (!generated.ready) return json(res, 200, Object.assign(generated, { nfcToken: tokenRow.token }), req);
    await saveNfcUrlLink(tokenRow.token, generated.urlLink, generated.envVersion);
    return json(res, 200, Object.assign(generated, { nfcToken: tokenRow.token, cached: false }), req);
  } catch (e) {
    return error(res, e);
  }
}
