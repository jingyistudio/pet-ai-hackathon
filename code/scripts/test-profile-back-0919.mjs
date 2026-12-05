// scripts/test-profile-back-0919.mjs —— 09-19 体检「档案 / 健康 / 走丢 / 年龄」后台那一批的用例（L8-profile-back）。
//   吃真文件：lib/pet-profile.js / lib/profile-guard.js / lib/pet-age.js / lib/pet-facts.js / lib/pet-transfer.js，
//   外加 api/pets/[petId].js 的源码顺序（handler 要连库、过内容安全，这里只核接线）。
//   跑法：node scripts/test-profile-back-0919.mjs
//   覆盖：
//     petdata-2        克制体重的 unit、自定义护理的 cycleDays 存得进去、转接时跟着走、AI 那行单位对
//     care-3           AI 聊天里口述的疫苗 / 老资料页的用药，照护卡上还在，口述用药不进「这几天要做的」
//     M-AGE            年龄文字跟着长大（ageAsOf / 建档那天）、区间不显示、「半岁」认得
//     M-LOST-SYNC      走丢关着时电话 / 微信 / 留言不送内容检查
//     M-DATA-OVERWRITE 接线：换手机记一笔盖不掉（克、周期跟着补回）；正常删一条 / 整份清空 / 老版本开关走丢照常；
//                      09-19 复核补：每类只有 0～1 条的人、判成空本机后单条的那几类、没 id 的老记录不补成两份
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanProfile, lostTextsToCheck, mergeLostForPatch } from '../lib/pet-profile.js';
import { guardProfileOverwrite } from '../lib/profile-guard.js';
import { publicAgeText, petAgeDays, ageTextDays, ageAsOfToday } from '../lib/pet-age.js';
import { buildFactBlock, careHealthFor } from '../lib/pet-facts.js';
import { buildTransferSnapshot } from '../lib/pet-transfer.js';

let pass = 0; let fail = 0;
function t(name, fn) {
  try { fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}
const DAY = 86400000;
const NOW = new Date('2026-09-19T04:00:00.000Z'); // 北京时间 2026-09-19 12:00
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY);
const ymdAgo = (n) => new Date(NOW.getTime() + 8 * 3600 * 1000 - n * DAY).toISOString().slice(0, 10);

console.log('petdata-2 · 克制体重 / 自定义周期');
t('45 克存回来还是 45 克（unit 留着）', () => {
  const w = cleanProfile({ health: { weights: [{ id: 'w1', value: 45, unit: 'g', date: '2026-09-01' }] } }).health.weights[0];
  assert.equal(w.value, 45); assert.equal(w.unit, 'g');
});
t('900 克不再被截成 500；克的上限 20000', () => {
  const ws = cleanProfile({ health: { weights: [{ value: 900, unit: 'g' }, { value: 25000, unit: 'g' }] } }).health.weights;
  assert.equal(ws[0].value, 900); assert.equal(ws[1].value, 20000);
});
t('公斤照旧封顶 500；认不出的单位不写、按公斤封顶；老记录没有 unit 就不补', () => {
  const ws = cleanProfile({ health: { weights: [{ value: 600, unit: 'kg' }, { value: 900, unit: 'lb' }, { value: 4.2 }] } }).health.weights;
  assert.equal(ws[0].value, 500); assert.equal(ws[0].unit, 'kg');
  assert.equal(ws[1].value, 500); assert.equal('unit' in ws[1], false);
  assert.equal('unit' in ws[2], false);
});
t('护理「每周」的 cycleDays 留着；0 / 负数 / 乱写不写；封顶 3650；字符串数字认', () => {
  const cs = cleanProfile({ health: { cares: [
    { name: '晒背', date: '2026-09-01', cycleDays: 7 }, { name: 'a', cycleDays: 0 }, { name: 'b', cycleDays: -3 },
    { name: 'c', cycleDays: 'x' }, { name: 'd', cycleDays: 99999 }, { name: 'e', cycleDays: '14' },
  ] } }).health.cares;
  assert.equal(cs[0].cycleDays, 7);
  assert.equal('cycleDays' in cs[1], false); assert.equal('cycleDays' in cs[2], false); assert.equal('cycleDays' in cs[3], false);
  assert.equal(cs[4].cycleDays, 3650); assert.equal(cs[5].cycleDays, 14);
});
t('疫苗 / 驱虫同一个清洗，也留 cycleDays', () => {
  const h = cleanProfile({ health: { vaccines: [{ name: '狂犬', cycleDays: 365 }], deworming: [{ name: '体内', cycleDays: 90 }] } }).health;
  assert.equal(h.vaccines[0].cycleDays, 365); assert.equal(h.deworming[0].cycleDays, 90);
});
t('宠物转接时 unit / cycleDays 跟着走', () => {
  const profile = cleanProfile({ health: { weights: [{ id: 'w1', value: 45, unit: 'g', date: '2026-09-01' }], cares: [{ id: 'c1', name: '晒背', cycleDays: 7, date: '2026-09-01' }] } });
  const snap = buildTransferSnapshot({ profile }, { health: true }, null, []);
  assert.equal(snap.profile.health.weights[0].unit, 'g');
  assert.equal(snap.profile.health.cares[0].cycleDays, 7);
});
t('给 AI 的体重按每条的单位写（克 / 公斤）', () => {
  const block = buildFactBlock({ species: 'hamster', profile: { health: { weights: [{ value: 45, unit: 'g', date: '2026-09-01' }, { value: 4.2, date: '2026-09-02' }] } } });
  assert.match(block, /2026-09-01 45g/); assert.match(block, /2026-09-02 4\.2kg/);
  assert.doesNotMatch(block, /45kg/);
});

