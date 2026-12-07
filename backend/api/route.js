/**
 * GET /api/routes and GET /api/routes/:id share the published OSM geometry with /api/map-data.
 */
import { json } from '../lib/http.js';
import { httpError } from '../lib/errors.js';
import { loadCatalog, publicRoute } from '../lib/walk-agent/catalog.js';

const ROUTE_ID = /^route_[a-z_]{1,40}$/;

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {any} res 已经过 decorateRes
 */
export default function handler(req, res) {
  if (req.method !== 'GET') throw httpError(405, 'method_not_allowed', '只支持 GET');
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (pathname === '/api/routes') return json(res, 200, { items: loadCatalog().map(publicRoute) }, req);
  const id = pathname.slice('/api/routes/'.length);
  if (!ROUTE_ID.test(id)) throw httpError(400, 'invalid_request', '路线编号不合法');
  const route = loadCatalog().find((r) => r.id === id);
  if (!route) throw httpError(404, 'not_found', `没有这条路线：${id}`);
  return json(res, 200, publicRoute(route), req);
}
