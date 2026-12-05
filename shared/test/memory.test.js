import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMemoryRepo, computePreferences, STORAGE_KEYS } from '../memory/repo.js';
import { validateProfile, defaultVoice } from '../memory/profile.js';
import { toBeijingIso, hourOf } from '../memory/time.js';

/** 内存版存储：和 platform.storage 同接口，值按 JSON 存取。 */
function memoryStorage() {
  const map = new Map();
  return {
    map,
    get: (k) => (map.has(k) ? JSON.parse(map.get(k)) : null),
    set: (k, v) => map.set(k, JSON.stringify(v)),
    remove: (k) => map.delete(k),
  };
}

const demo = JSON.parse(await readFile(new URL('../../mock/demo-memory.json', import.meta.url), 'utf8'));
const fixedNow = () => new Date('2026-12-06T11:02:00Z'); // 北京时间 19:02

test('档案存了再读一样；读到坏数据按没有档案处理', () => {
  const storage = memoryStorage();
  const repo = createMemoryRepo(storage);
  assert.equal(repo.getProfile(), null);
  const saved = repo.saveProfile({ ...demo.profile, name: '  团子 ' });
  assert.equal(saved.name, '团子');
  assert.deepEqual(createMemoryRepo(storage).getProfile(), saved);
  storage.set(STORAGE_KEYS.profile, { name: '坏的' });
  assert.equal(repo.getProfile(), null);
});

test('档案字段不合法时报出是哪个字段', () => {
  const result = validateProfile({ ...demo.profile, size: 'huge', avoid_tags: ['cats'], mbti_type: 'ISFP' });
  assert.equal(result.ok, false);
  const text = result.ok ? '' : result.errors.join('\n');
  assert.match(text, /size/);
  assert.match(text, /avoid_tags/);
  assert.match(text, /mbti_type/);
  assert.throws(() => createMemoryRepo(memoryStorage()).saveProfile({}), TypeError);
});

test('避雷标签去重并按固定顺序存', () => {
  const result = validateProfile({ ...demo.profile, avoid_tags: ['crowds', 'large_dogs', 'crowds'] });
  assert.ok(result.ok);
  assert.deepEqual(result.ok && result.profile.avoid_tags, ['large_dogs', 'crowds']);
});

test('默认小号一句话按社交电量给', () => {
  assert.equal(defaultVoice('low'), demo.profile.voice);
  assert.notEqual(defaultVoice('high'), defaultVoice('mid'));
});

test('载入演示数据：6 条记录全部带 simulated，偏好和 demo-memory.json 手算一致', () => {
  const repo = createMemoryRepo(memoryStorage());
  const { walks } = repo.loadDemo({ ...demo, walks: demo.walks.map(({ simulated, ...w }) => w) });
  assert.equal(walks.length, 6);
  assert.ok(walks.every((w) => w.simulated === true));
  assert.deepEqual(repo.preferences(), demo.preferences);
});

test('最近记录新的在前，默认最多 20 条', () => {
  const repo = createMemoryRepo(memoryStorage());
  repo.loadDemo(demo);
  assert.deepEqual(repo.listWalks({ limit: 2 }).map((w) => w.id), ['walk_006', 'walk_005']);
  for (let i = 0; i < 25; i++) {
    repo.saveWalk({ route_id: 'route_bailu', route_name: '白鹭', duration_min: 20, distance_m: 1200, started_at: `2026-12-07T19:${String(i).padStart(2, '0')}:00+08:00` });
  }
  assert.equal(repo.listWalks().length, 20);
});

test('存一次遛狗：自动生成 walk_ 编号、北京时间、未评分；编号不重复', () => {
  const repo = createMemoryRepo(memoryStorage(), { now: fixedNow, random: () => 0 });
  const a = repo.saveWalk({ route_id: 'route_bailu', route_name: '白鹭公园周边短线', duration_min: 24, distance_m: 1250, simulated: true });
  const b = repo.saveWalk({ route_id: 'route_bailu', route_name: '白鹭公园周边短线', duration_min: 24, distance_m: 1250 });
  assert.match(a.id, /^walk_/);
  assert.notEqual(a.id, b.id);
  assert.equal(a.started_at, '2026-12-06T19:02:00+08:00');
  assert.equal(a.rating, null);
  assert.deepEqual(repo.getWalk(a.id), a);
  assert.throws(() => repo.saveWalk({ route_id: 'x' }), TypeError);
});

test('评分后偏好跟着变；改评分会去掉旧的一句话', () => {
  const repo = createMemoryRepo(memoryStorage(), { now: fixedNow });
  repo.loadDemo(demo);
  const walk = repo.saveWalk({ route_id: 'route_yuhu_shore', route_name: '玉湖公园湖岸', duration_min: 30, distance_m: 2000, simulated: true });
  const rated = repo.rateWalk(walk.id, 'good', '  这次狗少  ');
  assert.equal(rated.note, '这次狗少');
  assert.ok(repo.preferences().liked_route_ids.includes('route_yuhu_shore'));
  assert.ok(!repo.preferences().avoid_route_ids.includes('route_yuhu_shore'));
  assert.equal(repo.rateWalk(walk.id, 'bad').note, undefined);
  assert.throws(() => repo.rateWalk('walk_nope', 'good'), RangeError);
  assert.throws(() => repo.rateWalk(walk.id, 'ok'), TypeError);
});

test('没有记录时偏好为空', () => {
  assert.deepEqual(computePreferences([]), { usual_time_slot: null, liked_route_ids: [], avoid_route_ids: [] });
});

test('同路提醒默认关闭；clear 清空全部', () => {
  const storage = memoryStorage();
  const repo = createMemoryRepo(storage);
  assert.deepEqual(repo.getSettings(), { same_route_enabled: false });
  assert.deepEqual(repo.saveSettings({ same_route_enabled: true }), { same_route_enabled: true });
  repo.loadDemo(demo);
  repo.clear();
  assert.equal(storage.map.size, 0);
  assert.equal(repo.getProfile(), null);
});

test('北京时间格式和取小时', () => {
  assert.equal(toBeijingIso(new Date('2026-12-05T16:30:00Z')), '2026-12-06T00:30:00+08:00');
  assert.equal(hourOf('2026-12-05T19:08:00+08:00'), 19);
  assert.equal(hourOf('不是时间'), null);
});