console.log('care-3 · 口述的疫苗 / 用药还在照护卡上');
t('只在 AI 聊天里点过「一年内打过」→「疫苗」那一行还在，不进「这几天要做的」', () => {
  const r = careHealthFor({ profile: { vaccine: '一年内打过' } }, { today: '2026-09-19' });
  assert.equal(r.vaccines.length, 1); assert.equal(r.vaccines[0].name, '一年内打过'); assert.equal(r.vaccines[0].days, null);
  assert.equal(r.todo.length, 0);
});
t('有逐条记的疫苗 → 不再放口述那句', () => {
  const r = careHealthFor({ profile: { vaccine: '一年内打过', health: { vaccines: [{ name: '狂犬', date: '2026-03-01', next: '2027-03-01' }] } } }, { today: '2026-09-19' });
  assert.equal(r.vaccines.length, 1); assert.equal(r.vaccines[0].name, '狂犬');
});
t('老资料页写的用药 → 卡上有，但不进「这几天要做的」', () => {
  const r = careHealthFor({ profile: { medication: '每天半片甲状腺药' } }, { today: '2026-09-19' });
  assert.equal(r.meds.length, 1); assert.equal(r.meds[0].name, '每天半片甲状腺药');
  assert.equal(r.todo.filter((x) => x.kind === 'med').length, 0);
});
t('口述用药是「无 / 没有」→ 不放', () => {
  for (const v of ['无', '没有', '暂无', 'none']) assert.equal(careHealthFor({ profile: { medication: v } }).meds.length, 0, v);
});
t('有逐条记的用药 → 照旧进「这几天要做的」，口述那句不放', () => {
  const r = careHealthFor({ profile: { medication: '以前吃过', health: { medications: [{ name: '阿莫西林', dosage: '半片', cycle: '每天两次' }] } } });
  assert.equal(r.meds.length, 1); assert.equal(r.meds[0].name, '阿莫西林');
  assert.equal(r.todo.filter((x) => x.kind === 'med').length, 1);
});

