//   跑：node scripts/test-along-comfort-toilet.mjs   零依赖、不连库；小程序那半吃真文件（vm 跑 CJS，见 memory node-esm-cannot-require-mp-cjs）
import assert from 'node:assert';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { publicAlong, comfortOf, ALONG_KEYS } from '../lib/pet-along.js';

let pass = 0; const fails = [];
function t(name, fn) { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } }
const ROOT = new URL('..', import.meta.url).pathname;
const MP = path.join(ROOT, 'miniprogram');
function loadCjs(file, cache = {}) {
  if (cache[file]) return cache[file].exports;
  const mod = { exports: {} }; cache[file] = mod;
  const req = (p) => {
    let f = path.resolve(path.dirname(file), p); if (!f.endsWith('.js')) f += '.js';
    return loadCjs(f, cache);
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module: mod, exports: mod.exports, require: req, console, Date, Math, JSON, Object, Array, String, Number, RegExp }, { filename: file });
  return mod.exports;
}
const along = loadCjs(path.join(MP, 'utils/persona-along.js'));
const cautions = '怕：打雷、吹风机；安抚：抱抱、给零食';

t('① 后台：两行在白名单里，有字就发、关掉就不发、没填不发', () => {
  assert.ok(ALONG_KEYS.includes('comfort') && ALONG_KEYS.includes('toilet'));
  const pet = { profile: { boarding: { cautions, toilet: '每天遛 2 次、定点如厕' } } };
  const a = publicAlong(pet);
  assert.equal(a.rows.comfort, '抱抱、给零食');
  assert.equal(a.rows.toilet, '每天遛 2 次、定点如厕');
  assert.equal(a.rows.fears, '打雷、吹风机', '「怕什么」照旧只拿「怕：」那段');
  const off = publicAlong({ profile: { boarding: { cautions, toilet: 'x' }, along: { share: { comfort: false, toilet: false } } } });
  assert.ok(!('comfort' in off.rows) && !('toilet' in off.rows));
  assert.deepEqual(off.hidden.sort(), ['comfort', 'toilet']);
  const empty = publicAlong({ profile: { boarding: { cautions: '怕：打雷' } } });
  assert.ok(!('comfort' in empty.rows) && !('toilet' in empty.rows), '没填就不发');
  assert.equal(comfortOf('怕：打雷'), '');
});
t('② 前端朋友那边：这两行没填整行不出，不拿性格默认句顶上；填了就摆', () => {
  const none = along.buildRows('ENFP', { texts: {}, hidden: [] }, 'friend').map((r) => r.key);
  assert.ok(!none.includes('comfort') && !none.includes('toilet'), JSON.stringify(none));
  assert.ok(none.includes('meet'), '另外五行没填时仍用默认句（这次不动）');
  const has = along.buildRows('ENFP', { texts: { comfort: '抱抱', toilet: '遛 2 次' }, hidden: [] }, 'friend');
  assert.equal(has.find((r) => r.key === 'comfort').text, '抱抱');
  assert.equal(has.find((r) => r.key === 'toilet').text, '遛 2 次');
});
t('③ 前端主人那边：两行没填也摆出来，写着「还没填」、按钮是「填一下」；关掉的有小锁', () => {
  const rows = along.buildRows('ENFP', { texts: {}, hidden: ['toilet'] }, 'owner');
  const c = rows.find((r) => r.key === 'comfort'); const w = rows.find((r) => r.key === 'toilet');
  assert.ok(c && /还没填/.test(c.text) && c.cta === '填一下 ›' && !c.own);
  assert.ok(w && w.off === true);
  assert.equal(rows.find((r) => r.key === 'meet').cta, '改成 TA 自己的 ›');
});
t('④ 前端读服务端那份：拆出安抚 / 厕所遛弯', () => {
  const r = along.rowsOfPet({ profile: { boarding: { cautions, toilet: '定点如厕' } } });
  assert.equal(r.texts.comfort, '抱抱、给零食'); assert.equal(r.texts.toilet, '定点如厕'); assert.equal(r.texts.fears, '打雷、吹风机');
});
// ⑤ 在性格页改「怎么安抚」/「厕所遛弯」：只换对应那一格，照护卡别的字一个不动（saveRow 是异步的，先跑完再断言）
const api = {
  me: { pets: [{ id: 'p1', profile: { boarding: { cautions, toilet: '遛 1 次', habit: '认人慢热', owner: { phone: '1' } }, along: { meet: '', love: '', share: {} } } }] },
  sent: null,
  getMe() { return Promise.resolve(this.me); },
  updatePet(id, payload) { this.sent = payload; return Promise.resolve({ pet: { id, profile: Object.assign({}, payload.profile, { along: payload.profile.along }) } }); },
};
await along.saveRow(api, 'p1', { key: 'comfort', text: '陪玩具' });
const b1 = api.sent.profile.boarding;
t('⑤a 改安抚：cautions 变成「怕：原样；安抚：新的」，别的格子原样', () => {
  assert.equal(b1.cautions, '怕：打雷、吹风机；安抚：陪玩具');
  assert.equal(b1.toilet, '遛 1 次'); assert.equal(b1.habit, '认人慢热'); assert.deepEqual(b1.owner, { phone: '1' });
});
await along.saveRow(api, 'p1', { key: 'toilet', text: '定点如厕' });
t('⑤b 改厕所遛弯：只动 toilet', () => {
  assert.equal(api.sent.profile.boarding.toilet, '定点如厕');
  assert.equal(api.sent.profile.boarding.cautions, cautions);
});
t('⑥ 照护卡：关页面时有没存的就立刻写、失败重试、记「没存上」下次补', () => {
  const src = fs.readFileSync(path.join(MP, 'pkg-shop/boarding/boarding.js'), 'utf8');
  assert.match(src, /onUnload\(\) \{ if \(this\._dirty\) this\._snapshotNow\(\);/, '关页面不能再把排队的那次取消掉');
  assert.match(src, /onHide\(\) \{ if \(this\._dirty && this\._snapTimer\) this\._snapshotNow\(\); \}/);
  assert.match(src, /markUnsynced\(pid, true\);\s*return api\.updatePet/);
  assert.match(src, /if \(unsyncedOf\(pet\.id\) && pet\.id === this\._draftPetId\) this\._dirty = true;/);
  assert.match(src, /照护卡还没存上，下次打开会自动补存/);
  assert.doesNotMatch(src, /return api\.updatePet\(pid, \{ profile: \{ boarding \} \}\)[\s\S]{0,200}\.catch\(\(\) => \{\}\);/, '写失败不能再静默吞掉');
});
t('⑦ 性格卡组件：按钮字跟着行走（「填一下」/「改成 TA 自己的」）', () => {
  const wxml = fs.readFileSync(path.join(MP, 'components/persona-card/persona-card.wxml'), 'utf8');
  assert.match(wxml, /\{\{item\.cta \|\| '改成 TA 自己的 ›'\}\}/);
});
console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) { for (const f of fails) console.error('  ✗ ' + f); process.exit(1); }
