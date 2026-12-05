/**
 * 默认养护日程「今晚该轮到哪一件」—— 纯逻辑验收（2026-09-16）
 *
 * 跑法：node scripts/test-routine-care.mjs     （纯函数、不连库、不出网）
 *
 * ① 没记过疫苗驱虫的，第一条永远是「帮我记一笔」（一辈子一次）——那条才是把到期提醒打着火的钥匙
 * ② 周期小事挑「拖得最久」的那件；都没拖到就一件都不发（宁可今晚不说话，也别硬找话说）
 * ③ 我们上次推过的那条要让位给别的（同一个人不会周周听同一句）
 * ④ 主人自己记过同名的 → 以他的记录为准，我们让位（否则同一件事一周被念两遍）
 * ⑤ 猫狗各自的单子不串（猫有洗猫砂盆没洗澡，狗反过来）；龙猫不按猫算；异宠不做
 * ⑥ 名字和周期逐条对得上小程序那张表（miniprogram/utils/field-chips.js 的 REMINDER_ITEMS）
 * ⑦ 每条通知那一句都 ≤20 字、没 emoji
 */
import { readFileSync } from 'node:fs';
import { ROUTINE_ITEMS, RECORD_PROMPT, speciesGroup, hasHealthRecord, pickRoutine } from '../lib/routine-care.js';

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

const TODAY = '2026-09-16';
const ago = (n) => new Date(Date.UTC(2026, 8, 16) - n * 86400000).toISOString().slice(0, 10);
const cat = (profile) => ({ id: 'p1', name: '图图', species: 'cat', profile: profile || {} });
const dog = (profile) => ({ id: 'p2', name: '崽崽', species: 'dog', profile: profile || {} });
const DONE_PROMPT = new Set(['routine:record-health']);

console.log('── ① 帮我记一笔（一辈子一次）──');
let r = pickRoutine(cat(), TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: new Set() });
check('没记过疫苗驱虫 → 第一条是「帮我记一笔」', r && r.key === 'record-health', r && r.line);
check('  落点是健康那页（能当场记）', r && /pages\/petdata\/petdata\?view=hdue/.test(r.page), r && r.page);
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: DONE_PROMPT });
check('发过一次就不再发', r && r.key !== 'record-health', r && r.key);
const withVax = cat({ health: { vaccines: [{ name: '狂犬疫苗', date: '2026-03-01', next: '2027-03-01' }] } });
check('已经记过疫苗的人根本不会收到这条',
  pickRoutine(withVax, TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: new Set() }).key !== 'record-health');
check('hasHealthRecord：记过=true、没记过=false', hasHealthRecord(withVax) === true && hasHealthRecord(cat()) === false);

console.log('\n── ② 挑拖得最久的那件 ──');
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: DONE_PROMPT });
check('建档 40 天、什么都没做过 → 梳毛（拖 33 天，和洗碗并列时取单子里靠前的）',
  r && r.key === 'groom' && r.overdue === 33, r && `${r.key} 拖 ${r.overdue} 天`);
check('  去重键带日期（同一件事下周还能再提一次）', r && r.dedupeKey === 'routine:groom:2026-09-16', r && r.dedupeKey);
check('  落点是这只宠物的主页（1.2.3 及更早的小程序都有这页）', r && /pages\/pet\/pet\?petId=/.test(r.page), r && r.page);
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(3), lastSent: {}, sentKeys: DONE_PROMPT });
check('刚建档 3 天 → 一件都没到，今晚不发（新用户不会一上来就被念）', r === null, JSON.stringify(r));
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(400), lastSent: {}, sentKeys: DONE_PROMPT });
check('养了 400 天 → 先说体检（一年一次那条抬了一级，否则永远追不上周周都在拖的梳毛）',
  r && r.key === 'checkup', r && r.key);
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(400), lastSent: { checkup: ago(30) }, sentKeys: DONE_PROMPT });
check('  体检刚说过 → 回到正常轮换', r && r.key === 'groom', r && r.key);

