// 管理员为订单用户查看/生成 NFC 写卡链接；不暴露宠物私密资料。
import { ensureReady } from '../../lib/init.js';
import { isAdminRequest } from '../../lib/admin-auth.js';
import { getPetById, getNfcTokenForPet, ensureNfcToken, saveNfcUrlLink, revokeNfcToken } from '../../lib/pets.js';
import { generateNfcUrlLink, nfcLinkConfig } from '../../lib/nfc-link.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' }, req);
  try {
    await ensureReady();
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (body.op !== 'revoke') return json(res, 400, { error: 'Unsupported operation' }, req);
      const petId = String(body.petId || '').trim();
      const pet = await getPetById(petId);
      const row = petId ? await getNfcTokenForPet(petId) : null;
      if (!pet || !row) return json(res, 404, { error: 'NFC token not found' }, req);
      const revoked = await revokeNfcToken(row.token, pet.ownerId);
      return json(res, 200, { ok: !!revoked, revoked: !!revoked, petId }, req);
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
    const petId = String(req.query.petId || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    const pet = await getPetById(petId);
    if (!pet) return json(res, 404, { error: 'Pet not found' }, req);
    let row = await getNfcTokenForPet(petId);
    row = row || await ensureNfcToken(petId, pet.ownerId);
    if (!row.url_link || row.url_link_env_version !== nfcLinkConfig().envVersion) {
      const generated = await generateNfcUrlLink(row.token, req);
      if (!generated.ready) return json(res, 200, Object.assign(generated, { petId, nfcToken: row.token, name: pet.name }), req);
      row = await saveNfcUrlLink(row.token, generated.urlLink, generated.envVersion);
    }
    return json(res, 200, { ready: true, petId, name: pet.name, nfcToken: row.token, urlLink: row.url_link }, req);
  } catch (e) {
    return error(res, e);
  }
}
