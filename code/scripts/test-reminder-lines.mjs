/**
 *
 * 跑法：node scripts/test-reminder-lines.mjs     （纯函数、不连库、不出网、不发任何东西）
 *
 * 这一句是**用户唯一看得见的字**，而且发出去收不回，所以按四条硬规矩逐句核：
 *   ① ≤20 字（微信 thing 字段硬上限，超一个字整条发不出去，报 47003）
 *   ② 不许被截断成半句话：每一句都要以完整的收尾结束（后半句才是"人话"那半句）
 *   ③ 有一个能立刻做的动作，不是光陈述一件他没做到的事（旧写法「已经过期 6 天了」＝催账单）
 *   ④ 0 emoji（全 App 铁律），事实不软化（过期几天照写）
 *
 * 用真名字跑最坏情况：宠物名和护理项名都可能很长（「体内外同驱」「进口四联疫苗加强针」）。
 */
import { growthLine, dueLine, boardingLine } from '../lib/reminder-push.js';
import { lapseTip } from '../lib/reminders.js';

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

// emoji（含变体选择符）；纯排版符号不算
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
// 一句完整的话该有的收尾（都是我们自己写死的结尾，被截断就对不上）
const ENDINGS = ['补上', '别忘了我', '安排', '记着', '注意什么', '收掉', '提醒你', '啦', '抱抱我', '走走吧'];

function audit(label, line) {
  const ok20 = line.length > 0 && line.length <= 20;
  const okEnd = ENDINGS.some((e) => line.endsWith(e));
  const okEmoji = !EMOJI.test(line);
  check(`${label}：${line}`, ok20 && okEnd && okEmoji,
    `${line.length} 字${ok20 ? '' : ' ← 超了'}${okEnd ? '' : ' ← 像被截断'}${okEmoji ? '' : ' ← 有 emoji'}`);
  return ok20 && okEnd && okEmoji;
}

console.log('── 疫苗 / 驱虫 / 护理到期 ──');
// 最长的护理项名（真实：「体内外同驱」5 字；这里用更狠的 10 字压边界）
for (const name of ['驱虫', '体内外同驱', '进口四联疫苗加强针']) {
  for (const days of [-99, -6, -1, 0, 1, 3]) audit(`${name} / ${days} 天`, dueLine({ name, days }));
}
audit('没日期兜底', dueLine({ name: '体内外同驱' }));
audit('没名字兜底', dueLine({ days: -3 }));

console.log('\n── 成长里程碑 ──');
for (const ms of ['2 月龄', '6 月龄', '1 岁', '7 岁']) audit(ms, growthLine({ milestone: ms }));
audit('没月龄兜底', growthLine({}));

console.log('\n── 照护卡快到期 ──');
for (const d of [1, 2]) audit(`还有 ${d} 天`, boardingLine(d));

console.log('\n── 一周没来（挑一件具体的养护小事）──');
for (const sp of ['cat', 'dog', '龙猫', '兔子']) audit(sp, lapseTip(sp, 'seed-' + sp));

console.log('\n── 该有的立刻能做的动作 ──');
check('过期那句给了动作（帮我补上），同时照写过期天数——事实不软化',
  dueLine({ name: '狂犬疫苗', days: -6 }) === '狂犬疫苗过期6天啦，帮我补上', dueLine({ name: '狂犬疫苗', days: -6 }));
check('不再出现催账式的「已经过期…了」',
  !/已经过期\d+天了/.test(dueLine({ name: '狂犬疫苗', days: -6 })));
check('长名字优先截名字、不截后半句那半句人话',
  dueLine({ name: '进口四联疫苗加强针', days: -6 }).endsWith('，帮我补上'), dueLine({ name: '进口四联疫苗加强针', days: -6 }));
check('照护卡那句说清「接回家了就收掉」（目的是收卡，不是催续期）',
  /接回家了就收掉$/.test(boardingLine(1)), boardingLine(1));

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
