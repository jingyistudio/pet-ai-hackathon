import { ensureReady } from '../../lib/init.js';
import { signToken } from '../../lib/auth.js';
import { findOrCreateUserByIdentity } from '../../lib/users.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  try {
    await ensureReady();
    const body = await readJson(req);
    const deviceId = (body.deviceId || '').trim();
    if (!deviceId) return json(res, 400, { error: 'deviceId required' });

    const userId = await findOrCreateUserByIdentity('anonymous', deviceId);
    const token = await signToken({ userId, deviceId, provider: 'anonymous' });

    return json(res, 200, { userId, token, deviceId, provider: 'anonymous' });
  } catch (e) {
    return error(res, e);
  }
}
