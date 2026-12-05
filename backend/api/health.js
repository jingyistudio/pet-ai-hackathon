import { json, error } from '../lib/http.js';
import { httpError } from '../lib/errors.js';
import { demoUserId } from '../lib/auth.js';

/**
 * 健康检查：确认后端活着，并回显当前演示用户。
 * @param {import('node:http').IncomingMessage} req
 * @param {any} res 已经过 decorateRes
 * @returns {void}
 */
export default function handler(req, res) {
  if (req.method !== 'GET') return error(res, httpError(405, 'method_not_allowed', '只支持 GET'), req);
  return json(res, 200, { status: 'ok', service: 'walk-agent-backend', user: demoUserId(req), ts: Date.now() }, req);
}
