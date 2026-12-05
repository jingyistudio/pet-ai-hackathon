import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlayback, tick, togglePause, dismissCard, progressOf, pointAtFraction, pathUntil, trimEnds, distanceM } from '../walk/playback.js';

const cards = [
  { id: 'c_end', trigger_at_m: 1000 },
  { id: 'c_start', trigger_at_m: 0 },
  { id: 'c_mid', trigger_at_m: 500 },
];

/** 一直推进直到满足条件，防死循环。 */
function runUntil(state, done, step = 100) {
  let s = state;
  for (let i = 0; i < 10000 && !done(s); i++) s = tick(s, step);
  return s;
}

test('第一下就弹出 0 米的卡，停留时间到了收起', () => {
  let s = createPlayback({ distanceM: 1000, cards, durationMs: 10000, holdMs: 1000 });
  s = tick(s, 16);
  assert.equal(s.activeCardId, 'c_start');
  assert.equal(s.meters, 0);
  s = tick(s, 600);
  assert.equal(s.activeCardId, 'c_start');
  s = tick(s, 600);
  assert.equal(s.activeCardId, null);
});

test('按 trigger_at_m 顺序弹卡，停在卡的位置，不会跳过', () => {
  let s = createPlayback({ distanceM: 1000, cards, durationMs: 10000, holdMs: 500 });
  s = runUntil(tick(s, 16), (x) => x.activeCardId === 'c_mid', 3000);
  assert.equal(s.meters, 500);
  assert.deepEqual(s.shownIds, ['c_start', 'c_mid']);
});

test('走完全程且卡都弹过才算结束', () => {
  let s = createPlayback({ distanceM: 1000, cards, durationMs: 10000, holdMs: 500 });
  s = runUntil(s, (x) => x.done);
  assert.equal(s.done, true);
  assert.equal(progressOf(s), 1);
  assert.deepEqual(s.shownIds, ['c_start', 'c_mid', 'c_end']);
  assert.equal(tick(s, 100), s);
});

test('暂停时不前进，卡片也不收起；再点继续', () => {
  let s = tick(createPlayback({ distanceM: 1000, cards, durationMs: 10000, holdMs: 500 }), 16);
  s = togglePause(s);
  const held = tick(s, 5000);
  assert.equal(held, s);
  s = togglePause(s);
  assert.equal(s.paused, false);
  s = tick(s, 600);
  assert.equal(s.activeCardId, null);
});

test('点「知道了」立刻收起卡片接着走', () => {
  let s = tick(createPlayback({ distanceM: 1000, cards, durationMs: 10000 }), 16);
  s = dismissCard(togglePause(s));
  assert.equal(s.activeCardId, null);
  assert.equal(s.paused, false);
  assert.ok(tick(s, 1000).meters > 0);
  assert.equal(dismissCard(s), s);
});

test('超出路线长度的卡按终点弹出；路线长度必须大于 0', () => {
  const s = createPlayback({ distanceM: 800, cards: [{ id: 'far', trigger_at_m: 5000 }], durationMs: 1000, holdMs: 100 });
  assert.equal(s.triggers[0].at, 800);
  assert.throws(() => createPlayback({ distanceM: 0, cards: [] }), RangeError);
});

test('沿折线按比例取点', () => {
  const path = [[120, 30], [120.01, 30], [120.01, 30.01]];
  assert.deepEqual(pointAtFraction(path, 0), [120, 30]);
  assert.deepEqual(pointAtFraction(path, 1), [120.01, 30.01]);
  const mid = pointAtFraction(path, 0.25);
  assert.ok(Math.abs(mid[0] - 120.0050) < 0.0005 && mid[1] === 30);
  assert.deepEqual(pointAtFraction([[1, 2]], 0.5), [1, 2]);
  assert.throws(() => pointAtFraction([], 0.5), RangeError);
});

test('走过的那段：0 只有起点，1 是整条，中间截在半路', () => {
  const path = [[120, 30], [120.01, 30], [120.01, 30.01]];
  assert.deepEqual(pathUntil(path, 0), [[120, 30]]);
  assert.deepEqual(pathUntil(path, 1), path);
  const half = pathUntil(path, 0.25);
  assert.equal(half.length, 2);
  assert.ok(Math.abs(half[1][0] - 120.005) < 0.0005);
  assert.deepEqual(pathUntil([[1, 2]], 0.5), [[1, 2]]);
});

test('分享卡裁掉起终点各 200 米；太短就不画', () => {
  const path = [[120, 30], [120.01, 30]];
  const total = distanceM(path[0], path[1]);
  const cut = trimEnds(path, total, 200);
  assert.equal(cut.length, 2);
  assert.ok(Math.abs(distanceM(path[0], cut[0]) - 200) < 1, String(distanceM(path[0], cut[0])));
  assert.ok(Math.abs(distanceM(cut[1], path[1]) - 200) < 1);
  assert.deepEqual(trimEnds(path, 350, 200), []);
  assert.deepEqual(trimEnds([[1, 2]], 1000, 200), []);
});

test('两点距离：经度差 0.01 度在北纬 30 度约 963 米', () => {
  const d = distanceM([120, 30], [120.01, 30]);
  assert.ok(Math.abs(d - 963) < 5, String(d));
});
