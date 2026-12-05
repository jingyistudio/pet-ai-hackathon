/**
 *
 * 跑法：node scripts/test-care-front.mjs
 *
 *   ① utils/care-note.js：半屏几组按物种 / 在不在吃药变；单选再点取消、开关点亮再灭；一行字的说法；时间说法；称呼记在本机
 *   ② pages/care/care.js 的 buildHealthView：后端 health → 健康要点几行 / 这几天要做的前 3 行 / 暖色只给过期和 3 天内
 *   ③ utils/bench-blocks.js：「自己加一个」摆上 care:<名字> 一格（幂等）；这一格只看这个名字的护理、还剩几天；空名字不认
 *   ④ 静态核对：care / boarding 两页 WXML 里绑的方法 JS 里都有；pet 页「自己加一个」有处理函数；改过的 WXML 标签配平
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

// 小程序的 CommonJS 文件用 vm 跑（根目录 package.json 是 ESM，直接 require 拿不到导出——见 memory node-esm-cannot-require-mp-cjs）。
//   requireMap 按路径结尾匹配；没列到的依赖给一个空对象并记下来（顶层只解构不调用的依赖这样就够了）。
function loadCjs(rel, requireMap = {}, globals = {}) {
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, isNaN }, globals);
  box.exports = box.module.exports;
  box.__missing = [];
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (key) return requireMap[key];
    box.__missing.push(p);
    return {};
  };
  const ctx = vm.createContext(box);
  vm.runInContext(readFileSync(MP + rel, 'utf8'), ctx, { filename: rel });
  return ctx;
}

// 假 wx 本地存储（称呼记在本机那一条用）
const STORE = {};
const wx = { getStorageSync: (k) => STORE[k], setStorageSync: (k, v) => { STORE[k] = v; } };

// —— ① utils/care-note.js ——
const cn = loadCjs('/utils/care-note.js', {}, { wx }).module.exports;
const keys = (g) => g.map((x) => x.key).join(',');
check('① 狗 + 在吃药：吃饭 / 便便 / 遛弯 / 喂药 / 精神', keys(cn.sheetGroups({ species: 'dog', hasMeds: true })) === 'ate,poop,walked,med,mood');
check('① 猫、没在吃药：没有遛弯、没有喂药', keys(cn.sheetGroups({ species: 'cat', hasMeds: false })) === 'ate,poop,mood');
check('① 中文物种名也认得出狗', keys(cn.sheetGroups({ species: '柯基犬' })).indexOf('walked') >= 0);
let p = cn.togglePick({}, 'ate', 'all');
check('① 单选：点一下选上', p.ate === 'all');
p = cn.togglePick(p, 'ate', 'all');
check('① 单选：再点一下取消', !('ate' in p));
p = cn.togglePick(cn.togglePick({}, 'ate', 'some'), 'ate', 'none');
check('① 单选：点另一个就换过去', p.ate === 'none');
p = cn.togglePick({}, 'walked', 'yes');
check('① 开关：点亮是 true', p.walked === true);
check('① 开关：再点熄灭', !('walked' in cn.togglePick(p, 'walked', 'yes')));
check('① 不认识的键不理', JSON.stringify(cn.togglePick({}, 'hack', 'x')) === '{}');
const g = cn.sheetGroups({ species: 'dog', hasMeds: true, picked: { ate: 'some', med: true } });
const on = (key) => g.find((x) => x.key === key).opts.filter((o) => o.on).map((o) => o.v).join(',');
check('① 选中态每个选项自带 on（ate=some、喂药亮）', on('ate') === 'some' && on('med') === 'yes' && on('poop') === '');
check('① 一行字的说法', cn.itemsText({ ate: 'none', walked: true, mood: 'low' }) === '没怎么吃 · 遛过了 · 没什么精神');
const now = new Date();
const v = cn.noteView({ id: 'x', at: now.toISOString(), items: { ate: 'all' }, text: '好乖', label: '' });
check('① 列表一行：没称呼叫「朋友」、点选 + 那句话、今天几点', v.who === '朋友' && v.body === '吃完了 · 「好乖」' && /^今天 \d\d:\d\d$/.test(v.when), JSON.stringify(v));
const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9, 5);
check('① 昨天的说「昨天 09:05」', cn.fmtNoteTime(y.toISOString()) === '昨天 09:05', cn.fmtNoteTime(y.toISOString()));
check('① 很早的说几月几日', /^\d+月\d+日 \d\d:\d\d$/.test(cn.fmtNoteTime(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 9, 8, 0).toISOString())));
cn.saveLabel('家人');
check('① 称呼记在本机，下次还是它', cn.savedLabel() === '家人');
cn.saveLabel('隔壁老王');
check('① 不在预设里的不记（下次回到默认）', cn.savedLabel() === '');

// —— ② pages/care/care.js 的 buildHealthView ——
let pageCfg = null;
const careCtx = loadCjs('/pages/care/care.js', {
  '/utils/care-note': cn,
  '/utils/field-chips': { careLabelFor: () => '' },
  '/utils/petMedia': { pickAnim: () => '' },
  '/utils/personas': { getPersona: () => null, getAxes: () => [], getEssays: () => [] },
  '/utils/api': {},
}, { Page: (cfg) => { pageCfg = cfg; }, wx });
const bhv = careCtx.buildHealthView;
check('② care.js 载入、拿得到 buildHealthView', typeof bhv === 'function' && !!pageCfg);
const hv = bhv({
  vaccines: [{ name: '六联', date: '2025-09-20', next: '2026-09-20', days: 5, due: '还有 5 天' }],
  deworming: [{ name: '体内驱虫', date: '2026-06-01', next: '2026-09-13', days: -2, due: '已过期 2 天' }],
  cares: [{ name: '洗澡', date: '2026-09-05', next: '', days: null, due: '' }],
  meds: [{ name: '阿莫西林', dosage: '半片', cycle: '每天两次' }],
  allergies: '鸡肉', history: '', vet: { name: '安安宠物医院', phone: '0571-88888888' },
  todo: [{ text: 'a', days: -2 }, { text: 'b', days: 5 }, { text: 'c', days: null }, { text: 'd', days: 1 }],
});
const rows = hv.rows.map((r) => `${r.k}|${r.v}|${r.s}|${r.warn ? 1 : 0}`);
check('② 健康要点几行（空的病史不出、护理没下次就说哪天做的）', JSON.stringify(rows) === JSON.stringify([
  '疫苗|六联|还有 5 天|0', '驱虫|体内驱虫|已过期 2 天|1', '护理|洗澡|9月5日做的|0', '在吃的药|阿莫西林 半片|每天两次|0', '过敏 / 忌口|鸡肉||0',
]), JSON.stringify(rows));
check('② 这几天要做的先摆 3 行，其余说「还有 1 件」；暖色只给过期和 3 天内', JSON.stringify(hv.todo) === JSON.stringify([{ text: 'a', warn: true, tag: '' }, { text: 'b', warn: false, tag: '' }, { text: 'c', warn: false, tag: '' }]) && hv.todoMore === 1, JSON.stringify(hv.todo));
check('② 健康要点每行带图标（疫苗 / 驱虫 / 护理 / 药 / 过敏）', hv.rows.map((r) => r.icon).join(',') === 'vaccine,bug,comb,pill,alert', hv.rows.map((r) => r.icon).join(','));
const tags = bhv({ todo: [{ text: 'x', days: 1 }, { text: 'y', days: 2 }, { text: 'z', days: 0 }] }).todo.map((t) => t.tag).join('|');
check('② 写日期的那几条补「明天 / 后天」，「今天到期」不重复说', tags === '明天|后天|', tags);
check('② 医院电话、在不在吃药', hv.vetPhone === '0571-88888888' && hv.vetName === '安安宠物医院' && hv.hasMeds === true);
const empty = bhv(null);
check('② 老后端没有 health → 全空（页面照旧显示旧快照）', empty.rows.length === 0 && empty.todo.length === 0 && empty.hasMeds === false);

const segKeys = (d, cur) => { const r = careCtx.buildSegs(d, cur); return r.segs.map((s) => s.k + (s.on ? '*' : '')).join(','); };
const full = { hasHealth: true, healthRows: [{}], vetName: '', vetPhone: '', b: {}, hasNotes: true, personaType: 'ENFP' };
check('②b 新后端 + 有性格：照顾 / 身体 / 记录 / 急事 / 性格，默认「照顾」', segKeys(full, 'care') === 'care*,health,notes,em,persona', segKeys(full, 'care'));
const oldBackend = { hasHealth: false, healthRows: [], b: { careLine: '疫苗：…' }, hasNotes: false, personaType: '' };
check('②b 老后端 + 没性格：没有「记录」「性格」，身体靠旧快照', segKeys(oldBackend, 'care') === 'care*,health,em', segKeys(oldBackend, 'care'));
check('②b 身体一个字都没有就不出「身体」', segKeys({ hasHealth: false, healthRows: [], b: {}, hasNotes: false, personaType: '' }, 'care') === 'care*,em');
check('②b 当前那段没了（比如性格）就回到「照顾」', careCtx.buildSegs(oldBackend, 'persona').seg === 'care');
check('②b 切到「急事」：只有它亮', segKeys(full, 'em') === 'care,health,notes,em*,persona');
const sc = careCtx.splitCautions;
check('②b 「怕：…；安抚：…」拆成两条', JSON.stringify(sc('怕：打雷、吹风机；安抚：抱着摸摸下巴')) === JSON.stringify({ fear: '打雷、吹风机', soothe: '抱着摸摸下巴' }));
check('②b 拆不开就整句当「怕什么」', JSON.stringify(sc('不喜欢被抱')) === JSON.stringify({ fear: '不喜欢被抱', soothe: '' }));
const fl = careCtx.factLineOf(['柯基 · 1-3 岁', ''], careCtx.parseBasics('性别：男 · 体重：11.5kg · 绝育：未绝育'));
check('②b 名字下面一行：品种年龄 + 男孩 + 体重 + 绝育', fl === '柯基 · 1-3 岁 · 男孩 · 11.5kg · 未绝育', fl);

// —— ③ utils/bench-blocks.js「自己加一个」——
const mem = { layout: {}, data: {}, removed: {} };
const fakeStore = {
  getPetData: (id) => mem.data[id] || { health: {} },
  getBenchLayout: (id) => (mem.layout[id] ? mem.layout[id].slice() : null),
  setBenchLayout: (id, t) => { mem.layout[id] = t.slice(); },
  getBenchRemoved: (id) => mem.removed[id] || {},
  markBenchRemoved: (id, t) => { (mem.removed[id] = mem.removed[id] || {})[t] = true; },
  getBenchSuggState: () => ({ seen: {}, intro: {} }),
  bumpBenchSuggSeen: () => {},
};
// bench-blocks 顶层还 require 了 field-chips / assistant-hook（体重、接下来那几格要用）：这里按相对路径把真文件一并载进来，
//   只有本地存储（./store）换成上面的假仓库——别拿空对象顶替真依赖，那样测的就不是真文件了。
function loadReal(abs, stubs, seen = {}) {
  if (seen[abs]) return seen[abs].module.exports;
  const box = { module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, isNaN, wx };
  box.exports = box.module.exports;
  seen[abs] = box;
  box.require = (p) => {
    const hit = Object.keys(stubs).find((k) => p.endsWith(k));
    if (hit) return stubs[hit];
    const target = new URL(p.endsWith('.js') ? p : p + '.js', 'file://' + abs).pathname;
    return loadReal(target, stubs, seen);
  };
  vm.runInContext(readFileSync(abs, 'utf8'), vm.createContext(box), { filename: abs });
  return box.module.exports;
}
const bench = loadReal(MP + '/utils/bench-blocks.js', { '/store': fakeStore });
const d0 = new Date(); d0.setHours(0, 0, 0, 0);
const ymd = (n) => { const t = new Date(d0.getTime() + n * 86400000); const pad = (x) => (x < 10 ? '0' + x : '' + x); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); };
mem.data.p1 = { health: { cares: [
  { id: 'a', name: '洗澡', date: ymd(-3), next: ymd(4) },
  { id: 'b', name: '刷牙', date: ymd(-1), next: ymd(2) },
  { id: 'c', name: '刷牙', date: ymd(-4), next: ymd(-1) },
  { id: 'e', name: '一个名字特别特别特别长的护理项目', date: ymd(-2), next: ymd(9) },
] } };
check('③ 「自己加一个」摆上 care:刷牙', bench.addOwnCare('p1', '刷牙') === true && mem.layout.p1.join(',') === 'due,weight,care:刷牙', JSON.stringify(mem.layout.p1));
check('③ 再加一次不重复摆', bench.addOwnCare('p1', '  刷牙 ') === false && mem.layout.p1.length === 3);
check('③ 空名字不认', bench.addOwnCare('p1', '   ') === false && bench.addOwnCare('', '刷牙') === false);
bench.addOwnCare('p1', '一个名字特别特别特别长的护理项目');
bench.addOwnCare('p1', '还没记过的');
const blocks = bench.resolveBench('p1', null, 'dog');
const own = blocks.find((b) => b.type === 'care:刷牙');
check('③ 这一格只看「刷牙」：最新那次、还有 2 天，挂护理图标', own && own.title === '刷牙' && own.hint === '还有 2 天' && own.view === 'hdue' && own.tool === true && !!own.icon, JSON.stringify(own || blocks.map((b) => b.type)));
const long = blocks.find((b) => b.type === 'care:一个名字特别特别特别长的'); // 前 12 个字
check('③ 长名字取前 12 个字当身份，照样找得到记录', long && long.hint === '还有 9 天', JSON.stringify(long || blocks.map((b) => b.type)));
const none = blocks.find((b) => b.type === 'care:还没记过的');
check('③ 还没有记录的：邀请去记一笔', none && none.hint === '还没记过 · 记一笔' && none.add === 'care', JSON.stringify(none || null));
check('③ 固定两格照旧在', blocks[0].type === 'due' && blocks[1].type === 'weight');
mem.layout.p1.push('care:');
check('③ 只有前缀没名字的脏数据直接滤掉', !bench.resolveBench('p1', null, 'dog').some((b) => b.type === 'care:'));

// —— ④ 静态核对 ——
const handlers = (wxml) => Array.from(new Set(Array.from(wxml.matchAll(/(?:bind|catch)(?:tap|input|change|load|error|longpress)="(\w+)"/g)).map((m) => m[1])));
const careWxml = readFileSync(MP + '/pages/care/care.wxml', 'utf8');
const missCare = handlers(careWxml).filter((h) => typeof pageCfg[h] !== 'function');
check('④ care.wxml 绑的方法 care.js 都有', !missCare.length, missCare.join(','));
let boardingCfg = null;
loadCjs('/pkg-shop/boarding/boarding.js', {
  '/utils/api': {}, '/utils/store': {}, '/utils/request': { request: () => Promise.resolve({}) }, '/utils/track': { track: () => {} },
  '/utils/field-chips': { CARE_GROUPS: [], careGroupsFor: () => [] }, '/utils/care-note': cn,
}, { Page: (cfg) => { boardingCfg = cfg; }, wx });
const boardingWxml = readFileSync(MP + '/pkg-shop/boarding/boarding.wxml', 'utf8');
const missBoarding = handlers(boardingWxml).filter((h) => typeof boardingCfg[h] !== 'function');
check('④ boarding.wxml 绑的方法 boarding.js 都有', !!boardingCfg && !missBoarding.length, missBoarding.join(','));
check('④ pet 页「自己加一个」有处理函数', /\n {2}onBenchAddOwn\(\) \{/.test(readFileSync(MP + '/pages/pet/pet-page.js', 'utf8')) && readFileSync(MP + '/pages/pet/pet.wxml', 'utf8').indexOf('catchtap="onBenchAddOwn"') >= 0);
check('④ inbox：照护卡两类点下去有去处', /CARE_TYPES\.indexOf\(row\.type\) >= 0 && row\.petId/.test(readFileSync(MP + '/pages/inbox/inbox.js', 'utf8')));

// 标签配平：去掉注释后按栈走一遍（自闭合的 <image …/> 这类不入栈）
function balanced(src) {
  const s = src.replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    const [, close, tag, , self] = m;
    if (self) continue;
    if (!close) { stack.push(tag); continue; }
    const top = stack.pop();
    if (top !== tag) return `期望 </${top}>，遇到 </${tag}>`;
  }
  return stack.length ? `没关上：${stack.join(',')}` : '';
}
for (const f of ['/pages/care/care.wxml', '/pkg-shop/boarding/boarding.wxml', '/pages/pet/pet.wxml', '/pages/profile/profile.wxml']) {
  const err = balanced(readFileSync(MP + f, 'utf8'));
  check(`④ ${f} 标签配平`, !err, err);
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
