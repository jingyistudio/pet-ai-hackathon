import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableToObjects, toClinicRecords, toVisitorHourly, toDogEventStats } from '../lib/public-data/transform.js';
import { queryPublicData, loadPublicData } from '../lib/public-data/index.js';

// ---------- 转换：平台表格 → data/ 里的 JSON ----------

test('表格转对象：首行是表头，跳过空行和列数不对的行', () => {
  const objs = tableToObjects([
    ['机构名称', '服务时间'],
    ['A 医院', '24小时'],
    [null, ''],
    ['只有一列'],
  ]);

  assert.deepEqual(objs, [{ 机构名称: 'A 医院', 服务时间: '24小时' }]);
});

test('犬伤门诊：平台字段映射成名称、区县、地址、服务时间、电话', () => {
  const records = toClinicRecords([
    { 序号: '1', 区县代码: '330105', 区县名称: '拱墅区', 机构名称: '杭州市红十字会医院', 机构地址: '拱墅区环城东路208号', 服务时间: '24小时', 联系电话: '56108600' },
  ]);

  assert.deepEqual(records, [
    { name: '杭州市红十字会医院', district: '拱墅区', address: '拱墅区环城东路208号', hours: '24小时', phone: '56108600' },
  ]);
});

test('良渚出入园：按小时求平均，记下日期范围和样本数', () => {
  const hourly = toVisitorHourly([
    { 统计时间: '2023-03-31 19:00:00', 预定游客量: '1', 实际入园游客量: '0', 实际出园游客量: '0' },
    { 统计时间: '2023-04-01 19:00:00', 预定游客量: '3', 实际入园游客量: '2', 实际出园游客量: '4' },
    { 统计时间: '2023-03-31 20:00:00', 预定游客量: '6', 实际入园游客量: '0', 实际出园游客量: '0' },
  ]);

  assert.deepEqual(hourly.date_range, { from: '2023-03-31', to: '2023-04-01' });
  assert.deepEqual(hourly.by_hour, [
    { hour: 19, reserved_avg: 2, entered_avg: 1, exited_avg: 2, samples: 2 },
    { hour: 20, reserved_avg: 6, entered_avg: 0, exited_avg: 0, samples: 1 },
  ]);
  assert.equal(hourly.rows_used, 3);
});

test('钱塘犬类管理：只出事件类型和街道计数，上报人、地址、描述一个字都不出去', () => {
  const stats = toDogEventStats([
    { 犬类管理所属街道: '白杨街道', 犬类管理所属社区: '某社区', 犬类管理事件大类: '市容环卫', 犬类管理事件小类: '犬类管理', 犬类管理上报人: '张**', 犬类管理事件地址: '某某路12号3幢', 犬类管理事件描述: '联系13800000000' },
    { 犬类管理所属街道: '无', 犬类管理所属社区: '无', 犬类管理事件大类: '市容环卫', 犬类管理事件小类: '犬类管理', 犬类管理上报人: '李**', 犬类管理事件地址: '另一条路5号', 犬类管理事件描述: '' },
  ]);

  assert.deepEqual(stats.by_type, [{ category: '市容环卫', subcategory: '犬类管理', count: 2 }]);
  assert.deepEqual(stats.by_street, [
    { street: '白杨街道', count: 1 },
    { street: '未填', count: 1 },
  ]);
  const text = JSON.stringify(stats);
  for (const leaked of ['张**', '李**', '某某路', '另一条路', '13800000000', '某社区']) {
    assert.ok(!text.includes(leaked), `输出里不该有「${leaked}」`);
  }
});

// ---------- 查询：按类别和地点 ----------

const SAMPLE_SRC = { type: 'public_data', name: '杭州市犬伤门诊信息', provider: '杭州市卫生健康委', date: '2026-12-05', url: 'https://example.test/a' };
const LIST_SRC = { type: 'web', name: '杭州市犬伤门诊汇总（余杭区）', provider: '杭州本地宝', date: '2026-03-09', url: 'https://example.test/b' };

