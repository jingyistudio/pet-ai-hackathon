/**
 * 提醒引擎 + 推送落点 + AI 带路参数 —— 纯逻辑验收（2026-09-19 · 修复线 L11）
 *
 * 跑法：node scripts/test-reminders-engine.mjs     （不连库、不出网、不发任何东西：lib/wx-subscribe.js 被替身顶掉）
 *
 *   ① 同名取最新（M-DUE-LATEST · petdata-10）：先在同名【全部】记录里挑日期最新的那条，再看它有没有下次日期——
 *      补记一条「不重复」的洗澡之后，后台不再拿旧那条推「洗澡过期 5 天啦」；和小程序档案页 currentDueIds 挑的是同一条
 *   ② 年龄（M-AGE）：「半岁」认成 180 天；「10 岁以上」这类区间照旧不认；年龄文字会跟着长大
 *      （起点＝profile.ageAsOf，没有就建档日；绝不用 updatedAt）
 *   ③ AI 带路（M-DEEPLINK · nav-3）：query 里的每个参数，目标页 onLoad 真的会读；「换 TA 的样子」不再指候选页
 *   ④ 推送落点（M-DEEPLINK · social-3）：照护卡快到期那条也带上是哪一只
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

// 发送替身：只记下「本来会发什么」，绝不真发微信（必须在 import reminder-push 之前挂上）
const subStub = `
globalThis.__SENT__ = [];
export async function sendSubscribeMessage(o) { globalThis.__SENT__.push(o); return { ok: true, source: 'stub' }; }
export default { sendSubscribeMessage };
`;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim: subStub, targetUrl: pathToFileURL(ROOT + '/lib/wx-subscribe.js').href,
} });

const R = await import(pathToFileURL(ROOT + '/lib/reminders.js').href);
const { GOTO, resolveGoto } = await import(pathToFileURL(ROOT + '/lib/assistant-goto.js').href);
const P = await import(pathToFileURL(ROOT + '/lib/reminder-push.js').href);

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const TODAY = '2026-09-19';
const day = (n) => new Date(Date.UTC(2026, 8, 19) + n * 86400000).toISOString().slice(0, 10);
const petWith = (health) => ({ id: 'p1', name: '图图', species: 'cat', profile: { health } });
const names = (items) => items.map((x) => x.name + ':' + x.days).join(',');

console.log('── ① 同名取最新（先挑最新，再看有没有下次日期）──');
let items = R.dueReminders(petWith({ cares: [
  { id: 'c1', name: '洗澡', date: day(-35), next: day(-5) },
  { id: 'c2', name: '洗澡', date: TODAY },                       // 补记了一条、周期点了「不重复」
] }), TODAY);
check('补记一条没有下次日期的「洗澡」→ 后台不再推「洗澡过期 5 天」', items.length === 0, names(items));
items = R.dueReminders(petWith({ vaccines: [
  { id: 'v1', name: '狂犬疫苗', date: day(-400), next: day(-35) },
  { id: 'v2', name: '狂犬疫苗', date: TODAY, next: day(365) },
] }), TODAY);
check('今年用「＋添加」补了一针狂犬 → 去年那条不再提醒', items.length === 0, names(items));
items = R.dueReminders(petWith({ cares: [{ id: 'c1', name: '洗澡', date: day(-35), next: day(-5) }] }), TODAY);
check('只有旧那条 → 照样提醒（过期 5 天）', items.length === 1 && items[0].days === -5, names(items));
items = R.dueReminders(petWith({ cares: [
  { id: 'c1', name: '洗澡', date: day(-30), next: day(2) },
  { id: 'c2', name: '洗澡', date: day(-30) },
] }), TODAY);
check('同一天记了两条：取列表里靠前那条（有下次日期 → 提醒）', items.length === 1 && items[0].days === 2, names(items));
items = R.dueReminders(petWith({ cares: [
  { id: 'c2', name: '洗澡', date: day(-30) },
  { id: 'c1', name: '洗澡', date: day(-30), next: day(2) },
] }), TODAY);
check('  顺序反过来：靠前那条没有下次日期 → 不提醒', items.length === 0, names(items));
// 2026-10-12 首页 F2：「加个提醒 → 上次是哪天：不记得了」存的是只有下次日期的一条（date 空）
items = R.dueReminders(petWith({ cares: [
  { id: 'c1', name: '体检', date: day(-400), next: '' },          // 去年做过、已经办完
  { id: 'c2', name: '体检', date: '', next: day(2) },             // 今天才排的：不记得上次，2 天后
] }), TODAY);
check('「不记得了」只有下次日期那条：照样提醒，不被去年那条同名的盖掉', items.length === 1 && items[0].days === 2, names(items));
items = R.dueReminders(petWith({ vaccines: [
  { id: 'v1', name: '狂犬疫苗', date: day(-400), next: day(-35) },
  { id: 'v2', name: '狂犬疫苗', date: '', next: day(3) },
] }), TODAY);
check('  去年那条带着旧的下次日期：推新排的那天，不推旧的「过期 35 天」', items.length === 1 && items[0].days === 3, names(items));
items = R.dueReminders(petWith({ cares: [
  { id: 'c1', name: '洗澡 ', date: day(-35), next: day(-5) },
  { id: 'c2', name: '洗澡', date: TODAY },
] }), TODAY);
check('名字前后多个空格也算同一件事', items.length === 0, names(items));
items = R.dueReminders(petWith({
  deworming: [{ id: 'd1', name: '体外驱虫', date: day(-28), next: day(2) }],
  cares: [{ id: 'c1', name: '洗澡', date: day(-35), next: day(-5) }, { id: 'c2', name: '梳毛', date: TODAY }],
}), TODAY);
check('不同名字各算各的，最紧的排前面', names(items) === '洗澡:-5,体外驱虫:2', names(items));

// 和小程序档案页挑的是同一条：直接从真文件里取出 currentDueIds 来比（不在测试里手抄一遍）
{
  const src = readFileSync(ROOT + '/miniprogram/pages/petdata/petdata.js', 'utf8');
  const at = src.indexOf('function currentDueIds(');
  if (at < 0) {
    console.log('ℹ️  档案页里没找到 currentDueIds（多半已挪进公共工具）——这一组对照跳过，挪完记得把这里指过去');
  } else {
    let i = src.indexOf('{', at), depth = 0, end = -1;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) { end = i + 1; break; }
    }
    // 档案页的 currentDueIds 09-19 起转手调 utils/field-chips.latestByName（M-DUE-LATEST 前端）：把真的 field-chips 放进沙盒。
    const fcBox = { module: { exports: {} }, require: () => ({}), console, Date, Math, JSON, Object, Array, String, Number };
    fcBox.exports = fcBox.module.exports;
    vm.runInNewContext(readFileSync(ROOT + '/miniprogram/utils/field-chips.js', 'utf8'), fcBox);
    const ctx = { fieldChips: fcBox.module.exports, FC: fcBox.module.exports };
    vm.runInNewContext(src.slice(at, end) + '\nthis.currentDueIds = currentDueIds;', ctx);
    const lists = [
      [{ id: 'a', name: '洗澡', date: day(-35), next: day(-5) }, { id: 'b', name: '洗澡', date: TODAY }],
      [{ id: 'a', name: '洗澡', date: day(-30), next: day(2) }, { id: 'b', name: '洗澡', date: day(-30) }],
      [{ id: 'b', name: '洗澡', date: day(-30) }, { id: 'a', name: '洗澡', date: day(-30), next: day(2) }],
      [{ id: 'a', name: '梳毛', date: day(-9), next: day(-2) }, { id: 'b', name: '梳毛', date: day(-2), next: day(1) },
        { id: 'c', name: '剪指甲', date: day(-40), next: day(-10) }],
    ];
    lists.forEach((list, n) => {
      const cur = ctx.currentDueIds(list);
      // 档案页认为「现在有效、而且有下次日期」的那几条的下次日期
      const front = list.filter((r) => cur[r.id] && r.next).map((r) => r.next).sort().join(',');
      const back = R.dueReminders(petWith({ cares: list }), TODAY).map((x) => x.dueDate).sort().join(',');
      check(`  和档案页 currentDueIds 挑的是同一条（第 ${n + 1} 组）`, front === back, `档案页=${front || '无'} 后台=${back || '无'}`);
    });
  }
}

console.log('\n── ② 年龄 ──');
const agePet = (age, extra) => Object.assign({ id: 'x', species: 'cat', age, profile: {} }, extra || {});
check('「半岁」认成 180 天', R.ageInDays(agePet('半岁'), TODAY) === 180, String(R.ageInDays(agePet('半岁'), TODAY)));
check('  前后带空格也认', R.ageInDays(agePet(' 半岁 '), TODAY) === 180);
check('  「半岁左右」照旧当年龄不明（区间规则先挡掉）', R.ageInDays(agePet('半岁左右'), TODAY) === null);
for (const a of ['10 岁以上', '7 岁以上', '1 岁以内', '3-7 岁']) {
  check(`  「${a}」照旧不认（没给「以上」开口子）`, R.ageInDays(agePet(a), TODAY) === null, String(R.ageInDays(agePet(a), TODAY)));
}
const created120 = '2026-05-22T02:00:00.000Z';  // 北京日期 05-22，到 09-19 正好 120 天
check('建档时点了「2 个月」、过了 120 天 → 180 天（会长大了）',
  R.ageInDays(agePet('2 个月', { createdAt: created120 }), TODAY) === 180,
  String(R.ageInDays(agePet('2 个月', { createdAt: created120 }), TODAY)));
check('  建档日是 Date 对象也行（数据库直接给的）',
  R.ageInDays(agePet('2 个月', { createdAt: new Date(created120) }), TODAY) === 180);
check('  有 profile.ageAsOf 就从它算（年龄是后来才改的）',
  R.ageInDays(agePet('2 个月', { createdAt: created120, profile: { ageAsOf: day(-30) } }), TODAY) === 90,
  String(R.ageInDays(agePet('2 个月', { createdAt: created120, profile: { ageAsOf: day(-30) } }), TODAY)));
check('  改过别的资料（updatedAt 是今天）不会让年龄清零',
  R.ageInDays(agePet('2 个月', { createdAt: created120, updatedAt: TODAY + 'T01:00:00Z' }), TODAY) === 180);
check('  「半岁」也会长大', R.ageInDays(agePet('半岁', { createdAt: created120 }), TODAY) === 300);
check('  起点在今天之后（数据不对）→ 不倒着减', R.ageInDays(agePet('2 岁', { createdAt: '2026-12-01T00:00:00Z' }), TODAY) === 730);
check('  没有起点 → 维持老样子', R.ageInDays(agePet('2 岁'), TODAY) === 730);
check('  填了生日就只看生日（年龄文字和起点都不管）',
  R.ageInDays({ id: 'x', species: 'cat', age: '10 岁', createdAt: created120, profile: { birthday: '2026-07-01' } }, TODAY) > 50
  && R.ageInDays({ id: 'x', species: 'cat', age: '10 岁', createdAt: created120, profile: { birthday: '2026-07-01' } }, TODAY) < 120);
let g = R.growthReminders(Object.assign(agePet('2 个月', { createdAt: created120 }), { name: '图图' }), TODAY, new Set());
check('建档时 2 个月的小猫、过了 120 天 → 轮到「6 月龄」那档（以前永远停在 2 月龄）',
  g.length === 1 && g[0].milestone === '6 月龄', g.map((x) => x.milestone).join(','));
g = R.growthReminders(Object.assign(agePet('半岁'), { name: '图图' }), TODAY, new Set());
check('点了「半岁」的 → 有成长提醒可给了（6 月龄）', g.length === 1 && g[0].milestone === '6 月龄', g.map((x) => x.milestone).join(','));

console.log('\n── ③ AI 带路：参数名得是目标页真的会读的 ──');
// 目标页 JS 里有没有读这个参数（options.x / options && options.x / query.x）
const pageSrc = (page) => readFileSync(ROOT + '/miniprogram' + page.replace(/^\/pages\/pet\/pet$/, '/pages/pet/pet-page') + '.js', 'utf8'); // 首页逻辑 10-19 起在 pet-page.js（pet.js 只剩一行注册）
const reads = (src, key) => new RegExp(`\\b(?:options|query)\\b[^;\\n]{0,40}\\.${key}\\b`).test(src);
for (const [id, gg] of Object.entries(GOTO)) {
  if (!gg.query) continue;
  const src = pageSrc(gg.page);
  for (const kv of gg.query.split('&')) {
    const key = kv.split('=')[0];
    check(`  ${id}：${gg.page} 会读 ${key}`, reads(src, key), gg.query);
  }
}
check('「去记身体记录」落到健康「要按时做的」那段', resolveGoto('health', 'p1').url === '/pages/petdata/petdata?petId=p1&view=hdue',
  resolveGoto('health', 'p1').url);
check('「打开走失模式」会把走失半屏弹出来', resolveGoto('lost', 'p1').url === '/pages/petdata/petdata?petId=p1&lost=1',
  resolveGoto('lost', 'p1').url);
check('「换 TA 的样子」落到这只的主页、展开「TA 的样子」半屏（不再是候选页的官方咪咪）',
  resolveGoto('changeLook', 'p1').url === '/pages/pet/pet?petId=p1&look=1' && !/candidate/.test(JSON.stringify(GOTO)),
  resolveGoto('changeLook', 'p1').url);
// petId：宠物主页早就读；档案页 / 对话页 / 照护卡页由小程序那条线（L12）接上，这里只报一声不拦
for (const page of [...new Set(Object.values(GOTO).filter((x) => x.needPet).map((x) => x.page))]) {
  if (!reads(pageSrc(page), 'petId')) console.log(`ℹ️  ${page} 还不读 petId（小程序那边接上之前，多宠时落到「当前在看的那只」）`);
}

console.log('\n── ④ 推送落点带上是哪一只 ──');
await P.pushBoardingExpiring('o-1', { id: 'p 1', name: '图图' }, 1);
await P.pushDueReminder('o-1', { id: 'p 1', name: '图图' }, { name: '驱虫', days: 2 });
await P.pushGrowthReminder('o-1', { id: 'p 1', name: '图图' }, { milestone: '6 月龄' });
await P.pushBoardingExpiring('o-1', { name: '图图' }, 1);
const pages = globalThis.__SENT__.map((x) => x.page);
check('照护卡快到期：带上 petId（只加参数、路径不变）', pages[0] === 'pkg-shop/boarding/boarding?petId=p%201', pages[0]);
check('  到期 / 成长那两条照旧带着', pages[1] === 'pages/petdata/petdata?view=hdue&petId=p%201'
  && pages[2] === 'pkg-social/assistant/assistant?petId=p%201&reminder=1', pages.slice(1, 3).join(' | '));
check('  没有宠物 id 时不拼一个空的 ?petId=', pages[3] === 'pkg-shop/boarding/boarding', pages[3]);
check('  订阅消息的 page 都不带开头的 /', pages.every((p) => !p.startsWith('/')));
console.log(reads(pageSrc('/pkg-shop/boarding/boarding'), 'petId')
  ? 'ℹ️  照护卡页已经会读 petId' : 'ℹ️  照护卡页还不读 petId（小程序那边接上之前，老版本照旧打开当前那只，不出错）');

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
