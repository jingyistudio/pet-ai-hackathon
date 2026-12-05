/**
 * 打卡改成记录（G1 · 2026-10-12）小程序那半 —— 吃真文件的单测
 *
 * 跑法：node scripts/test-checkin-front.mjs
 *
 *   F1 卡片：今天 N 次 + 最新两条「你 18:30 · 妈妈 08:12」；0 次是「今天还没去 · 点一下」；老后台（只有 done/who/at）兜成一条
 *   F2 防重复喂：喂饭 / 喂药一小时内有人记过才问；遛弯、铲屎不问；句子「妈妈 20 分钟前刚喂过豆豆」
 *   F3 明细：自己记的能删、别人记的写「妈妈记的」；其他几件今天的情况
 *   F4 最近 7 天：今天 / 昨天 / 几月几日；「喂饭 2 次」+ 谁几点；没记的淡下去；不出连续天数 / 打分字样
 *   F5 接线：首页点卡＝记一次（不再撤回）、明细 catchtap、撤回走 remove（老后台走 undo）、7 天页注册在分包、资料页那行进 7 天页
 */
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

const box = { module: { exports: {} }, Date, Math, Number, String, Array, Object, JSON };
box.exports = box.module.exports;
vm.runInContext(readFileSync(MP + '/utils/checkin-view.js', 'utf8'), vm.createContext(box), { filename: 'checkin-view.js' });
const V = box.module.exports;

// 本地时间拼 ISO（hhmm 按手机本地时间显示）
const at = (h, m) => new Date(2026, 9, 12, h, m).toISOString();
const NOW = new Date(2026, 9, 12, 18, 50).getTime();

// F1
const feed = V.card({ kind: 'feed', label: '喂饭', count: 2, entries: [
  { id: 'a', who: '你', at: at(18, 30), mine: true }, { id: 'b', who: '妈妈', at: at(8, 12), mine: false }] });
check('F1 两次：今天 2 次、最新两条「你 18:30 · 妈妈 08:12」', feed.count === 2 && feed.sub === '你 18:30 · 妈妈 08:12' && feed.done && feed.who === '你' && feed.time === '18:30');
const three = V.card({ kind: 'walk', label: '遛弯', entries: [
  { id: 'c', who: '爸爸', at: at(21, 5) }, { id: 'd', who: '你', at: at(12, 0) }, { id: 'e', who: '妈妈', at: at(7, 40) }] });
check('F1 三次：卡上只写最新两条', three.count === 3 && three.sub === '爸爸 21:05 · 你 12:00');
const empty = V.card({ kind: 'walk', label: '遛弯', count: 0, entries: [] });
check('F1 零次：「今天还没去 · 点一下」、不算做过', empty.count === 0 && !empty.done && empty.sub === '今天还没去 · 点一下');
const old = V.card({ kind: 'feed', label: '喂饭', done: true, who: '妈妈', at: at(8, 12), mine: false });
check('F1 老后台（只有 done/who/at）：兜成一条、没有 id', old.count === 1 && old.entries[0].id === '' && old.sub === '妈妈 08:12');
check('F1 头顶气泡要的字段还在（done / who / time / doneWord / kind）', ['done', 'who', 'time', 'doneWord', 'kind'].every((k) => k in feed) && feed.doneWord === '喂了饭');

// F2
const ask = V.recentAsk(V.card({ kind: 'feed', label: '喂饭', entries: [{ id: 'x', who: '妈妈', at: at(18, 30) }] }), NOW);
check('F2 喂饭 20 分钟前妈妈喂过 → 问', ask && ask.who === '妈妈' && ask.mins === 20);
check('F2 句子「妈妈 20 分钟前刚喂过豆豆」', V.askLine('feed', '妈妈', 20, '豆豆') === '妈妈 20 分钟前刚喂过豆豆');
check('F2 喂药：「你刚刚给豆豆喂过药」', V.askLine('med', '你', 0, '豆豆') === '你刚刚给豆豆喂过药');
check('F2 一小时以外不问', V.recentAsk(V.card({ kind: 'feed', label: '喂饭', entries: [{ id: 'x', who: '妈妈', at: at(17, 40) }] }), NOW) === null);
check('F2 遛弯、铲屎不问', V.recentAsk(V.card({ kind: 'walk', label: '遛弯', entries: [{ id: 'x', who: '妈妈', at: at(18, 45) }] }), NOW) === null
  && V.recentAsk(V.card({ kind: 'litter', label: '铲屎', entries: [{ id: 'x', who: '妈妈', at: at(18, 45) }] }), NOW) === null);
check('F2 一条都没有不问', V.recentAsk(empty, NOW) === null);
check('F2 撤回条「记好了：你 18:30 喂了饭」', V.doneLine('feed', at(18, 30)) === '记好了：你 18:30 喂了饭');