/** 测试用的小数据，结构同 data/ 下的文件 */
const DATA = {
  clinics: [
    { source: SAMPLE_SRC, records: [{ name: '杭州市红十字会医院', district: '拱墅区', address: '拱墅区环城东路208号', hours: '24小时', phone: '56108600' }] },
    {
      source: LIST_SRC,
      records: [
        { name: '良渚街道社区卫生服务中心', district: '余杭区', address: '余杭区良渚街道玉琮路 151 号', hours: '24 小时', phone: '88777790' },
        { name: '仓前街道社区卫生服务中心', district: '余杭区', address: '余杭区仓前街道绿汀路 3 号', hours: '24 小时', phone: '88512761' },
      ],
    },
  ],
  visitors: {
    source: { type: 'public_data', name: '良渚遗址公园游客出入园信息', provider: '杭州良渚遗址管理区管理委员会', date: '2026-12-05' },
    place: '良渚古城遗址公园',
    date_range: { from: '2023-03-31', to: '2023-03-31' },
    by_hour: [{ hour: 19, reserved_avg: 1, entered_avg: 0, exited_avg: 0, samples: 1 }],
    rows_used: 1,
    rows_total: 83020,
  },
  dogEvents: {
    source: { type: 'public_data', name: '数据开放_犬类管理信息', provider: '钱塘区政府办公室', date: '2026-12-05' },
    region: '钱塘区',
    by_type: [{ category: '市容环卫', subcategory: '犬类管理', count: 1 }],
    by_street: [{ street: '未填', count: 1 }],
    rows_used: 1,
    rows_total: 4400,
  },
};

test('犬伤门诊按地点查：「良渚」只回良渚的，每条带自己的出处', () => {
  const { items } = queryPublicData({ category: 'clinic', area: '良渚' }, DATA);

  assert.deepEqual(items.map((i) => i.name), ['良渚街道社区卫生服务中心']);
  assert.deepEqual(items[0].sources, [LIST_SRC]);
  assert.equal(items[0].kind, 'clinic');
});

test('犬伤门诊不给地点时回全部，样例表和公开名单两组出处都在', () => {
  const { items } = queryPublicData({ category: 'clinic' }, DATA);

  assert.equal(items.length, 3);
  assert.deepEqual([...new Set(items.map((i) => i.sources[0].type))].sort(), ['public_data', 'web']);
});

test('公园人流：标历史统计，写明 2023 年存量、不是实时；问钱塘不回', () => {
  const { items } = queryPublicData({ category: 'crowd', area: '良渚' }, DATA);

  assert.equal(items.length, 1);
  assert.equal(items[0].historical, true);
  assert.match(items[0].note, /2023 年/);
  assert.match(items[0].note, /不是实时/);
  assert.deepEqual(queryPublicData({ category: 'crowd', area: '钱塘' }, DATA).items, []);
});

test('钱塘犬类管理只在问钱塘或不给地点时回，问良渚不回（不能当成良渚的风险）', () => {
  assert.equal(queryPublicData({ category: 'dog_events', area: '钱塘' }, DATA).items.length, 1);
  assert.equal(queryPublicData({ category: 'dog_events' }, DATA).items.length, 1);
  assert.deepEqual(queryPublicData({ category: 'dog_events', area: '良渚' }, DATA).items, []);
});

test('没有出处名称的数据不往外给', () => {
  const noName = { ...DATA, clinics: [{ source: { type: 'web' }, records: DATA.clinics[1].records }] };

  assert.deepEqual(queryPublicData({ category: 'clinic' }, noName).items, []);
});

test('不认识的类别直接报错，不静默返回空', () => {
  assert.throws(() => queryPublicData({ category: 'weather' }, DATA), /类别/);
});

// ---------- 仓库里的真实 data/ ----------

test('data/ 里三类数据都能查到，每条都带完整出处', () => {
  const data = loadPublicData();
  for (const category of ['clinic', 'crowd', 'dog_events']) {
    const { items } = queryPublicData({ category }, data);
    assert.ok(items.length > 0, `${category} 没有数据`);
    for (const item of items) {
      for (const s of item.sources) {
        assert.ok(s.type && s.name && s.provider && s.date && s.url, `${category} 出处缺字段：${JSON.stringify(s)}`);
      }
    }
  }
});

test('默认查询余杭使用卫健委公开名单，良渚匹配具体街道', () => {
  const data = loadPublicData();

  assert.ok(queryPublicData({ category: 'clinic', area: '良渚' }, data).items.length >= 1);
  const yuhang = queryPublicData({ category: 'clinic', area: '余杭' }, data).items;
  assert.ok(yuhang.length > 0);
  assert.ok(yuhang.every((i) => new URL(i.sources[0].url).hostname === 'wsjkw.hangzhou.gov.cn'));
});
