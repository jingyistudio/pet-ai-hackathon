/** Check the served competition routes against the current OpenStreetMap ways and nodes. */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { distanceM } from '../../shared/walk/playback.js';

const origin = new URL(process.argv[2] || 'http://localhost:8792');
const outputFile = process.argv[3];
const osm = 'https://api.openstreetmap.org/api/0.6';

async function readJson(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'LiuliuMapVerification/1.0 (Hangzhou competition)' },
    signal: AbortSignal.timeout(30000),
  });
  assert.ok(response.ok, response.status + ' ' + url);
  return response.json();
}

async function readElements(kind, ids) {
  const unique = [...new Set(ids)];
  const objects = new Map();
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = unique.slice(offset, offset + 100);
    const url = osm + '/' + kind + '.json?' + kind + '=' + batch.join(',');
    for (const obj of (await readJson(url)).elements) objects.set(obj.id, obj);
  }
  assert.equal(objects.size, unique.length, 'Incomplete authoritative OSM response for ' + kind);
  return objects;
}

// OSM publishes fixed-point geographic coordinates at seven decimal places.
const pointKey = ([lng, lat]) => lng.toFixed(7) + ',' + lat.toFixed(7);
const edgeKey = (a, b) => a < b ? a + '/' + b : b + '/' + a;
const [map, catalog] = await Promise.all([
  readJson(new URL('/api/map-data', origin)), readJson(new URL('/api/routes', origin)),
]);
assert.equal(map.type, 'FeatureCollection');
const routes = map.features.filter(f => f.properties.layer === 'route');
assert.ok(routes.length, 'The served map has no sourced route geometry');
assert.deepEqual(routes.map(r => r.properties.route_id).sort(), catalog.items.map(r => r.id).sort());

function wayIds(feature) {
  const ids = feature.properties.osm_way_ids;
  assert.ok(Array.isArray(ids) && ids.length > 0, 'Missing OSM way ids');
  return ids.map(id => {
    const match = /^(?:way\/)?([1-9]\d*)$/.exec(String(id));
    assert.ok(match, 'Invalid OSM way id: ' + id);
    return Number(match[1]);
  });
}
const ways = await readElements('ways', routes.flatMap(wayIds));
const nodes = await readElements('nodes', [...ways.values()].flatMap(w => w.nodes));
const audit = [];
for (const feature of routes) {
  const id = feature.properties.route_id;
  const route = catalog.items.find(r => r.id === id);
  const detail = await readJson(new URL('/api/routes/' + id, origin));
  assert.deepEqual(route.path, feature.geometry.coordinates, 'List geometry differs: ' + id);
  assert.deepEqual(detail.path, feature.geometry.coordinates, 'Detail geometry differs: ' + id);
  assert.equal(detail.path_source, 'openstreetmap');
  const allowed = new Set();
  const sourceWays = [...new Set(wayIds(feature))].map(wayId => {
    const way = ways.get(wayId);
    assert.ok(way.tags?.highway, id + ' cites a non-road OSM way: ' + wayId);
    for (const tag of feature.properties.recommendation_eligible === false ? [] : ['foot', 'dog', 'access']) {
      assert.ok(!['no', 'private'].includes(way.tags[tag]), id + ' crosses an explicitly restricted road: ' + wayId);
    }
    const coords = way.nodes.map(nodeId => {
      const node = nodes.get(nodeId);
      return pointKey([node.lon, node.lat]);
    });
    for (let i = 1; i < coords.length; i++) allowed.add(edgeKey(coords[i-1], coords[i]));
    return { id: wayId, version: way.version, highway: way.tags?.highway ?? null,
      url: 'https://www.openstreetmap.org/way/' + wayId + '/history/' + way.version };
  });
  let length = 0;
  for (let i = 1; i < detail.path.length; i++) {
    const a = detail.path[i-1], b = detail.path[i];
    assert.notEqual(pointKey(a), pointKey(b), id + ' contains a zero-length segment');
    assert.ok(allowed.has(edgeKey(pointKey(a), pointKey(b))), id + ' contains a segment absent from its cited OSM ways at vertex ' + i);
    length += distanceM(a,b);
  }
  assert.ok(Math.abs(length - detail.distance_m) <= 1, 'Wrong route length: ' + id);
  audit.push({ id, name: detail.name, distance_m: detail.distance_m, vertices: detail.path.length,
    matched_edges: detail.path.length - 1, ways: sourceWays });
}
const facts = { verified_at: new Date().toISOString(), source: osm, attribution: '© OpenStreetMap contributors',
  license: 'https://www.openstreetmap.org/copyright', feature_count: map.features.length, routes: audit };
if (outputFile) await writeFile(outputFile, JSON.stringify(facts, null, 2) + '\n', 'utf8');
console.table(audit.map(({ id, distance_m, matched_edges, ways }) => ({ id, distance_m, matched_edges, ways: ways.length })));
