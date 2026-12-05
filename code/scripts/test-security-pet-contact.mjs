// 主人联系方式对外暴露的门控用例（2026-09-02）。
//
// 为什么这条线值得一份专门的测试：判错的两个方向都很贵——
//   · 该露不露 → 捡到宠物的人扫码走进死路（正是这次改版要修的那个坑）；
//   · 不该露却露 → 主人手机号跟着每一次转发跑出去（主页那颗主按钮就是分享）。
// 用例直接吃 lib/pet-contact.js 真文件，不在这儿手抄一遍同样的 if
// （手抄的测试只能证明手抄得对，见 PROJECT_STATUS 经验避坑「单测要吃真文件」）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/') + '/';
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n); } };

const C = await import(R + 'pet-contact.js');
const { resolveContactExposure: R2, maskPhone, lostWindowExpired, isLostActive } = C;

const PHONE = '13812345678';
const OWNER = { ownerPhone: PHONE };
const NOW = Date.parse('2026-09-02T12:00:00Z');

console.log('脱敏：');
ok('只留前三后四', maskPhone(PHONE) === '138****5678');
ok('带分隔符也认', maskPhone('138-1234-5678') === '138****5678');
ok('位数不够宁可不显示，不给能反推的半截号', maskPhone('12345') === '');
ok('空/null 不炸', maskPhone(null) === '' && maskPhone(undefined) === '');

console.log('\n走失窗口：');
ok('until 为空 = 一直开着', lostWindowExpired('', NOW) === false);
ok('未到点 = 还在广播', lostWindowExpired('2026-09-03T00:00:00Z', NOW) === false);
ok('已过点 = 失效', lostWindowExpired('2026-09-02T11:59:00Z', NOW) === true);
ok('🔴 时间解析不了 → 当作没设过期（宁可多公开一会儿，也不能把还在找的宠物的电话提前撤掉）',
  lostWindowExpired('下周三', NOW) === false);
ok('on 但已过期 → 不算在广播', isLostActive({ on: true, until: '2026-09-01T00:00:00Z' }, NOW) === false);
ok('on 且没过期 → 在广播', isLostActive({ on: true, until: '2026-09-09T00:00:00Z' }, NOW) === true);

console.log('\n🔴 分享链接（没扫牌）——一个字的联系方式都不该有：');
{
  const r = R2({ lost: { on: false, phone: PHONE, tagCall: true }, viaTag: false, ...OWNER, now: NOW });
  ok('主人填了号也不给 tagContact', r.tagContact === null);
  ok('也不给 lost', r.lost === null);
}
ok('🔴 就算 tagCall 开着，viaTag=false 也一律不给（这条挡的是"用 from=nfc 之类 URL 参数当判据"那个洞）',
  R2({ lost: { tagCall: true, phone: PHONE }, viaTag: false, ...OWNER, now: NOW }).tagContact === null);

console.log('\n扫了实体牌（常态）：');
{
  const r = R2({ lost: null, viaTag: true, ...OWNER, now: NOW });
  ok('主人从没开过走失半屏(lost=null)也能拨通 —— 这正是这次要修的死路', !!r.tagContact);
  ok('给真号码供拨号', r.tagContact.phone === PHONE);
  ok('同时给脱敏号供显示', r.tagContact.masked === '138****5678');
  ok('常态不带 lost（没走失就不该有寻宠卡）', r.lost === null);
}
ok('主人关掉了这项 → 不给', R2({ lost: { tagCall: false, phone: PHONE }, viaTag: true, ...OWNER, now: NOW }).tagContact === null);
ok('老数据没有 tagCall 键 → 按默认开（新常态）', !!R2({ lost: { on: false, phone: PHONE }, viaTag: true, ...OWNER, now: NOW }).tagContact);
ok('主人一个号都没留 → 不给（不能给一颗点了没反应的按钮）',
  R2({ lost: null, viaTag: true, ownerPhone: '', now: NOW }).tagContact === null);
