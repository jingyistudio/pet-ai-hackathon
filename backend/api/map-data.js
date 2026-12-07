import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { loadGeography } from '../lib/geography.js';
import { httpError } from '../lib/errors.js';

let representation;

export default function handler(req, res) {
  if (req.method !== 'GET') throw httpError(405, 'method_not_allowed', '只支持 GET');
  const map = loadGeography();
  if (map !== representation?.map) {
    const raw = Buffer.from(JSON.stringify(map));
    const digest = createHash('sha256').update(raw).digest('hex');
    representation = { map, raw, gzip: gzipSync(raw), etag: 'W/"' + digest + '"' };
  }
  const { raw, gzip, etag } = representation;
  res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'public, no-cache');
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    return res.end();
  }
  const encodings = (req.headers['accept-encoding'] || '').split(',').map(value => value.trim());
  if (encodings.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    return res.end(gzip);
  }
  return res.end(raw);
}
