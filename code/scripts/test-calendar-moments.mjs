/**
 *
 * 跑法：node scripts/test-calendar-moments.mjs     （不连库、不出网、不发任何东西）
 *
 *   ① 节气：对照已知的分至时刻（误差 ≤15 分钟）；几个日子逐天核（2026 冬至是 12-22，不是交接里写的 12-21）；
 *      每年 24 个、按顺序、相邻两个隔 14–17 天
 *   ② 农历节日表：拿系统农历对一遍，差一天以内算过（新月落在半夜前后的年份系统会差一天），差得更多＝表写错了
 *      端午和夏至隔 5 天两个都说；2027 立春让给春节、秋分让给国庆；中秋国庆 2026 / 2028 合一条、2027 不合
 *   ④ 每一句：通知那句 ≤20 字、0 emoji、没有禁用词、不说「今天」、是宠物自己开口（有「我」、不自称 TA）
 *   ⑤ 个性化：柯基热天补品种那句；法斗幼犬冷天补「我还小」；老年金毛冷天补关节；春分那条只说给猫
 *   ⑥ 生日：按生日算几岁、4 天里都能说、2 月 29 日生的平年按 2 月 28 日过、今年刚出生的不过；接下来 3 天要过生日就先留名额
 *   ⑦ 一家两只：同一个日子只出一条；节日那条说给排在最前、说得上话的那只
 *   ⑧ 落点：要出门的节日到做照护卡那页，其余到宠物主页；都不带开头的 /（订阅消息的 page 规矩）
 */
import { readFileSync } from 'node:fs';
import {
  solarTerms, globalMoments, globalMomentsOn, buildMoment, momentCandidates, MOMENT_TEXTS, LUNAR_YEARS, addDays,
} from '../lib/calendar-moments.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const term = (y, k) => solarTerms(y).find((t) => t.key === k);

console.log('── ① 节气 ──');
// 已知的分至时刻（UTC，公开天文数据）：算出来的和它差 15 分钟以内
const KNOWN_AT = [
  [2024, 'chunfen', '2024-03-20T03:06Z'], [2024, 'xiazhi', '2024-06-20T20:51Z'], [2024, 'qiufen', '2024-09-22T12:44Z'], [2024, 'dongzhi', '2024-12-21T09:20Z'],
  [2025, 'chunfen', '2025-03-20T09:01Z'], [2025, 'xiazhi', '2025-06-21T02:42Z'], [2025, 'qiufen', '2025-09-22T18:19Z'], [2025, 'dongzhi', '2025-12-21T15:03Z'],
];
for (const [y, k, iso] of KNOWN_AT) {
  const diff = (term(y, k).at - Date.parse(iso)) / 60000;
  check(`${y} ${term(y, k).name} 时刻差 ${diff.toFixed(1)} 分钟`, Math.abs(diff) <= 15);
}
// 北京日期逐天核
const KNOWN_DAY = [
  [2024, 'xiazhi', '2024-06-21'], [2025, 'qiufen', '2025-09-23'], [2026, 'lichun', '2026-02-04'], [2026, 'qingming', '2026-04-05'],
  [2026, 'liqiu', '2026-08-07'], [2026, 'qiufen', '2026-09-23'], [2026, 'dongzhi', '2026-12-22'], [2027, 'lichun', '2027-02-04'],
];
for (const [y, k, d] of KNOWN_DAY) check(`${y} ${term(y, k).name} ＝ ${d}`, term(y, k).date === d, term(y, k).date);
check('2026 冬至按北京时间是 12-22（交接里写的 12-21 是按 UTC 看的）', term(2026, 'dongzhi').date === '2026-12-22');
for (const y of [2026, 2027, 2028, 2029, 2030]) {
  const ts = solarTerms(y);
  const gaps = ts.slice(1).map((t, i) => Math.round((t.at - ts[i].at) / 86400000));
  check(`${y}：24 个、从小寒到冬至按顺序、相邻隔 14–17 天`,
    ts.length === 24 && ts[0].name === '小寒' && ts[23].name === '冬至' && gaps.every((g) => g >= 14 && g <= 17) && ts.every((t) => t.date.startsWith(String(y))),
    gaps.join(','));
}
const near = [2026, 2027, 2028].flatMap((y) => solarTerms(y).filter((t) => t.nearMidnight).map((t) => t.name + t.date));
console.log(`   （2026–2028 离北京半夜不到 15 分钟、日期可能差一天的节气：${near.join(' ') || '没有'}）`);