console.log('\n── ③ 上次推过的让位 ──');
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(40), lastSent: { groom: ago(2) }, sentKeys: DONE_PROMPT });
check('两天前刚提过梳毛 → 这次换洗食盆水盆', r && r.key === 'bowl', r && r.key);
r = pickRoutine(cat(), TODAY, { sinceYmd: ago(40), lastSent: { groom: ago(2), bowl: ago(1) }, sentKeys: DONE_PROMPT });
check('梳毛洗碗都刚提过 → 换剪指甲（30 天那档）', r && r.key === 'nail', r && r.key);
r = pickRoutine(cat(), TODAY, {
  sinceYmd: ago(40),
  lastSent: { groom: ago(2), bowl: ago(1), nail: ago(3), litterbox: ago(4), ear: ago(5) },
  sentKeys: DONE_PROMPT,
});
check('该说的这周都说过了 → 今晚一句都不说', r === null, JSON.stringify(r));

console.log('\n── ④ 主人自己记过的，以他的记录为准 ──');
const groomed = cat({ health: { cares: [{ name: '梳毛', date: ago(1) }], vaccines: [{ name: '狂犬疫苗', date: ago(9) }] } });
r = pickRoutine(groomed, TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: new Set() });
check('昨天自己记了「梳毛」→ 我们不再念梳毛', r && r.key !== 'groom', r && r.key);
check('  换成洗食盆水盆', r && r.key === 'bowl', r && r.key);
// 别的都刚做过、只有梳毛拖了 30 天 → 又轮回梳毛（自己记过不等于永远不提）
const onlyGroomDue = cat({ health: {
  vaccines: [{ name: '狂犬疫苗', date: ago(9) }],
  cares: [{ name: '梳毛', date: ago(30) }, { name: '洗食盆水盆', date: ago(1) },
    { name: '剪指甲', date: ago(1) }, { name: '洗猫砂盆', date: ago(1) }, { name: '清耳朵', date: ago(1) }, { name: '体检', date: ago(1) }],
} });
check('一个月前记过梳毛、现在又该梳了 → 照样提醒',
  pickRoutine(onlyGroomDue, TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: new Set() }).key === 'groom');

console.log('\n── ⑤ 物种 ──');
const catKeys = ROUTINE_ITEMS.cat.map((i) => i.key);
const dogKeys = ROUTINE_ITEMS.dog.map((i) => i.key);
check('猫有洗猫砂盆、没有洗澡', catKeys.includes('litterbox') && !catKeys.includes('bath'), catKeys.join(','));
check('狗有洗澡、没有洗猫砂盆', dogKeys.includes('bath') && !dogKeys.includes('litterbox'), dogKeys.join(','));
check('龙猫不按猫算', speciesGroup('龙猫') === null && speciesGroup('chinchilla') === null);
check('异宠不做默认日程（兔子 / 鹦鹉 / 蜥蜴）',
  ['rabbit', '兔子', 'bird', '鹦鹉', 'reptile'].every((s) => speciesGroup(s) === null));
check('猫狗中英文都认得出',
  speciesGroup('cat') === 'cat' && speciesGroup('猫') === 'cat'
  && speciesGroup('dog') === 'dog' && speciesGroup('金毛犬') === 'dog');
r = pickRoutine(dog(), TODAY, { sinceYmd: ago(40), lastSent: { groom: ago(1), bowl: ago(1), nail: ago(1) }, sentKeys: DONE_PROMPT });
check('狗轮得到洗澡', r && r.key === 'bath', r && r.key);
check('龙猫一条都不发', pickRoutine({ id: 'x', species: '龙猫', profile: {} }, TODAY, { sinceYmd: ago(400), sentKeys: DONE_PROMPT }) === null);