// F3
const d = V.detail([feed, empty], 'feed');
check('F3 标题「今天的喂饭」、两条最新在前', d.title === '今天的喂饭' && d.rows.length === 2 && d.rows[0].time === '18:30');
check('F3 自己的能删、别人的写「妈妈记的」', d.rows[0].mine && d.rows[0].note === '' && !d.rows[1].mine && d.rows[1].note === '妈妈记的');
check('F3 其他几件：遛弯「今天还没人去」', d.others.length === 1 && d.others[0].label === '遛弯' && d.others[0].line === '今天还没人去');
check('F3 其他几件有记录时按先后写', V.detail([feed, three], 'feed').others[0].line === '妈妈 07:40 · 你 12:00 · 爸爸 21:05');

// F4
const week = V.weekRows({ today: '2026-10-12', days: [
  { day: '2026-10-12', items: [{ kind: 'feed', label: '喂饭', entries: [{ who: '妈妈', at: at(8, 12) }, { who: '你', at: at(18, 30) }] }, { kind: 'walk', label: '遛弯', entries: [] }] },
  { day: '2026-10-11', items: [{ kind: 'walk', label: '遛弯', entries: [{ who: '爸爸', at: at(7, 40) }] }] },
  { day: '2026-10-10', items: [{ kind: 'feed', label: '喂饭', entries: [] }] },
] });
check('F4 日期：今天 10 月 12 日 / 昨天 10 月 11 日 / 10 月 10 日', week.map((x) => x.label).join('|') === '今天 10 月 12 日|昨天 10 月 11 日|10 月 10 日');
check('F4 「喂饭 2 次」+「妈妈 08:12 · 你 18:30」', week[0].items[0].left === '喂饭 2 次' && week[0].items[0].right === '妈妈 08:12 · 你 18:30' && week[0].items[0].has);
check('F4 今天没去写「还没去」、以前没记写「没记」', week[0].items[1].right === '还没去' && !week[0].items[1].has && week[2].items[0].right === '没记');
const src = readFileSync(MP + '/utils/checkin-view.js', 'utf8') + readFileSync(MP + '/pkg-social/checkin-week/checkin-week.wxml', 'utf8');
check('F4 🔴 不出连续天数 / 打分 / 打卡率字样', !/连续|打卡率|分数|排名|坚持了/.test(src.replace(/\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '')));

// F5 接线
const petJs = readFileSync(MP + '/pages/pet/pet-page.js', 'utf8');
const petWxml = readFileSync(MP + '/pages/pet/pet.wxml', 'utf8');
check('F5 首页点卡只会「记一次」（不再按做没做切 check / undo）', /this\._ckRecord\(kind\)/.test(petJs) && !/const op = it\.done \? 'undo' : 'check'/.test(petJs));
check('F5 撤回 / 删：有 id 走 remove，老后台走 undo', /entryId \? api\.checkinOp\(pet\.id, 'remove'/.test(petJs) && /api\.checkinOp\(pet\.id, 'undo', \{ kind: kind \}\)/.test(petJs));
check('F5 撤回条 5 秒自己收', /setTimeout\(\(\) => this\.setData\(\{ ckUndo: null \}\), 5000\)/.test(petJs));
check('F5 卡上「明细 ›」是 catchtap（不连带记一次）', /class="ck-more" data-kind="\{\{item\.kind\}\}" catchtap="onCkDetail">明细 ›/.test(petWxml));
check('F5 防重复半屏两个按钮「不用了」「再记一次」', /catchtap="onCkAskNo">不用了</.test(petWxml) && /catchtap="onCkAskYes">再记一次</.test(petWxml));
check('F5 明细里只有自己的那条有「删掉」', /wx:if="\{\{item\.mine\}\}" class="ckd-del"[^>]*>删掉</.test(petWxml));
const app = JSON.parse(readFileSync(MP + '/app.json', 'utf8'));
const social = (app.subpackages || app.subPackages || []).find((x) => x.root === 'pkg-social');
check('F5 最近 7 天页在 pkg-social 分包（不占主包）', social && social.pages.includes('checkin-week/checkin-week')
  && ['js', 'json', 'wxml', 'wxss'].every((e) => existsSync(`${MP}/pkg-social/checkin-week/checkin-week.${e}`)));
check('F5 7 天页读 view=week', /view=week/.test(readFileSync(MP + '/pkg-social/checkin-week/checkin-week.js', 'utf8')));
const pdJs = readFileSync(MP + '/pages/petdata/petdata.js', 'utf8');
check('F5 资料页「每天的（打卡）」那行进 7 天页', /onGoCheckins\(\) \{[\s\S]{0,200}\/pkg-social\/checkin-week\/checkin-week\?petId=/.test(pdJs)
  && /最近 7 天 ›/.test(readFileSync(MP + '/pages/petdata/petdata.wxml', 'utf8')));

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
