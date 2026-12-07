import { readFileSync } from 'node:fs';
import { json } from '../lib/http.js';
import { httpError } from '../lib/errors.js';

const places = new URL('../../data/weekend-places.json', import.meta.url);

export default function handler(req, res) {
  if (req.method !== 'GET') throw httpError(405, 'method_not_allowed', '只支持 GET');
  return json(res, 200, JSON.parse(readFileSync(places, 'utf8')), req);
}