console.log('\n── ② 农历节日表 ──');
const lunar = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'numeric', day: 'numeric' });
const icuDay = (y, md) => {
  for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += 86400000) {
    if (lunar.format(new Date(t + 4 * 3600000)) === md) return new Date(t).toISOString().slice(0, 10);
  }
  return null;
};
const HOL = { chunjie: '1-1', duanwu: '5-5', zhongqiu: '8-15' };
for (const y of LUNAR_YEARS) {
  const g = globalMoments(y);
  const has = (k) => g.find((x) => x.key === k) || (g.dropped || []).find((x) => x.key === k)
    || (k !== 'chunjie' && g.find((x) => x.key === 'shuangjie'));
  for (const [k, md] of Object.entries(HOL)) {
    const hit = has(k);
    const mine = hit && hit.key === 'shuangjie' ? (k === 'zhongqiu' ? hit.day : null) : (hit && hit.day);
    if (!mine) continue;   // 国庆合进双节后，单独的国庆没有 day 可比
    const icu = icuDay(y, md);
    const d = Math.abs(Math.round((Date.parse(mine) - Date.parse(icu)) / 86400000));
    check(`${y} ${k} 表里 ${mine}，系统农历 ${icu}`, d <= 1, d ? '（差一天：新月落在半夜前后，以官方为准）' : '');
  }
}

console.log('\n── ③ 一年里的日子 ──');
for (const y of [2026, 2027, 2028]) {
  const g = globalMoments(y);
  const clash = g.find((a, i) => g.slice(i + 1).some((b) => Math.abs(Date.parse(a.from) - Date.parse(b.from)) < 4 * 86400000));
  check(`${y}：留下 ${g.length} 个，任意两个开始说的日子都隔 4 天以上`, !clash && g.length >= 14 && g.length <= 22, clash ? clash.name : '');
}
const g26 = globalMoments(2026);
check('2026 秋分让给「中秋国庆」', g26.dropped.some((d) => d.key === 'qiufen') && g26.some((x) => x.key === 'shuangjie'));
check('2026 端午（6/16 起）和夏至（6/21 起）隔 5 天，两个都说', g26.some((x) => x.key === 'xiazhi') && g26.some((x) => x.key === 'duanwu'));
const g27 = globalMoments(2027);
check('2027 立春让给春节（隔 2 天）、秋分让给国庆（隔 3 天）', g27.dropped.some((d) => d.key === 'lichun') && g27.dropped.some((d) => d.key === 'qiufen'),
  g27.dropped.map((d) => d.name).join('、'));
check('2026 中秋国庆合一条，9/22–9/25 说（中秋 9/25 之前）',
  g26.some((x) => x.key === 'shuangjie' && x.from === '2026-09-22' && x.to === '2026-09-25') && !g26.some((x) => x.key === 'zhongqiu' || x.key === 'guoqing'));
check('2027 中秋（9/15）和国庆离得远，各说各的', globalMoments(2027).some((x) => x.key === 'zhongqiu') && globalMoments(2027).some((x) => x.key === 'guoqing'));
check('2028 中秋（10/3）落在国庆假期里，合一条，在国庆前说', globalMoments(2028).some((x) => x.key === 'shuangjie' && x.to <= '2028-09-30'));
check('元旦算在前一年：2026 年底 12/30–1/1 说', globalMomentsOn('2026-12-31').some((x) => x.key === 'yuandan') && globalMomentsOn('2027-01-01').some((x) => x.key === 'yuandan'));
check('表里没有的年份（2029）不说农历节日，节气照说',
  !globalMoments(2029).some((x) => ['chunjie', 'duanwu', 'zhongqiu', 'shuangjie'].includes(x.key)) && globalMoments(2029).some((x) => x.key === 'lidong'));

