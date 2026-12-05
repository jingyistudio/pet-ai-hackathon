import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSource } from '../format/sources.js';

test('公共数据出处显示表名、提供方和取数日期，并带原始链接', () => {
  const shown = formatSource({
    type: 'public_data',
    name: '杭州市犬伤门诊信息',
    provider: '杭州市卫生健康委员会',
    date: '2026-12-05',
    url: 'https://data.zjzwfw.gov.cn/',
  });

  assert.deepEqual(shown, {
    text: '公共数据：杭州市犬伤门诊信息（杭州市卫生健康委员会，2026-12-05）',
    href: 'https://data.zjzwfw.gov.cn/',
  });
});

test('遛狗记录出处只显示记录名，没有链接', () => {
  const shown = formatSource({ type: 'walk_record', name: '12-04 草坪那条', record_id: 'walk_001' });

  assert.deepEqual(shown, { text: '遛狗记录：12-04 草坪那条', href: null });
});

test('没有名称的出处返回 null，页面据此不展示这条', () => {
  assert.equal(formatSource({ type: 'amap' }), null);
  assert.equal(formatSource(null), null);
});

test('网页资料出处带提供方和链接', () => {
  const shown = formatSource({ type: 'web', name: '杭州市犬伤门诊一览', provider: '本地宝', url: 'https://m.hz.bendibao.com/health/163573.shtm' });

  assert.deepEqual(shown, { text: '网页资料：杭州市犬伤门诊一览（本地宝）', href: 'https://m.hz.bendibao.com/health/163573.shtm' });
});
