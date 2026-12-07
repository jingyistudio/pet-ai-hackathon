import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateVisitorTable, simulateDogEventTable, VISITOR_HEADER, DOG_EVENT_HEADER } from '../lib/public-data/simulate.js';
import { tableToObjects, toVisitorHourly, toDogEventStats } from '../lib/public-data/transform.js';
import { pickDataset, queryPublicData, loadPublicData } from '../lib/public-data/index.js';

test('模拟的良渚出入园表：表头和真实表一样，一年每小时一行，同一个种子结果不变', () => {
  const a = simulateVisitorTable({ year: 2023, seed: 7 });
  const b = simulateVisitorTable({ year: 2023, seed: 7 });

  assert.deepEqual(a[0], VISITOR_HEADER);
  assert.equal(a.length - 1, 365 * 24);
  assert.deepEqual(a, b);
});

test('模拟人流走真实的转换：开园时段有人，夜里入园为 0，周末比工作日多', () => {
  const hourly = toVisitorHourly(tableToObjects(simulateVisitorTable({ year: 2023, seed: 7 })));
  const at = (h) => hourly.by_hour.find((x) => x.hour === h);

  assert.equal(hourly.by_hour.length, 24);
  assert.ok(at(10).entered_avg > 50);
  assert.equal(at(21).entered_avg, 0);

  const objs = tableToObjects(simulateVisitorTable({ year: 2023, seed: 7 }));
  const sat = toVisitorHourly(objs.filter((o) => o['统计时间'].startsWith('2023-07-01')));
  const mon = toVisitorHourly(objs.filter((o) => o['统计时间'].startsWith('2023-07-03')));
  const sum = (h) => h.by_hour.reduce((n, x) => n + x.entered_avg, 0);
  assert.ok(sum(sat) > sum(mon));
});

test('模拟的钱塘犬类管理表：表头和真实表一样，上报人、地址、描述、社区全空', () => {
  const t = simulateDogEventTable({ rows: 4400, seed: 7 });

  assert.deepEqual(t[0], DOG_EVENT_HEADER);
  assert.equal(t.length - 1, 4400);
  const piiCols = ['犬类管理上报人', '犬类管理事件地址', '犬类管理事件描述', '犬类管理所属社区'].map((h) => DOG_EVENT_HEADER.indexOf(h));
  for (const row of t.slice(1)) for (const i of piiCols) assert.equal(row[i], '');
  const stats = toDogEventStats(tableToObjects(t));
  assert.ok(stats.by_street.length >= 5);
});

test('真实数据不到目录行数一半时算样例，改用模拟；够了就用真实', () => {
  const sim = { simulated: true, rows_used: 8760, rows_total: 83020 };

  assert.equal(pickDataset({ rows_used: 4, rows_total: 83020 }, sim), sim);
  const full = { rows_used: 83020, rows_total: 83020 };
  assert.equal(pickDataset(full, sim), full);
  const sample = { rows_used: 4, rows_total: 83020 };
  assert.equal(pickDataset(sample, undefined), sample);
});

test('显式选择模拟模式时，人流和钱塘统计标模拟，出处名称写明是模拟', () => {
  const data = loadPublicData({ includeSimulated: true });
  const [crowd] = queryPublicData({ category: 'crowd', area: '良渚' }, data).items;
  const [dogs] = queryPublicData({ category: 'dog_events', area: '钱塘' }, data).items;

  for (const item of [crowd, dogs]) {
    assert.equal(item.simulated, true);
    assert.notEqual(item.historical, true);
    assert.match(item.note, /模拟/);
    assert.match(item.sources[0].name, /模拟/);
  }
  assert.equal(crowd.by_hour.length, 24);
});

test('犬伤门诊不模拟，仍是真实来源', () => {
  const { items } = queryPublicData({ category: 'clinic' }, loadPublicData());

  assert.ok(items.every((i) => i.simulated !== true));
});