ok('主人信息没填，回退用走失半屏里填的号',
  R2({ lost: { phone: PHONE }, viaTag: true, ownerPhone: '', now: NOW }).tagContact?.phone === PHONE);
ok('主人信息优先于走失半屏的旧号（换号后身份牌要跟新）',
  R2({ lost: { phone: '13900000000' }, viaTag: true, ownerPhone: PHONE, now: NOW }).tagContact?.phone === PHONE);
ok('号码不像号码 → 不给拨号入口',
  R2({ lost: null, viaTag: true, ownerPhone: '12345', now: NOW }).tagContact === null);

console.log('\n走失开着（加强广播）：');
{
  const lost = { on: true, phone: PHONE, wechat: 'mm_demo', note: '在XX小区走失', until: '2026-09-09T00:00:00Z' };
  const r = R2({ lost, viaTag: false, ownerPhone: '', hasChip: true, now: NOW });
  ok('🔴 没扫牌的人（转发链接）也能看到 —— 走失时要的就是扩散', !!r.lost);
  ok('电话/微信/留言整份给出', r.lost.phone === PHONE && r.lost.wechat === 'mm_demo' && r.lost.note === '在XX小区走失');
  ok('芯片只给布尔不给号', r.lost.hasChip === true && r.lost.chipId === undefined);
  ok('走失态不再叠一份常态拨号', r.tagContact === null);
}
{
  const lost = { on: true, phone: PHONE, until: '2026-09-01T00:00:00Z', tagCall: true };
  const r = R2({ lost, viaTag: false, ownerPhone: PHONE, now: NOW });
  ok('🔴 到期后，转发链接立刻不再有联系方式（这就是"忘了关"的止血阀）', r.lost === null && r.tagContact === null);
  const r2 = R2({ lost, viaTag: true, ownerPhone: PHONE, now: NOW });
  ok('到期后，拿着牌扫码的人回落到常态拨号（救命能力不会一起没）', !!r2.tagContact && r2.lost === null);
}

console.log('\n走失开着、但主人把电话删了只留微信（2026-09-19 visitor-5）：');
{
  const lost = { on: true, phone: '', wechat: 'mm_demo', note: '', until: '2026-09-09T00:00:00Z' };
  const r = R2({ lost, viaTag: true, ownerPhone: PHONE, now: NOW });
  ok('拿着牌扫码的人 → 平时就有的「打给主人」不能因为开了走丢而消失', !!r.tagContact && r.tagContact.phone === PHONE);
  ok('  └ 页面只显示脱敏号', r.tagContact?.masked === '138****5678');
  ok('  └ 走丢卡照常给出（微信还在）', !!r.lost && r.lost.wechat === 'mm_demo');
  ok('  └ 🔴 lost 广播里仍然没有电话（不把号码塞进转发链接能看到的那份）', r.lost.phone === '');
  const r2 = R2({ lost, viaTag: false, ownerPhone: PHONE, now: NOW });
  ok('🔴 没扫牌（转发链接进来）→ 一律不给拨号', r2.tagContact === null && r2.lost.phone === '');
  const r3 = R2({ lost: { ...lost, tagCall: false }, viaTag: true, ownerPhone: PHONE, now: NOW });
  ok('🔴 主人关了扫牌拨号 → 走丢时也不给', r3.tagContact === null);
  ok('主人信息里没号 → 不给（不回退去用别的来源）', R2({ lost, viaTag: true, ownerPhone: '', now: NOW }).tagContact === null);
  ok('号码不像号码 → 不给拨号入口', R2({ lost, viaTag: true, ownerPhone: '12345', now: NOW }).tagContact === null);
  ok('走丢卡里留了电话 → 照旧不叠常态拨号（信息已经全了）',
    R2({ lost: { ...lost, phone: '13900000000' }, viaTag: true, ownerPhone: PHONE, now: NOW }).tagContact === null);
}