console.log('M-AGE · 年龄会长大、区间不显示、「半岁」认得');
t('建档写「2 个月」、过了 200 天 → 9 个月（以前一直是 2 个月）', () => {
  assert.equal(publicAgeText({ age: '2 个月', createdAt: daysAgo(200) }, NOW), '9 个月');
});
t('ageAsOf 优先于建档那天（后来改过年龄）', () => {
  assert.equal(publicAgeText({ age: '2 个月', createdAt: daysAgo(400), profile: { ageAsOf: ymdAgo(10) } }, NOW), '2 个月');
  assert.equal(petAgeDays({ age: '2 个月', createdAt: daysAgo(400), profile: { ageAsOf: ymdAgo(10) } }, NOW), 70);
});
t('created_at 是字符串 / Date 都认；没有起点就按写下的算（不长）', () => {
  assert.equal(petAgeDays({ age: '1 岁', createdAt: daysAgo(30).toISOString() }, NOW), 395);
  assert.equal(petAgeDays({ age: '1 岁', created_at: daysAgo(30) }, NOW), 395);
  assert.equal(petAgeDays({ age: '1 岁' }, NOW), 365);
});
t('写下的日子在将来（时钟乱了）→ 不往回减', () => {
  assert.equal(petAgeDays({ age: '5 个月', profile: { ageAsOf: '2099-01-01' } }, NOW), 150);
});
t('区间一律不显示（以前「1 岁以内」显示成 1 岁、「3-7 岁」显示成 7 岁）', () => {
  for (const a of ['1 岁以内', '1-3 岁', '3-7 岁', '7 岁以上', '10 岁以上', '大概两岁', '3~5岁']) {
    assert.equal(publicAgeText({ age: a, createdAt: daysAgo(100) }, NOW), '', a);
    assert.equal(ageTextDays(a), null, a);
  }
});
t('「半岁」= 180 天；过了 200 天就是 1 岁', () => {
  assert.equal(ageTextDays('半岁'), 180);
  assert.equal(publicAgeText({ age: '半岁' }, NOW), '6 个月');
  assert.equal(publicAgeText({ age: '半岁', createdAt: daysAgo(200) }, NOW), '1 岁');
});
t('有生日就按生日，不看年龄文字', () => {
  assert.equal(publicAgeText({ age: '2 个月', createdAt: daysAgo(900), profile: { birthday: ymdAgo(3 * 365 + 20) } }, NOW), '3 岁');
});
t('服务端记的「今天」按北京时间（UTC 17 点已经是北京第二天）', () => {
  assert.equal(ageAsOfToday(new Date('2026-09-18T17:00:00.000Z')), '2026-09-19');
  assert.equal(ageAsOfToday(new Date('2026-09-18T15:59:00.000Z')), '2026-09-18');
});
t('给 AI 的年龄也跟着长大（和朋友主页同一个数）', () => {
  const block = buildFactBlock({ species: 'cat', age: '2 个月', createdAt: new Date(Date.now() - 400 * DAY) });
  assert.match(block, /年龄：1 岁/);
  assert.match(buildFactBlock({ species: 'cat', age: '1 岁以内' }), /年龄：1 岁以内/); // 推不出就照原文
});

console.log('M-LOST-SYNC · 走丢关着时不送内容检查');
t('走丢开着：电话 / 微信 / 留言都检', () => {
  assert.deepEqual(lostTextsToCheck({ on: true, phone: '138', wechat: 'wx', note: '橘猫', tagCall: true }), ['橘猫', '138', 'wx']);
});
t('走丢关着、拨号开着、电话是纯号码：一样都不检（检测服务出错也关得上）', () => {
  assert.deepEqual(lostTextsToCheck({ on: false, phone: '138 0000-1111', wechat: 'wx', note: '橘猫', tagCall: true }), []);
  assert.deepEqual(lostTextsToCheck({ on: false, phone: '+86 (138) 00001111', tagCall: true }), []);
});
t('走丢关着、拨号开着、电话里夹了别的字：只检电话（扫牌拨号会用到它）', () => {
  assert.deepEqual(lostTextsToCheck({ on: false, phone: '加我微信 13800001111', wechat: 'wx', tagCall: true }), ['加我微信 13800001111']);
});
t('走丢关着、拨号也关着：都不检', () => {
  assert.deepEqual(lostTextsToCheck({ on: false, phone: '加我微信', wechat: 'wx', note: 'x', tagCall: false }), []);
});
t('没有 lost：什么都不检', () => { assert.deepEqual(lostTextsToCheck(null), []); });
t('「TA 回来了」只改开关、电话和库里一样（库里那份当时就在对外）：电话里夹了字也不再检，关得上', () => {
  const prevOn = { on: true, phone: '加我微信 13800001111', wechat: 'wx', note: '橘猫', until: '', tagCall: true };
  assert.deepEqual(lostTextsToCheck({ ...prevOn, on: false }, prevOn), []);
  const prevTag = { on: false, phone: '加我微信 13800001111', wechat: '', note: '', until: '', tagCall: true };
  assert.deepEqual(lostTextsToCheck({ ...prevTag }, prevTag), []);
});
t('电话改了、或者库里那份当时拨号关着（没检过）→ 照检电话', () => {
  const prevOn = { on: true, phone: '13800001111', wechat: '', note: '', until: '', tagCall: true };
  assert.deepEqual(lostTextsToCheck({ on: false, phone: '新号 13900000000', tagCall: true }, prevOn), ['新号 13900000000']);
  const prevQuiet = { on: false, phone: '加我微信 13800001111', wechat: '', note: '', until: '', tagCall: false };
  assert.deepEqual(lostTextsToCheck({ ...prevQuiet, tagCall: true }, prevQuiet), ['加我微信 13800001111']);
});

