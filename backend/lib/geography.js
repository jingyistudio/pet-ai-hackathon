import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { httpError } from './errors.js';
import { distanceM } from '../../shared/walk/playback.js';

const FILE = new URL('../../data/geography/liangzhu.geojson', import.meta.url);
let snapshot;
let lastRevision;

// A content revision keeps old walks and model responses tied to their original geometry.
export function geometryVersion(coordinates) {
  return createHash('sha256').update(JSON.stringify(coordinates)).digest('hex').slice(0, 12);
}

export function loadGeography() {
  try {
    const { mtimeMs, size } = statSync(FILE);
    const revision = mtimeMs + '/' + size;
    if (snapshot && revision === lastRevision) return snapshot;
    const data = JSON.parse(readFileSync(FILE, 'utf8'));
    if (data.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.source?.attribution || !data.source?.fetched_at) {
      throw new Error('Incomplete map dataset');
    }
    const routeIds = new Set();
    for (const feature of data.features) {
      if (feature.properties.layer !== 'route') continue;
      const { geometry, properties } = feature;
      if (geometry.type !== 'LineString' || geometry.coordinates.length < 2 || !properties.osm_way_ids?.length ||
          !properties.name || !properties.route_id || routeIds.has(properties.route_id)) {
        throw new Error('Route missing source geometry');
      }
      routeIds.add(properties.route_id);
      properties.geometry_version = geometryVersion(geometry.coordinates);
    }
    snapshot = data;
    lastRevision = revision;
    return snapshot;
  } catch {
    throw httpError(503, 'map_unavailable', '尚未取得可用的地理数据。');
  }
}

// Great-circle distance along the source polyline, in metres (WGS84 lon/lat).
export function pathLengthMetres(coordinates) {
  let metres = 0;
  for (let i = 1; i < coordinates.length; i++) {
    metres += distanceM(coordinates[i - 1], coordinates[i]);
  }
  return Math.round(metres);
}