console.log('\n── ⑥ 名字和周期要对得上小程序那张表 ──');
const fc = readFileSync(new URL('../miniprogram/utils/field-chips.js', import.meta.url), 'utf8');
for (const item of [...ROUTINE_ITEMS.cat, ...ROUTINE_ITEMS.dog]) {
  const re = new RegExp(`\\{ name: '${item.name}', kind: '\\w+', days: (\\d+)`);
  const m = re.exec(fc);
  check(`  ${item.name}：小程序表里有同名项、周期都是 ${item.cycleDays} 天`,
    !!m && Number(m[1]) === item.cycleDays, m ? `小程序=${m[1]}` : '小程序表里找不到这个名字');
}

console.log('\n── ⑦ 通知那一句 ──');
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
for (const item of [...ROUTINE_ITEMS.cat, ...ROUTINE_ITEMS.dog, RECORD_PROMPT]) {
  check(`  ${item.line}`, item.line.length <= 20 && !EMOJI.test(item.line) && !EMOJI.test(item.body),
    `${item.line.length} 字`);
  check(`    ${item.name || item.key} 的站内那条是宠物在说话、带一句为什么`,
    /我|帮我|该/.test(item.body) && item.body.length >= 20 && item.body.length <= 120, `${item.body.length} 字`);
  check(`    带两个能点的问题`, Array.isArray(item.topics) && item.topics.length === 2
    && item.topics.every((t) => t.chip && t.q && t.chip.length <= 8));
}

console.log('\n── 一个人第一个月大概会收到什么（看一眼别太密）──');
{
  const seen = [];
  const lastSent = {};
  const sent = new Set();
  for (let week = 0; week < 8; week++) {
    const day = new Date(Date.UTC(2026, 8, 16) + week * 7 * 86400000).toISOString().slice(0, 10);
    const pick = pickRoutine(cat(), day, { sinceYmd: '2026-08-07', lastSent, sentKeys: sent });
    if (!pick) { seen.push('—'); continue; }
    seen.push(pick.name);
    sent.add(pick.dedupeKey);
    if (pick.key !== 'record-health') lastSent[pick.key] = day;
  }
  console.log('   第 1–8 周：' + seen.join(' · '));
  check('八周里没有连着两周说同一件事', seen.every((x, i) => i === 0 || x === '—' || x !== seen[i - 1]), seen.join(','));
}

console.log('\n── ⑨ 主人把这件接过去了：不记得了 / 不再提醒 / 自己设了下次（排 bug 4-16 · 2026-10-13）──');
{
  // 别的都刚做过，只剩梳毛可能被念
  const base = [{ name: '洗食盆水盆', date: ago(1) }, { name: '剪指甲', date: ago(1) }, { name: '洗猫砂盆', date: ago(1) }, { name: '清耳朵', date: ago(1) }, { name: '体检', date: ago(1) }];
  const withGroom = (g) => cat({ health: { vaccines: [{ name: '狂犬疫苗', date: ago(9) }], cares: base.concat([g]) } });
  const pick = (p) => pickRoutine(p, TODAY, { sinceYmd: ago(40), lastSent: {}, sentKeys: new Set() });
  check('「不记得了」（只有下次日期、没做过的日期）→ 不再念梳毛', pick(withGroom({ name: '梳毛', next: ago(-3), cycleDays: 7 })) === null);
  check('点过「不再提醒」（有周期、下次日期被清掉）→ 不再念梳毛', pick(withGroom({ name: '梳毛', date: ago(30), next: '', cycleDays: 7 })) === null);
  check('自己设了下次日期 → 交给到期提醒，默认日程不念', pick(withGroom({ name: '梳毛', date: ago(30), next: ago(-2) })) === null);
  const plain = pick(withGroom({ name: '梳毛', date: ago(30) }));
  check('只记了哪天做过（没周期没下次）→ 拖够了照样念（老规矩不变）', plain && plain.key === 'groom', plain && plain.key);
}

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
