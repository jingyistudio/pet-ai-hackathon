/**
 * 头顶气泡挑哪句（miniprogram/utils/pet-bubble.js）—— 吃真文件的单测
 *
 * 跑法：node scripts/test-pet-bubble.mjs
 *
 * 为什么有这份（2026-10-12 · 首页 F3）：截图自测抓到——气泡先说了到期（问候还没回来），问候回来后
 *   「有人扫了牌」顶不上去。原因是 rank 用的是「这一次列表里排第几」，两次列表里扫牌和到期都排第 0。
 *   现在每一类有固定的要紧程度，这里守住：扫牌 > 到期 > 新本领 > 没打的卡 > 家人日常 / 心心。
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

const storage = {};
const box = {
  module: { exports: {} }, Date, Math, JSON, Object, Array, String, Number,
  wx: { getStorageSync: (k) => (k in storage ? storage[k] : ''), setStorageSync: (k, v) => { storage[k] = v; } },
};
box.exports = box.module.exports;
box.require = () => ({});
vm.runInContext(readFileSync(ROOT + '/miniprogram/utils/pet-bubble.js', 'utf8'), vm.createContext(box), { filename: 'pet-bubble.js' });
const B = box.module.exports;

const due = { name: '挤肛门腺', days: 3 };
const scanItem = { id: 's1', type: 'tag_scan', petId: 'p1', isNew: true };
const postItem = { id: 'n1', type: 'family_post', petId: 'p1', isNew: true, text: '爸爸发了一条 豆丁丁 的日常', subject: { image: 'x.jpg' } };

const all = B.factsFor({ petId: 'p1', inbox: [postItem, scanItem], due, newSkills: ['趴下'], checkins: [{ kind: 'walk', done: false }], hour: 15 });
check('排序：扫牌 > 到期 > 新本领 > 没打的卡 > 家人日常', all.map((f) => f.key.split(':')[0]).join(',') === 'scan,due,skill,ck,post', all.map((f) => f.key).join(' | '));
check('rank 是每一类固定的（不随列表长短变）', all.map((f) => f.rank).join(',') === '0,1,2,3,4');

// 先回来的只有到期 → 后回来的扫牌要能顶上去（pages/pet _refreshBubble 比的就是 rank）
const first = B.factsFor({ petId: 'p1', inbox: [], due, newSkills: [], checkins: [], hour: 10 });
const later = B.factsFor({ petId: 'p1', inbox: [scanItem], due, newSkills: [], checkins: [], hour: 10 }).filter((f) => f.key !== first[0].key);
check('先说着到期，问候回来后扫牌那句更要紧（rank 更小）', first[0].key.startsWith('due:') && later[0].key.startsWith('scan:') && later[0].rank < first[0].rank, JSON.stringify([first[0].rank, later[0].rank]));

check('下午两点前不催打卡', !B.factsFor({ petId: 'p1', inbox: [], checkins: [{ kind: 'walk', done: false }], hour: 13 }).length);
B.markSaid('p1', 'scan:s1');
check('说过的那件不再说', !B.factsFor({ petId: 'p1', inbox: [scanItem], hour: 10 }).some((f) => f.key === 'scan:s1'));

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
