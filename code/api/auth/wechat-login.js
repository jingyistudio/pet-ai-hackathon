import { ensureReady } from '../../lib/init.js';
import { signToken } from '../../lib/auth.js';
import { findOrCreateUserByIdentity } from '../../lib/users.js';
import { mergeAnonymousFromRequest } from '../../lib/merge.js';
import { code2Session } from '../../lib/wechat.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  try {
    await ensureReady();
    const body = await readJson(req);
    const code = (body.code || '').trim();
    if (!code) return json(res, 400, { error: 'code required' });

    const wx = await code2Session(code);
    const userId = await findOrCreateUserByIdentity('wechat', wx.openid);
    await mergeAnonymousFromRequest(req, userId);
    const token = await signToken({ userId, openid: wx.openid, provider: 'wechat' });

    return json(res, 200, {
      userId,
      token,
      openid: wx.openid,
      unionid: wx.unionid,
      provider: 'wechat',
    });
  } catch (e) {
    return error(res, e);
  }
}