console.log('\n脏输入不炸：');
ok('lost 传数组当没有', R2({ lost: [1, 2], viaTag: true, ...OWNER, now: NOW }).tagContact?.phone === PHONE);
ok('整个参数为空不炸', R2().tagContact === null && R2().lost === null);

console.log('\n🔴 老版本小程序（1.2.1 之前）存一笔记录，不能把两个新设置翻回默认（PATCH 合并 lost · 2026-09-15）：');
{
  // 老版本不认识 tagCall / until：每存一条记录都把手上那份 lost（只有 on/phone/wechat/note）整份推上来。
  //   以前后端按缺省补 tagCall=true、until=''，再整块替换 → 新版里关掉的扫牌拨号被重新打开、24/72 小时的走丢变成一直开着。
  const { cleanProfile, mergeLostForPatch: M } = await import(R + 'pet-profile.js');
  ok('pet-profile.js 导出 mergeLostForPatch', typeof M === 'function');
  if (typeof M === 'function') {
    const X = '2026-09-03T12:00:00.000Z';
    const oldClient = (l) => ({ on: false, phone: PHONE, wechat: '', note: '', ...l }); // 老版本推上来的样子：没有 tagCall / until
    const run = (raw, old) => M(cleanProfile({ lost: raw }).lost, raw, old);
    ok('🔴 新版关了扫牌拨号，老版本存一笔 → 仍是关的',
      run(oldClient({}), { on: false, phone: PHONE, tagCall: false, until: '' }).tagCall === false);
    ok('🔴 新版开了 24 小时走丢，老版本存一笔（没动走丢）→ 到点照样关',
      run(oldClient({ on: true }), { on: true, phone: PHONE, tagCall: true, until: X }).until === X);
    ok('老版本自己打开走丢（它只会「一直开着」）→ 就是一直开着，不捡回上一次的旧时限',
      run(oldClient({ on: true }), { on: false, phone: PHONE, tagCall: true, until: '' }).until === ''
      && run(oldClient({ on: true }), { on: false, phone: PHONE, until: X }).until === '');
    ok('老版本关掉走丢 → 时限一起清掉',
      run(oldClient({ on: false }), { on: true, phone: PHONE, until: X }).until === '');
    ok('新版明确重新打开扫牌拨号 → 听新版的',
      run({ ...oldClient({}), tagCall: true, until: '' }, { tagCall: false }).tagCall === true);
    ok('新版把走丢改成一直开着（until 传空）→ 听新版的',
      run({ ...oldClient({ on: true }), tagCall: true, until: '' }, { on: true, until: X }).until === '');
    ok('库里还没有 lost（第一次写）→ 按默认：拨号开、没有时限',
      (() => { const r = run(oldClient({}), null); return r.tagCall === true && r.until === ''; })());
    ok('老版本改了电话 → 电话照改，两个新设置照旧',
      (() => { const r = run(oldClient({ on: true, phone: '13900000000' }), { on: true, phone: PHONE, tagCall: false, until: X }); return r.phone === '13900000000' && r.tagCall === false && r.until === X; })());
    ok('脏输入：清洗后没有 lost → 原样返回 null', M(null, 'x', { tagCall: false }) === null);
    ok('脏输入：库里旧值是乱的 → 当没有旧值', run(oldClient({}), 'oops').tagCall === true);
  }
  // 接线：PATCH 在拼 SQL 之前真的走了这一步（handler 要连库 + 过内容安全，这里只核源码顺序）
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(path.resolve(R, '../api/pets/[petId].js'), 'utf8');
  const iMerge = src.indexOf('mergeLostForPatch(');
  const iJson = src.indexOf('JSON.stringify(profile)');
  ok('api/pets/[petId].js 的 PATCH 先合并 lost 再写库', iMerge > 0 && iJson > iMerge);
}

console.log(`\n${fail === 0 ? '全绿' : '有红'}：${pass} 过 / ${fail} 挂`);
process.exit(fail === 0 ? 0 : 1);
