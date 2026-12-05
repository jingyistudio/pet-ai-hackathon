// scripts/test-profile-guard-extra.mjs —— 兜底复核补的接线用例（2026-09-19 · 从 L8 的 test-profile-back-0919.mjs 抽出，
//   去掉只有新后台才有的「体重单位」断言，好让它在线上 v98 的 lib/pet-profile.js 上也能跑：v99 单独先上兜底时用）。
//   跑法：node scripts/test-profile-guard-extra.mjs
import assert from 'node:assert/strict';
import { cleanProfile } from '../lib/pet-profile.js';
import { guardProfileOverwrite } from '../lib/profile-guard.js';
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); } }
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
t('换手机后在首页记一笔体重：疫苗、旧体重、过敏都在；走丢设置原样留着', () => {
  const r = run({ health: { ...EMPTY_HEALTH, weights: [{ id: 'w9', value: 48, unit: 'g', date: '2026-09-19' }] }, expenses: [], walks: [], daily: { food: {}, water: {} }, lost: DEFAULT_LOST });
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.id), ['v1', 'v2']);
  assert.deepEqual(r.profile.health.weights.map((x) => x.id + ':' + x.value).sort(), ['w1:45', 'w2:47', 'w9:48']);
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
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