console.log('\n── ④ 每一句 ──');
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
const BANNED = /数字分身|数字孪生|数字生命|数字永生|生成|档案|数据|系统|加载|提交/;
let lines = 0;
for (const [k, m] of Object.entries(MOMENT_TEXTS)) {
  for (const sp of Object.keys(m.line)) {
    const line = m.line[sp];
    const body = m.body[sp];
    lines += 1;
    const bad = [];
    if (!(line.length > 0 && line.length <= 20)) bad.push(`通知 ${line.length} 字`);
    if (EMOJI.test(line + body + m.title)) bad.push('有 emoji');
    if (BANNED.test(line + body + m.title)) bad.push('有禁用词');
    if (/今天|今晚|明天/.test(line + body)) bad.push('说了「今天」');
    if (!/我/.test(line) || !/我/.test(body)) bad.push('不是宠物自己开口');
    if (/TA/.test(line + body)) bad.push('宠物自称 TA');
    if (!body || body.length < 20) bad.push('正文太短');
    check(`${k} / ${sp}：${line}`, !bad.length, bad.join('、'));
  }
}
check('每个日子猫狗都有句子（春分只有猫）', lines >= 36, `${lines} 句`);

console.log('\n── ⑤ 个性化 ──');
const today = '2026-11-08';   // 立冬窗口（11/7–11/10）
const lidong = globalMomentsOn(today).find((x) => x.key === 'lidong');
const corgiHot = buildMoment({ id: 'p1', name: '图图', species: 'dog', breed: '柯基', profile: {} }, globalMomentsOn('2026-05-06').find((x) => x.key === 'lixia'), '2026-05-06');
check('柯基 × 立夏：补一句「像我这样的柯基」（品种知识库里的热天要点）', /像我这样的柯基/.test(corgiHot.body), corgiHot.body.slice(-40));
const puppy = buildMoment({ id: 'p2', name: '豆包', species: 'dog', breed: '法斗', profile: { birthday: '2026-07-01' } }, lidong, today);
check('法斗幼犬 × 立冬：补品种那句 +「我还小」', /像我这样的法斗/.test(puppy.body) && /我还小，比大狗狗更怕冷/.test(puppy.body), puppy.body.slice(-50));
const senior = buildMoment({ id: 'p3', name: '大黄', species: 'dog', breed: '金毛', profile: { birthday: '2016-03-01' } }, lidong, today);
check('老年金毛 × 立冬：补关节那句', /关节/.test(senior.body), senior.body.slice(-40));
const noAge = buildMoment({ id: 'p4', name: '毛毛', species: 'cat', breed: '', profile: {} }, lidong, today);
check('没品种、没年纪：只说通用那段，不瞎补', noAge.tips.length === 1);
const chunfen = globalMomentsOn('2026-03-21').find((x) => x.key === 'chunfen');
check('春分那条只说给猫', !!buildMoment({ id: 'c', name: '咪', species: 'cat', profile: {} }, chunfen, '2026-03-21')
  && buildMoment({ id: 'd', name: '汪', species: 'dog', profile: {} }, chunfen, '2026-03-21') === null);
check('异宠不说（兔子）', buildMoment({ id: 'r', name: '兔', species: '兔子', profile: {} }, lidong, today) === null);
check('龙猫不按猫说', buildMoment({ id: 'l', name: '龙', species: '龙猫', profile: {} }, lidong, today) === null);

console.log('\n── ⑥ 生日 ──');
const bdPet = { id: 'pb', name: '年糕', species: 'cat', breed: '布偶', profile: { birthday: '2023-10-12' } };
let c = momentCandidates([bdPet], '2026-10-12');
check('生日那天：「我3岁啦，谢谢你一直陪着我」', c.list[0] && c.list[0].item.line === '我3岁啦，谢谢你一直陪着我' && c.list[0].item.dedupeKey === 'moment:birthday:2026-10-12',
  c.list[0] && c.list[0].item.line);
check('生日后第 3 天还能说、第 4 天不说了', momentCandidates([bdPet], '2026-10-15').list.some((x) => x.occ.kind === 'birthday')
  && !momentCandidates([bdPet], '2026-10-16').list.some((x) => x.occ.kind === 'birthday'));