console.log('M-DATA-OVERWRITE · 接线后的几条（兜底本体的用例在 scripts/test-profile-guard.mjs）');
const EMPTY_HEALTH = { vaccines: [], deworming: [], cares: [], symptoms: [], poops: [], medications: [], weights: [], allergies: '', history: '', vetName: '', vetPhone: '', sterilized: '' };
const DEFAULT_LOST = { on: false, phone: '', wechat: '', note: '', until: '', tagCall: true };
const STORED = cleanProfile({
  health: {
    ...EMPTY_HEALTH,
    vaccines: [{ id: 'v1', name: '狂犬', date: '2026-03-01', next: '2027-03-01' }, { id: 'v2', name: '猫三联', date: '2026-04-01' }],
    weights: [{ id: 'w1', value: 45, unit: 'g', date: '2026-08-01' }, { id: 'w2', value: 47, unit: 'g', date: '2026-08-15' }],
    cares: [{ id: 'c1', name: '晒背', date: '2026-09-01', cycleDays: 7 }],
    allergies: '鸡肉',
  },
  lost: { on: false, phone: '13800001111', wechat: '', note: '', until: '', tagCall: false },
});
const run = (incoming, stored = STORED, opts) => guardProfileOverwrite(cleanProfile(incoming), stored, opts);
t('换手机后在首页记一笔体重（克）：疫苗、旧体重（单位还是克）、护理的周期、过敏都在；走丢设置原样留着', () => {
  const r = run({ health: { ...EMPTY_HEALTH, weights: [{ id: 'w9', value: 48, unit: 'g', date: '2026-09-19' }] }, expenses: [], walks: [], daily: { food: {}, water: {} }, lost: DEFAULT_LOST });
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.id), ['v1', 'v2']);
  assert.deepEqual(r.profile.health.weights.map((x) => x.id + ':' + x.value + x.unit).sort(), ['w1:45g', 'w2:47g', 'w9:48g']);
  assert.equal(r.profile.health.allergies, '鸡肉');
  assert.equal(r.profile.lost, undefined, '走丢那段不写＝库里的保留（扫牌拨号仍关着、电话还在）');
});
t('正常删一针疫苗：照删', () => {
  const r = run({ health: { ...STORED.health, vaccines: [STORED.health.vaccines[0]] } });
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.id), ['v1']);
  assert.deepEqual(r.guarded, []);
});
t('新版前端要整份清空（profileSync=authoritative）：照清', () => {
  const r = run({ health: EMPTY_HEALTH, expenses: [], lost: DEFAULT_LOST }, STORED, { authoritative: true });
  assert.equal(r.profile.health.vaccines.length, 0);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
});
t('老版本开走丢（带着号码）：照开；老版本关走丢（带着号码）：照关', () => {
  const on = run({ health: STORED.health, lost: { on: true, phone: '13800001111', wechat: '', note: '' } });
  assert.equal(on.profile.lost.on, true);
  const storedOn = { ...STORED, lost: { on: true, phone: '13800001111', wechat: '', note: '', until: '', tagCall: true } };
  const off = run({ health: STORED.health, lost: { on: false, phone: '13800001111', wechat: '', note: '' } }, storedOn);
  assert.equal(off.profile.lost.on, false);
});
t('主人在对过数的手机上清空电话微信、关掉走丢：照请求（不被当成空本机）', () => {
  const storedOn = { ...STORED, lost: { on: true, phone: '13800001111', wechat: '', note: '', until: '', tagCall: true } };
  const r = run({ health: STORED.health, lost: DEFAULT_LOST }, storedOn);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
});
// ── 2026-09-19 复核补的几条：库里每类只有 0～1 条的人、判成空本机后单条的那几类、没 id 的老记录 ──
const W = (id, value, date) => ({ id, value, date });
const LIGHT = cleanProfile({
  health: { ...EMPTY_HEALTH, vaccines: [{ id: 'v1', name: '狂犬', date: '2026-03-01' }], weights: [W('w1', 4, '2026-08-01')], vetName: '瑞派', vetPhone: '0571-1' },
  expenses: [{ id: 'e1', amountFen: 1000, category: 'food', date: '2026-08-01' }],
  lost: { on: false, phone: '', wechat: '', note: '', until: '', tagCall: false },
});
const NEW_WEIGHT = { health: { ...EMPTY_HEALTH, weights: [W('w9', 4.2, '2026-09-19')] }, expenses: [], walks: [], daily: { food: {}, water: {} }, lost: DEFAULT_LOST };
t('库里每类只有 1 条（1 针疫苗 + 1 条体重 + 医院 + 1 笔账 + 关了扫牌拨号）→ 换手机记一笔：全都在、拨号还关着', () => {
  const r = run(NEW_WEIGHT, LIGHT);
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.id), ['v1']);
  assert.deepEqual(r.profile.health.weights.map((x) => x.id).sort(), ['w1', 'w9']);
  assert.equal(r.profile.health.vetName, '瑞派'); assert.equal(r.profile.health.vetPhone, '0571-1');
  assert.deepEqual(r.profile.expenses.map((x) => x.id), ['e1']);
  assert.equal(r.profile.lost, undefined);
});
t('判成空本机后，只有 1 条的那几类也补回（以前只补少了 2 条以上的那一类）', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, vaccines: [{ id: 'v1', name: 'a', date: '2026-01-01' }, { id: 'v2', name: 'b', date: '2026-02-01' }, { id: 'v3', name: 'c', date: '2026-03-01' }], deworming: [{ id: 'd1', name: '体内', date: '2026-04-01' }] }, expenses: [{ id: 'e1', amountFen: 100, category: 'food', date: '2026-08-01' }] });
  const r = run(NEW_WEIGHT, stored);
  assert.equal(r.profile.health.vaccines.length, 3);
  assert.deepEqual(r.profile.health.deworming.map((x) => x.id), ['d1']);
  assert.deepEqual(r.profile.expenses.map((x) => x.id), ['e1']);
});
t('库里只有 1 针疫苗、换手机记一笔体重（这边少一条、那边多一条）→ 疫苗补回', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, vaccines: [{ id: 'v1', name: '狂犬', date: '2026-03-01' }] } });
  const r = run(NEW_WEIGHT, stored);
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.id), ['v1']);
});
t('库里一条记录都没有、只关了扫牌拨号 → 换手机记一笔：拨号还关着（这次请求还动了别的＝走丢设置是顺手带上来的）', () => {
  const stored = { lost: { on: false, phone: '', wechat: '', note: '', until: '', tagCall: false } };
  const r = run(NEW_WEIGHT, stored);
  assert.equal(r.profile.lost, undefined);
  assert.equal(r.profile.health.weights.length, 1);
});
t('主人在对过数的手机上重新打开扫牌拨号（没留电话，请求＝默认值、别的段和库里一样）：照请求打开', () => {
  const r = run({ health: LIGHT.health, expenses: LIGHT.expenses, lost: DEFAULT_LOST }, LIGHT);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
  assert.deepEqual(r.guarded, []);
});
t('正常删一笔账 / 清空医院那一栏（名称和电话一起清）：照请求，不补', () => {
  const r1 = run({ health: LIGHT.health, expenses: [] }, LIGHT);
  assert.deepEqual(r1.profile.expenses, []); assert.deepEqual(r1.guarded, []);
  const r2 = run({ health: { ...LIGHT.health, vetName: '', vetPhone: '' } }, LIGHT);
  assert.equal(r2.profile.health.vetName, ''); assert.equal(r2.profile.health.vetPhone, ''); assert.deepEqual(r2.guarded, []);
});
t('同一类里少一条又多一条（编辑一条没 id 的老记录）：照请求，不补、不重复', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, vaccines: [{ name: 'a', date: '2026-01-01' }, { name: 'b', date: '2026-02-01' }] } });
  const r = run({ health: { ...EMPTY_HEALTH, vaccines: [{ name: 'a', date: '2026-01-09' }, { name: 'b', date: '2026-02-01' }] } }, stored);
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.date), ['2026-01-09', '2026-02-01']);
  assert.deepEqual(r.guarded, []);
});
t('没 id 的老记录被资料页现补了 id 再推上来：认得出是同一条，不补成两份', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, vaccines: [{ name: 'a', date: '2026-01-01' }, { name: 'b', date: '2026-02-01' }, { name: 'c', date: '2026-03-01' }] } });
  const r = run({ health: { ...EMPTY_HEALTH, vaccines: [{ id: 'x1', name: 'a', date: '2026-01-01' }, { id: 'x2', name: 'b', date: '2026-02-01' }, { id: 'x3', name: 'c', date: '2026-03-01' }], weights: [W('w1', 4, '2026-09-19')] } }, stored);
  assert.equal(r.profile.health.vaccines.length, 3);
  assert.deepEqual(r.guarded, []);
});
t('代价（写在注释里）：库里只有 1 条体重、换手机又记一条体重 → 旧那条照请求丢，但拨号设置保住', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, weights: [W('w1', 4, '2026-08-01')] }, lost: { on: false, phone: '', wechat: '', note: '', until: '', tagCall: false } });
  const r = run(NEW_WEIGHT, stored);
  assert.deepEqual(r.profile.health.weights.map((x) => x.id), ['w9']);
  assert.equal(r.profile.lost, undefined);
});
t('被兜底留住的 lost 整段不写，mergeLostForPatch 不再碰它；没被兜底的照旧走 mergeLostForPatch', () => {
  const r = run({ health: EMPTY_HEALTH, lost: { on: false, phone: '', wechat: '', note: '' } });
  assert.equal(r.profile.lost, undefined);
  const r2 = run({ health: STORED.health, lost: { on: false, phone: '13900000000', wechat: '', note: '' } });
  assert.equal(mergeLostForPatch(r2.profile.lost, { on: false, phone: '13900000000' }, STORED.lost).tagCall, false);
});

