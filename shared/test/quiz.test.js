import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PERSONALITY_QUESTIONS, PERSONAS, MBTI_TYPES, personaFromPicks, personaOf } from '../quiz/personality.js';
import { SCENE_QUESTIONS, scoreScene } from '../quiz/scene.js';

test('性格测验沿用前作：7 题、8 型，顺序和档案字段的取值一致', () => {
  assert.equal(PERSONALITY_QUESTIONS.length, 7);
  assert.deepEqual(MBTI_TYPES, ['ENFP', 'INFJ', 'ESTP', 'ISFJ', 'ENTP', 'INFP', 'ENFJ', 'ISTP']);
  assert.ok(PERSONAS.every((p) => p.name && p.tagline && p.tags.length === 3));
});

test('结果 = PERSONAS[选项下标总和 % 8]', () => {
  assert.equal(personaFromPicks([0, 0, 0, 0, 0, 0, 0]).type, 'ENFP');
  assert.equal(personaFromPicks([1, 1, 1, 1, 1, 0, 0]).type, 'INFP'); // 5
  assert.equal(personaFromPicks([3, 3, 3, 3, 3, 3, 3]).type, 'INFP'); // 21 % 8 = 5
  assert.equal(personaFromPicks([3, 3, 2, 0, 0, 0, 0]).type, 'ENFP'); // 8 % 8 = 0
});

test('没答满或选项越界时报错，不默默算出一个结果', () => {
  assert.throws(() => personaFromPicks([0, 0, 0]), RangeError);
  assert.throws(() => personaFromPicks([0, 0, 0, 0, 0, 0, 4]), RangeError);
  assert.throws(() => personaFromPicks([0, 0, 0, 0, 0, 0, 1.5]), RangeError);
});

test('personaOf 不分大小写，表外类型返回 null', () => {
  assert.equal(personaOf('infp')?.name, '敏感小诗人');
  assert.equal(personaOf('ISFP'), null);
  assert.equal(personaOf(undefined), null);
});

test('场景题是 docs/16 的 3 题，每题 A/B/C', () => {
  assert.deepEqual(SCENE_QUESTIONS.map((q) => q.id), ['q8', 'q9', 'q10']);
  assert.ok(SCENE_QUESTIONS.every((q) => q.opts.map((o) => o.key).join('') === 'ABC'));
});

test('社交电量逐条对 docs/16 的规则', () => {
  const cases = [
    [['A', 'A', 'A'], 'high'], // 总分 4
    [['A', 'A', 'B'], 'high'], // 总分 4，Q10 选 B 仍是高
    [['A', 'B', 'A'], 'high'], // 总分 3 且 Q10 选 A
    [['A', 'B', 'B'], 'mid'], // 总分 3 且 Q10 选 B
    [['B', 'B', 'A'], 'mid'], // 总分 2
    [['A', 'C', 'A'], 'mid'], // 总分 2
    [['B', 'C', 'A'], 'low'], // 总分 1
    [['C', 'C', 'A'], 'low'], // 总分 0
    [['A', 'A', 'C'], 'low'], // Q10 选 C 一律低
    [['A', 'B', 'C'], 'low'],
  ];
  for (const [answers, expected] of cases) {
    assert.equal(scoreScene(answers).social_battery, expected, answers.join(''));
  }
});

test('I 型电量不高于「中」，E 型不受影响', () => {
  assert.equal(scoreScene(['A', 'A', 'A'], 'INFP').social_battery, 'mid');
  assert.equal(scoreScene(['A', 'A', 'A'], 'ENFP').social_battery, 'high');
  assert.equal(scoreScene(['C', 'C', 'C'], 'ISTP').social_battery, 'low');
});

test('避雷标签取 Q8、Q9 里出现的，去重后按固定顺序', () => {
  assert.deepEqual(scoreScene(['A', 'A', 'A']).avoid_tags, []);
  assert.deepEqual(scoreScene(['B', 'A', 'A']).avoid_tags, ['large_dogs']);
  assert.deepEqual(scoreScene(['C', 'C', 'B']).avoid_tags, ['large_dogs', 'strangers', 'crowds']);
  assert.deepEqual(scoreScene(['B', 'C', 'C']).avoid_tags, ['large_dogs', 'crowds']);
});

test('场景题没答满或选项不对时报错', () => {
  assert.throws(() => scoreScene(['A', 'A']), RangeError);
  assert.throws(() => scoreScene(['A', 'D', 'A']), RangeError);
});
