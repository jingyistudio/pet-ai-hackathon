import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelsFor } from '../format/labels.js';

test('写死的数据打「模拟」，公开版示例打「示例」，存量统计打「历史统计」', () => {
  assert.deepEqual(labelsFor({ simulated: true }), ['模拟']);
  assert.deepEqual(labelsFor({ sample: true }), ['示例']);
  assert.deepEqual(labelsFor({ historical: true }), ['历史统计']);
});

test('多个标记同时出现时按「模拟、示例、历史统计」的顺序', () => {
  assert.deepEqual(labelsFor({ historical: true, simulated: true, sample: true }), ['模拟', '示例', '历史统计']);
});

test('真实数据不打标签', () => {
  assert.deepEqual(labelsFor({ name: '杭州市犬伤门诊信息' }), []);
  assert.deepEqual(labelsFor(null), []);
});
