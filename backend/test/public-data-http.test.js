import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../app.js';
import { geometryVersion, pathLengthMetres } from '../lib/geography.js';

let server;
before(async () => { server = await startServer({ port: 0 }); });
after(async () => { await server.close(); });

test('公开接口只返回来源记录和聚合结果，并区分目录总量、样本与正式名单', async () => {
  const response = await fetch(server.url + '/api/public-data');
  assert.equal(response.status, 200);
  const { datasets, route_candidates: candidates } = await response.json();
  assert.equal(new Set(candidates.map(c => c.id)).size, candidates.length);
  assert.equal(candidates.length, 8);
  assert.equal(candidates.filter(c => c.status === 'linked_reference' && c.source_url).length, 5);
  assert.ok(candidates.some(c => c.status === 'missing_reference' && c.source_url === null));
  assert.equal(datasets.length, 4);
  for (const d of datasets) {
    assert.ok(d.record_count > 0 && d.record_count <= d.catalog_total);
    assert.ok(d.rows.length && d.rows.every(r => typeof r.label === 'string' && typeof r.value === 'string'));
    assert.match(d.fetched_at, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(d.source.url.startsWith('https://'));
  }
  const official = datasets.find(d => d.id === 'yuhang_clinics');
  assert.equal(official.scope, 'published_list');
  assert.equal(official.record_count, 11);
  assert.equal(official.catalog_total, 74);
  const visitor = datasets.find(d => d.id === 'liangzhu_visitors');
  assert.equal(visitor.scope, 'platform_preview');
  assert.equal(visitor.record_count, 4);
  assert.ok(visitor.rows.some(r => r.label === '21:00' && r.value.includes('18 人')));
  const dogs = datasets.find(d => d.id === 'qiantang_dog_events');
  assert.equal(dogs.record_count, 4);
  assert.deepEqual(dogs.rows, [{ label: '市容环卫 · 犬类管理', value: '4 条样例记录' }]);
  assert.doesNotMatch(JSON.stringify(dogs), /上报人|事件地址|事件描述|所属社区/);
});

test('服务的真实底图、路线列表和详情使用相同来源及几何版本；远行去处附出处', async () => {
  const response = await fetch(server.url + '/api/map-data');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /application\/geo\+json/);
  const map = await response.json();
  assert.equal(map.type, 'FeatureCollection');
  assert.match(map.source.attribution, /OpenStreetMap/i);
  assert.ok(map.source.fetched_at);
  const revalidate = await fetch(server.url + '/api/map-data', {headers:{'If-None-Match':response.headers.get('ETag')}});
  assert.equal(revalidate.status, 304);
  const lines = map.features.filter(f => f.properties.layer === 'route');
  const { items: routes } = await (await fetch(server.url + '/api/routes')).json();
  assert.ok(routes.length >= 2);
  assert.deepEqual(routes.map(r => r.id).sort(), lines.map(f => f.properties.route_id).sort());
  for (const route of routes) {
    const detail = await (await fetch(server.url + '/api/routes/' + route.id)).json();
    const line = lines.find(f => f.properties.route_id === route.id);
    assert.deepEqual(route, detail);
    assert.deepEqual(route.path, line.geometry.coordinates);
    assert.deepEqual(route.osm_way_ids, line.properties.osm_way_ids);
    assert.equal(route.geometry_version, geometryVersion(route.path));
    assert.equal(line.properties.geometry_version, route.geometry_version);
    assert.equal(route.distance_m, pathLengthMetres(route.path));
    assert.equal(route.duration_min, Math.max(1, Math.round(route.distance_m / 60)));
    assert.equal(route.path_source, 'openstreetmap');
    assert.equal(route.field_verified, false);
    assert.equal(route.recommendation_eligible, line.properties.recommendation_eligible);
  }
  const unavailable = await fetch(server.url + '/api/routes/route_yuniaoji');
  assert.equal(unavailable.status, 404);
  const { items: trips } = await (await fetch(server.url + '/api/trips')).json();
  assert.ok(trips.length > 0);
  assert.ok(trips.every(t => !t.sample && t.sources[0].url.startsWith('https://') && t.sources[0].date));
});
