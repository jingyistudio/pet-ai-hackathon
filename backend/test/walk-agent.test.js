import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../app.js';

/** @type {{ url: string, close: () => Promise<void> }} */
let server;
before(async () => { server = await startServer({ port: 0 }); });
after(async () => { await server.close(); });

const TUANZI = { name: '团子', size: 'small', age_stage: 'adult', energy: 'high', social_battery: 'low', avoid_tags: ['large_dogs', 'crowds'], mbti_type: 'INFP', voice: '我闻东西慢，你别催我哦。' };
const EVENING = '2026-12-07T19:30:00+08:00';
const AFTERNOON = '2026-12-07T16:10:00+08:00';

/** @param {Record<string, unknown>} body */
async function say(body) {
  const res = await fetch(`${server.url}/api/agent/say`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const outbound = (over = {}, profile = TUANZI) => say({ moment: 'outbound', profile, walk_distance: 'short', now: EVENING, ...over });
const mainId = (/** @type {any} */ b) => b.routes.find((r) => !r.alternate).id;

test('出门前：返回路线、出处、工具调用和选路过程，标明是规则生成', async () => {
  const { status, body } = await outbound();

  assert.equal(status, 200);
  assert.equal(body.moment, 'outbound');
  assert.equal(body.writer, 'rules');
  assert.equal(body.fallback, false);
  assert.equal(mainId(body), 'route_bailu');
  assert.deepEqual(body.tool_calls.map((t) => t.name), ['query_routes', 'query_public_data']);
  assert.ok(body.trace.length >= 3);
  assert.ok(body.routes.every((r) => r.sources.length > 0));
});

test('同样的中等距离与水边偏好，避雷项会改变玉湖是否进入候选', async () => {
  const withAvoid = await outbound({ walk_distance: 'mid', prefer_water: true });
  const noAvoid = await outbound({ walk_distance: 'mid', prefer_water: true }, { ...TUANZI, avoid_tags: [] });

  assert.equal(mainId(withAvoid.body), 'route_bailu');
  assert.ok(!withAvoid.body.routes.some(r => r.id === 'route_yuhu_shore'));
  assert.ok(noAvoid.body.routes.some(r => r.id === 'route_yuhu_shore'));
  const step = withAvoid.body.trace.find((t) => t.field === 'profile.avoid_tags' && /玉湖/.test(t.effect));
  assert.match(step.rule, /docs\/23 第 [68] 条/);
  assert.ok(noAvoid.body.notices.includes('是否允许下水以现场告示为准'));
});

test('想走远时也不会推荐携犬边界不明的遗址访客区，直接出发返回 409', async () => {
  const { body } = await outbound({ walk_distance: 'long' });
  assert.ok(body.routes.length);
  assert.ok(!body.routes.some(r => r.id === 'route_yizhi_outer'));
  assert.ok(body.trace.some(t => t.field === 'recommendation_eligible'));
  const viewOnly = await say({ moment: 'departure', profile: TUANZI, route_id: 'route_yizhi_outer', now: EVENING });
  assert.equal(viewOnly.status, 409);
  assert.equal(viewOnly.body.code, 'view_only');
});

test('老年犬自动降一档：选「远」也推中短距离', async () => {
  const { body } = await outbound({ walk_distance: 'long' }, { ...TUANZI, age_stage: 'senior', avoid_tags: [] });

  assert.notEqual(mainId(body), 'route_yizhi_outer');
  assert.ok(body.trace.some((t) => /第 11 条/.test(t.rule)));
});

test('上次评「不好」的路线不再推荐', async () => {
  const { body } = await outbound({ preferences: { avoid_route_ids: ['route_bailu'] } }, { ...TUANZI, avoid_tags: [] });

  assert.notEqual(mainId(body), 'route_bailu');
});

test('全被排除时保留空结果，仍展示可查的公共资料', async () => {
  const { body } = await outbound({ preferences: { avoid_route_ids: ['route_bailu', 'route_yizhi_outer', 'route_yuhu_shore', 'route_yuniaoji'] } });
  assert.deepEqual(body.routes, []);
  assert.ok(body.facts.some(f => f.kind === 'clinic'));
});

test('一条数据支持提醒：犬伤门诊提醒用的是余杭公开名单里良渚的真实记录，带出处', async () => {
  const { body } = await outbound();
  const clinic = body.facts.find((f) => f.kind === 'clinic');

  assert.match(clinic.text, /良渚街道社区卫生服务中心/);
  assert.match(clinic.text, /玉琮路151号/);
  assert.equal(new URL(clinic.sources[0].url).hostname, 'wsjkw.hangzhou.gov.cn');
  assert.equal(body.evidence.clinic.matched, 2);
  assert.ok(!clinic.simulated);
});

test('出户时段提醒只在 7:00–19:00 出现，依据是规定条文', async () => {
  const day = await outbound({ now: AFTERNOON });
  const night = await outbound({ now: EVENING });

  const rule = day.body.facts.find((f) => f.kind === 'rule');
  assert.match(rule.text, /16:10/);
  assert.equal(rule.sources[0].type, 'regulation');
  assert.equal(night.body.facts.find((f) => f.kind === 'rule'), undefined);
});

test('出发时：事件卡按米数排序，门诊卡是真实数据，社交卡标模拟', async () => {
  const { status, body } = await say({ moment: 'departure', profile: TUANZI, route_id: 'route_bailu', now: AFTERNOON });

  assert.equal(status, 200);
  const at = body.cards.map((c) => c.trigger_at_m);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.equal(body.cards[0].kind, 'time_reminder');
  const clinic = body.cards.find((c) => c.kind === 'clinic_nearby');
  assert.ok(clinic && !clinic.simulated && clinic.sources.length);
  assert.ok(body.cards.filter((c) => c.kind === 'same_route').every((c) => c.simulated === true));
});

test('遛后：战报带本次遛狗记录做出处', async () => {
  const walk = { id: 'walk_9', route_id: 'route_bailu', route_name: '白鹭公园周边短线', duration_min: 20, distance_m: 1200, simulated: true };
  const { body } = await say({ moment: 'after', profile: TUANZI, walk, seen_card_ids: ['card_1', 'card_2'] });

  assert.match(body.report.text, /2 件事/);
  assert.deepEqual(body.sources[0], { type: 'walk_record', name: '本机遛狗记录：白鹭公园周边短线', record_id: 'walk_9' });
  assert.equal(body.simulated, true);
});

test('请求不合法时返回 400 invalid_request，不退回 mock', async () => {
  const noProfile = await say({ moment: 'outbound', walk_distance: 'short' });
  const badMoment = await say({ moment: 'later', profile: TUANZI });
  const badDistance = await outbound({ walk_distance: 'far' });

  for (const r of [noProfile, badMoment, badDistance]) {
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid_request');
  }
});

test('GET /api/routes/:id 返回坐标、不带 sample；不存在的返回 404', async () => {
  const ok = await fetch(`${server.url}/api/routes/route_yuhu_shore`);
  const missing = await fetch(`${server.url}/api/routes/route_nowhere`);

  assert.equal(ok.status, 200);
  const route = await ok.json();
  assert.equal(route.id, 'route_yuhu_shore');
  assert.equal(route.sample, undefined);
  assert.equal(route.traits, undefined);
  assert.ok(route.path.length > 2);
  assert.equal(missing.status, 404);
});
