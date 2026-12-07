import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bboxToGcj02, wgs84ToGcj02 } from '../walk/gcj02.js';
import { acceptFix, pathLength, routeCoverage, simplifyTrack, TRACK_RULES } from '../walk/track.js';

test('WGS84 转 GCJ-02：杭州偏东约 0.0045°、偏南约 0.0025°；境外坐标不变', () => {
  const [lng, lat] = wgs84ToGcj02([120.02, 30.36]);
  assert.ok(lng - 120.02 > 0.004 && lng - 120.02 < 0.0055, `经度偏移 ${lng - 120.02}`);
  assert.ok(30.36 - lat > 0.0015 && 30.36 - lat < 0.003, `纬度偏移 ${30.36 - lat}`);
  assert.deepEqual(wgs84ToGcj02([-0.12, 51.5]), [-0.12, 51.5]);
});

test('团队 OSM 的白鹭公园区域换成高德坐标后，包含高德返回的「白鹭公园」位置', () => {
  // 区域来自 data/geography/liangzhu.geojson（WGS84）；点位是 12-07 高德地点检索返回值（GCJ-02）
  const [w, s, e, n] = bboxToGcj02([120.0187, 30.3611, 120.027, 30.3665]);
  const poi = [120.027641, 30.361799];
  assert.ok(poi[0] >= w && poi[0] <= e && poi[1] >= s && poi[1] <= n);
});

const at = (lng, lat, t, acc = 8) => ({ lng, lat, t, acc });

test('定位点过滤：精度差、原地不动、瞬间跳点都不记', () => {
  const first = at(120.02, 30.36, 0);
  assert.equal(acceptFix(undefined, first).reason, 'ok');
  assert.equal(acceptFix(first, at(120.0201, 30.36, 5000, 80)).reason, 'inaccurate');
  assert.equal(acceptFix(first, at(120.02001, 30.36, 5000)).reason, 'still');
  assert.equal(acceptFix(first, at(120.03, 30.36, 5000)).reason, 'jump');
  assert.equal(acceptFix(first, at(120.0002, 30.36, 5000)).reason, 'jump');
  assert.equal(acceptFix(first, at(120.0001, 30.36, 5000)).accept, false);
  assert.equal(acceptFix(first, at(120.02012, 30.36, 10000)).reason, 'ok');
  assert.equal(acceptFix(first, at(Number.NaN, 30.36, 10000)).reason, 'invalid');
});

test('轨迹精简：相邻点至少隔 5 米，点数有上限，首尾保留', () => {
  const dense = Array.from({ length: 2000 }, (_, i) => [120 + i * 0.00002, 30.36]);
  const kept = simplifyTrack(dense);
  assert.ok(kept.length <= TRACK_RULES.maxPoints);
  assert.deepEqual(kept[0], dense[0]);
  assert.deepEqual(kept.at(-1), dense.at(-1));
  assert.ok(Math.abs(pathLength(kept) - pathLength(dense)) / pathLength(dense) < 0.01);
});

test('覆盖率：沿步道走完接近 1，只走一半约 0.5，走别的路接近 0', () => {
  const route = [[120.02, 30.36], [120.025, 30.36]];
  const along = [[120.02, 30.36001], [120.0225, 30.36002], [120.025, 30.36001]];
  const half = [[120.02, 30.36001], [120.0225, 30.36002]];
  const elsewhere = [[120.02, 30.365], [120.025, 30.365]];
  assert.ok(routeCoverage(along, route) > 0.95);
  assert.ok(Math.abs(routeCoverage(half, route) - 0.5) < 0.08);
  assert.equal(routeCoverage(elsewhere, route), 0);
  assert.equal(routeCoverage([[120.02, 30.36]], route), 0);
});

test('开头第一个点漂了：连续 3 个吻合的真实点会换掉它，不凭空多出一段', async () => {
  const { emptyTrack, pushFix } = await import('../walk/track.js');
  let s = emptyTrack();
  s = pushFix(s, at(120.02, 30.36, 0));               // 漂移点，离真实位置约 450 米
  const real = [0, 1, 2, 3, 4, 5].map((i) => at(120.0245 + i * 0.00005, 30.3605, 1000 + i * 1000));
  for (const f of real) s = pushFix(s, f);
  assert.equal(s.points[0].lng, real[0].lng, '锚点换成了真实位置');
  const length = pathLength(s.points.map((p) => [p.lng, p.lat]));
  assert.ok(length < 40, `轨迹长度 ${length} 米，不含漂移段`);
});

test('中途偶尔一个跳点被丢掉，不影响后面的点', async () => {
  const { emptyTrack, pushFix } = await import('../walk/track.js');
  let s = emptyTrack();
  for (let i = 0; i < 6; i += 1) s = pushFix(s, at(120.02 + i * 0.00005, 30.36, i * 1000));
  s = pushFix(s, at(120.05, 30.36, 6000));             // 单个跳点
  s = pushFix(s, at(120.02035, 30.36, 7000));
  assert.equal(s.points.length, 7);
  assert.equal(s.skipped, 1);
});
