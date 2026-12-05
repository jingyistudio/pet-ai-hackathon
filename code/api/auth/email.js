import { EMAIL_AUTH_ACTIONS } from '../../lib/email-auth-handlers.js';
import { corsPreflight, json, error } from '../../lib/http.js';

function getEmailAction(req) {
  const action = req.query?.action;
  if (action) return Array.isArray(action) ? action[0] : action;
  const url = req.url || '';
  const m = url.match(/\/api\/auth\/email\/([^/?]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  const action = getEmailAction(req);
  const fn = action && EMAIL_AUTH_ACTIONS[action];
  if (!fn) return json(res, 404, { error: 'Unknown email auth action', action: action || null });

  try {
    return await fn(req, res);
  } catch (e) {
    return error(res, e);
  }
}