console.log('接线 · api/pets/[petId].js');
const src = readFileSync(new URL('../api/pets/[petId].js', import.meta.url), 'utf8');
t('先兜底、再合并 lost、再拼要写库的 JSON', () => {
  const iGuard = src.indexOf('guardProfileOverwrite(cleanProfile(body.profile)');
  const iMerge = src.indexOf('mergeLostForPatch(');
  const iJson = src.indexOf('JSON.stringify(profile)');
  assert.ok(iGuard > 0 && iMerge > iGuard && iJson > iMerge, `${iGuard} ${iMerge} ${iJson}`);
  assert.match(src, /authoritative: body\.profileSync === 'authoritative'/);
});
t('走丢内容检查走 lostTextsToCheck（不再无条件送三样）', () => {
  assert.match(src, /lostTextsToCheck\(profile\.lost, pet\.profile && pet\.profile\.lost\)/);
  assert.doesNotMatch(src, /\[profile\.lost\.note, profile\.lost\.phone, profile\.lost\.wechat\]/);
});
t('年龄真的变了才记 ageAsOf，而且在拼 JSON 之前', () => {
  const iAge = src.indexOf('ageAsOf: ageAsOfToday()');
  assert.ok(iAge > 0 && iAge < src.indexOf('JSON.stringify(profile)'));
  assert.match(src, /ageText && ageText !== String\(pet\.age \|\| ''\)\.trim\(\)/);
});
t('前端写不进 ageAsOf（cleanProfile 不收这个键）', () => {
  assert.equal('ageAsOf' in cleanProfile({ ageAsOf: '2020-01-01' }), false);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