check('生日正文不说「今天」（推失败的话第二晚才发出去）', !/今天/.test(c.list[0].item.body));
c = momentCandidates([bdPet], '2026-10-09');
check('还有 3 天过生日：先留名额（hold）', c.hold && c.hold.occ.day === '2026-10-12');
check('还有 4 天过生日：不用留（一周两条，今天发了也挤不掉生日）', !momentCandidates([bdPet], '2026-10-08').hold);
check('生日和寒露撞在一起：生日排第一', momentCandidates([{ ...bdPet, profile: { birthday: '2023-10-09' } }], '2026-10-09').list[0].occ.kind === 'birthday');
const leap = { id: 'pl', name: '闰闰', species: 'dog', profile: { birthday: '2024-02-29' } };
check('2 月 29 日生的，2027 年按 2 月 28 日过', momentCandidates([leap], '2027-02-28').list.some((x) => x.item.dedupeKey === 'moment:birthday:2027-02-28'));
check('今年刚出生的不过生日', !momentCandidates([{ id: 'n', name: '新', species: 'dog', profile: { birthday: '2026-03-01' } }], '2026-03-01').list.some((x) => x.occ.kind === 'birthday'));
check('老年的生日多一句体检', /体检/.test(momentCandidates([{ id: 's', name: '大黄', species: 'dog', breed: '金毛', profile: { birthday: '2016-11-20' } }], '2026-11-20').list[0].item.body));
check('年底看明年 1 月初的生日（12/30 → 1/2 生日也先留名额）', !!momentCandidates([{ id: 'j', name: '元元', species: 'dog', profile: { birthday: '2022-01-02' } }], '2026-12-30').hold);

console.log('\n── ⑦ 一家两只 ──');
const dog = { id: 'd1', name: '图图', species: 'dog', breed: '柯基', profile: {} };
const cat = { id: 'c1', name: '年糕', species: 'cat', breed: '布偶', profile: {} };
c = momentCandidates([dog, cat], '2026-09-23');
check('中秋国庆：一家只出一条，说给排在最前的那只', c.list.length === 1 && c.list[0].pet.id === 'd1', c.list.map((x) => x.pet.name + x.occ.name).join(','));
c = momentCandidates([dog, cat], '2027-03-22');
check('春分：狗排在前面也轮到猫说', c.list.length === 1 && c.list[0].pet.id === 'c1');
check('今天不是什么日子：一条都没有', momentCandidates([dog, cat], '2026-10-01').list.length === 0);

console.log('\n── ⑧ 落点 ──');
const app = JSON.parse(readFileSync(ROOT + '/miniprogram/app.json', 'utf8'));
const pages = new Set([...(app.pages || []), ...(app.subPackages || app.subpackages || []).flatMap((s) => (s.pages || []).map((p) => s.root.replace(/\/$/, '') + '/' + p))]);
const shuang = buildMoment(dog, globalMomentsOn('2026-09-23').find((x) => x.key === 'shuangjie'), '2026-09-23');
check('中秋国庆落到做照护卡那页（带是哪一只）', shuang.page === 'pkg-shop/boarding/boarding?petId=d1', shuang.page);
check('立冬落到宠物主页', buildMoment(dog, lidong, today).page === 'pages/pet/pet?petId=d1');
for (const p of [shuang.page, buildMoment(dog, lidong, today).page]) {
  check(`  ${p.split('?')[0]} 是 app.json 里的真页面、不带开头的 /`, pages.has(p.split('?')[0]) && !p.startsWith('/'));
}
check('去重键带那一天：同一个日子两晚都是同一个键', buildMoment(dog, lidong, '2026-11-07').dedupeKey === buildMoment(dog, lidong, '2026-11-09').dedupeKey
  && buildMoment(dog, lidong, today).dedupeKey === 'moment:lidong:2026-11-07');
check('窗口 4 天：立冬 11/7–11/10', lidong.from === '2026-11-07' && lidong.to === addDays('2026-11-07', 3));

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
