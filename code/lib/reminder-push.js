// lib/reminder-push.js — 把一条成长提醒通过微信【一次性订阅消息】推给主人（手机服务通知）。
//   字段：thing5=宠物名称、thing6=温馨提示（各 ≤20 字，超长微信直接报 47003）。
//   点通知 → 跳对话页由「豆豆主动提醒」分段展开——手机通知只是短提示，完整对话在小程序里。
import { sendSubscribeMessage } from './wx-subscribe.js';

// 模板 id 不敏感，直接内置；留环境变量覆盖口，换模板不用改码。
const TEMPLATE_ID = (process.env.REMINDER_TMPL_GROWTH || 'Qp94Scxjs7ypw6k5TvMf-ePWo8EHGoHYcT-ymVBD-nI').trim();

// thing 字段 ≤20 字：去空白 + 截断保护。
function clip20(s) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 20); }

//   🔴 这一句是**用户唯一看得见的字**：通知栏里点不点开，全看它。所以口径跟界面文案一样严，
//      而且比界面更要紧——界面上说错还能改，通知发出去就收不回。
//   原来的写法是**通知单**：「体内外同驱已经过期 6 天了」——陈述一件他没做到的事，读起来像催账单，
//      看完只剩愧疚，没有下一步。对面那家写的是「崽崽剪指甲了吗？来记录下，下次就不会忘了」：
//      一件具体小事 + 一个台阶。差别不在"温柔"，在**有没有给人一个动作**。
//   所以统一成两段：【一件具体的事】+【一个能立刻做的动作】，宠物自己开口（跟站内那条同一个人在说话），
//      不倒数罪状、不指责、不 emoji。
//   ⚠️ 事实一个字都不能软化：过期几天照写（疫苗驱虫属健康事项，含糊＝不负责，见 COPY_VOICE_PLAYBOOK 三处例外）。
//   ⚠️ 20 字是微信硬上限（超长直接 47003 发不出去）。**后半句才是"人话"那半句**，所以名字先截短、
//      宁可名字带省略号，也别让动作那半句被切掉——切掉就退回成通知单了。用例：scripts/test-reminder-lines.mjs

// 成长里程碑那一句。
export function growthLine(reminder) {
  const ms = reminder && reminder.milestone ? String(reminder.milestone).replace(/\s/g, '') : '';
  if (ms) return clip20(`我到${ms}啦，来看看要注意什么`);
  return '我有件养护小事想提醒你';
}

// 疫苗 / 驱虫 / 周期护理到期那一句。days：负=已过期、0=今天、正=还有几天。
export function dueLine(item) {
  const name = String((item && item.name) || '').trim() || '有件事';
  const days = Number(item && item.days);
  const head = name.length > 6 ? (name.slice(0, 6) + '…') : name;
  if (!Number.isFinite(days)) return clip20(`${head}快到时间啦，帮我记着`);
  if (days < 0) return clip20(`${head}过期${Math.min(99, -days)}天啦，帮我补上`);
  if (days === 0) return clip20(`今天轮到${head}啦，别忘了我`);
  return clip20(`${head}还有${days}天，记得帮我安排`);
}

// 默认养护日程那一句（句子写死在 lib/routine-care.js 的条目里，这里只负责截断兜底）。
export function routineLine(item) {
  return clip20((item && item.line) || '有件养护小事想提醒你');
}

// 节气 / 节假日 / 生日那一句（句子写死在 lib/calendar-moments.js 里，这里只负责截断兜底）。
export function momentLine(item) {
  return clip20((item && item.line) || '有件养护小事想提醒你');
}

// 照护卡快到期那一句。
export function boardingLine(daysLeft) {
  const d = Math.max(1, Number(daysLeft) || 1);
  return clip20(`我的照护卡还有${d}天到期，接回家了就收掉`);
}

// 发一条成长提醒推送。openid=收件人；pet=宠物（取 name/id）；reminder=引擎产出（取 milestone）。
//   返回 sendSubscribeMessage 的结果 { ok, reason?, errcode? }：
//     43101 = 用户没订阅/额度用完（本次没授权额度）；47003 = 字段不匹配；no_wx_token = 云调用没放行。
export async function pushGrowthReminder(openid, pet, reminder, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  const data = {
    thing5: { value: clip20(pet && pet.name ? pet.name : 'TA') }, // 宠物名称
    thing6: { value: growthLine(reminder) },                       // 温馨提示
  };
  // 点通知落哪页：写 app.json 里的真实位置、不带开头的 /。对话页 08-18 起在分包 pkg-social、寄养卡在 pkg-shop——
  //   写成不存在的页，微信直接以 41030 拒发，上层当成「稍后重试」天天重发、一条也出不去（scripts/test-page-paths.mjs 管这件事）。
  const page = `pkg-social/assistant/assistant?petId=${encodeURIComponent((pet && pet.id) || '')}&reminder=1`;
  return sendSubscribeMessage({ openid, templateId: TEMPLATE_ID, page, data, req });
}

export { TEMPLATE_ID };
export default { pushGrowthReminder, TEMPLATE_ID };

//   🔴 这条才是整个提醒功能成立的关键：驱虫、疫苗恰恰是"不打开小程序就想不起来"的事，
//      只在 App 里显示等于没有提醒。窗口和去重由上层（cron + dedupeKey）控制，一条到期只推一次。
//   点通知落到「要按时做的」那一页，到了就能点「已经做了」，顺手排下一次。
// opts.page：点通知落哪页（不给＝主人那页「要按时做的」）。家人收的那条要落家人版首页（排 bug 5-13），由调用方给。
export async function pushDueReminder(openid, pet, item, req, opts) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  const data = {
    thing5: { value: clip20(pet && pet.name ? pet.name : 'TA') },
    thing6: { value: dueLine(item) },
  };
  const page = (opts && opts.page) || `pages/petdata/petdata?view=hdue&petId=${encodeURIComponent((pet && pet.id) || '')}`;
  return sendSubscribeMessage({ openid, templateId: TEMPLATE_ID, page, data, req });
}

// 寄养卡快到期（2026-08-09）。复用同一个「回访提醒」模板：它的两个字段就是
//   thing5=宠物名 / thing6=一句短提示，装得下这件事，不必再去公众平台注册第二个模板。
//   🔴 为什么值得推一条：卡在有效期内对任何拿到链接的人都开着、且带主人电话，
//      而主人接回宠物之后几乎不会想起来去收卡——默认 7 天里，后面那几天是纯裸奔。
//      这条提醒的目的不是催他续期，恰恰相反：是提醒他「已经接回来了就先收掉」。
export async function pushBoardingExpiring(openid, pet, daysLeft, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  const data = {
    thing5: { value: clip20(pet && pet.name ? pet.name : 'TA') },
    thing6: { value: boardingLine(daysLeft) },
  };
  // 点通知直接落到寄养卡那页：那儿能看还剩几天、能再发一次、能立刻收回。
  //   2026-09-19 M-DEEPLINK（social-3 / contract-2）：带上是哪一只。成长 / 到期两种早就带着 petId，唯独这条没带——
  //   养两只以上的人点开是「当前在看的那只」的卡，要收的那张找不到，还可能收错。
  //   只加参数不改路径（不会 41030）；认不得这个参数的老版本小程序照旧打开当前那只，不出错。
  const id = pet && pet.id ? String(pet.id) : '';
  const page = 'pkg-shop/boarding/boarding' + (id ? '?petId=' + encodeURIComponent(id) : '');
  return sendSubscribeMessage({ openid, templateId: TEMPLATE_ID, page, data, req });
}

// 一周没来（2026-09-13 · 本轮第 02 项「让主动提醒真的发出去」）。同样复用「回访提醒」模板。
//   前三种（成长 / 到期 / 寄养卡）都要这只宠物身上「有件事到了」，而大多数人既没填生日、也没记过疫苗，
//   对他们那三种永远是空的——一条提醒都收不到。这一种只看主人多久没来，给他们补上唯一的一条。
//   短提示那句由上层按物种挑好（lib/reminders.lapseTip：一件具体的养护小事，不是「快回来」），这里只负责截断发送。
//   点通知 → 落到这只宠物的主页。
// 默认养护日程（2026-09-16）。同样复用「回访提醒」模板：两个字段就是宠物名 + 一句短提示。
//   🔴 为什么值得花一张票：另外四种提醒都要「这只宠物身上有件事到了」（填过生日 / 记过疫苗驱虫 /
//      发过照护卡），大多数人一样都没有——对他们，那四种永远是空的。这一条不需要任何前置条件。
//   点通知落到这只宠物的主页（1.2.3 及更早的小程序都有这页）。等对话页支持了这种提醒，再改落点。
export async function pushRoutineReminder(openid, pet, item, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  const data = {
    thing5: { value: clip20(pet && pet.name ? pet.name : 'TA') },
    thing6: { value: routineLine(item) },
  };
  const page = (item && item.page) || `pages/pet/pet?petId=${encodeURIComponent((pet && pet.id) || '')}`;
  return sendSubscribeMessage({ openid, templateId: TEMPLATE_ID, page, data, req });
}

//   落点由 lib/calendar-moments.js 给：要出门的节日（五一 / 国庆 / 中秋国庆）落到做照护卡那页，点开就能写；
//   其余落到这只宠物的主页（对话页的 maybeShowReminder 只认 kind='growth'，落过去会开一页不提这件事的对话）。
export async function pushMomentReminder(openid, pet, item, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  const data = {
    thing5: { value: clip20(pet && pet.name ? pet.name : 'TA') },
    thing6: { value: momentLine(item) },
  };
  const page = (item && item.page) || `pages/pet/pet?petId=${encodeURIComponent((pet && pet.id) || '')}`;
  return sendSubscribeMessage({ openid, templateId: TEMPLATE_ID, page, data, req });
}

export async function pushLapseReminder(openid, pet, tip, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  const data = {
    thing5: { value: clip20(pet && pet.name ? pet.name : 'TA') },
    thing6: { value: clip20(tip || '我有件养护小事想提醒你') },
  };
  const page = `pages/pet/pet?petId=${encodeURIComponent((pet && pet.id) || '')}`;
  return sendSubscribeMessage({ openid, templateId: TEMPLATE_ID, page, data, req });
}

// 共养三条推送（2d·Seg F-推送 · 2026-10-02）：申请→主人 / 通过→家人 / 家人记一笔→主人。
//   都复用回访提醒模板（thing5 宠物名 + thing6 一句话 ≤20 字），内容是家人内部的事，不碰防走失/定位。
//   没票就 WeChat 发不出（43101）、但站内那条照旧——和扫牌一个规矩，只站内不报错（调用方 try/catch 吞）。
//   petName=thing5；tip=thing6 那句话（调用方已拼好、这里再 clip 一道）；page=点通知落哪页（必须是 app.json 里真实存在的页）。
//   以前家人打卡 / 申请 / 同意 / 记一笔都用回访提醒模板（TEMPLATE_ID），先把主人攒的票吃掉，疫苗驱虫到期那条就发不出去了。
//   直接写进默认值（和扫牌那个一样，部署时不用配环境变量）；环境变量仍可覆盖，哪天换模板不用改码。
//   必须与小程序 utils/subscribe.js 的 TMPL_FAMILY 一致——前端攒的就是这个模板的票。
//   四个关键词：作者 name1（谁做的：主人 / 称呼）· 作品名 name2（宠物名）· 更新时间 date3 · 更新内容 thing12（做了什么）
//   🔴 name 类比 thing 严：纯汉字 ≤10、纯字母 ≤20，混着按汉字算；带 emoji / 怪符号微信可能直接退（47003）。
//      所以名字一律先洗（只留汉字、字母、数字）再截，洗完是空的用兜底字（作者「家里人」、作品名「TA」）。
//   🔴 date 类要带年份（「2026年10月13日 18:05」），和扫牌那条的 time 类同一个写法。
export const FAMILY_NOTE_TMPL = (process.env.FAMILY_NOTE_TMPL || 'G91tMUZO5m_D9x_nJoQUPrhefU-YME9sCOxEeSTTuN0').trim();
const FAMILY_NOTE_FIELD_WHO = (process.env.FAMILY_NOTE_FIELD_WHO || 'name1').trim();
const FAMILY_NOTE_FIELD_PET = (process.env.FAMILY_NOTE_FIELD_PET || 'name2').trim();
const FAMILY_NOTE_FIELD_TIME = (process.env.FAMILY_NOTE_FIELD_TIME || 'date3').trim();
const FAMILY_NOTE_FIELD_TIP = (process.env.FAMILY_NOTE_FIELD_TIP || 'thing12').trim();

// 微信 name 类关键词：只留汉字 / 字母 / 数字；有汉字就按汉字算 ≤10，纯字母数字 ≤20；洗完空了用兜底。
export function wxName(s, fallback) {
  const t = String(s || '').replace(/[^\u3400-\u4dbf\u4e00-\u9fffA-Za-z0-9]/g, '');
  if (!t) return fallback;
  return /[\u3400-\u4dbf\u4e00-\u9fff]/.test(t) ? Array.from(t).slice(0, 10).join('') : t.slice(0, 20);
}

// 家人一起养的一条通知。n = { who, petName, what, at }：who＝谁做的（主人 / 称呼），what＝做了什么（≤20 字），at＝什么时候。
export async function pushFamilyNote(openid, n, page, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  if (!FAMILY_NOTE_TMPL) return { ok: false, reason: 'no_template' };
  const o = n || {};
  const data = {
    [FAMILY_NOTE_FIELD_WHO]: { value: wxName(o.who, '家里人') },
    [FAMILY_NOTE_FIELD_PET]: { value: wxName(o.petName, 'TA') },
    [FAMILY_NOTE_FIELD_TIME]: { value: scanTimeText(o.at) },
    [FAMILY_NOTE_FIELD_TIP]: { value: clip20(o.what) || '家里有养护的事更新了' },
  };
  return sendSubscribeMessage({ openid, templateId: FAMILY_NOTE_TMPL, page: page || 'pages/inbox/inbox', data, req });
}

// ── 有人扫了身份牌（T-ECHO·① 扫牌→微信通知主人 · 2026-10-01）────────────────────────
//   这是 T-ECHO 的「通电」那一步：站内「最近的问候」早就会记一条「有人来看过 TA 的牌」（不点名，
//   在 api/events echoFromEvent 里写），但主人不打开小程序就看不见。到期提醒能真推微信，这件同样该推。
//      「防走失 / 定位 / 找回」这类字——身份牌是「扫一下就能联系到主人」，不是定位找回工具。
//   🔴 不会把主人自己的扫牌推给他（守卫在 echoFromEvent 的 notify：自己的动作不通知自己）；
//      每只的推送限频也在上层（lib 不自己限，api/events 里按 pet 限）。
//
//     字段＝消息名称 {{thing1.DATA}} + 到访时间 {{time4.DATA}}。真值已写进下面的默认里（env 仍可覆盖，
//     哪天换模板不用改码）；所以部署时后台【不设 env 也能工作】，不会再因为漏配 env 退回站内。
//       TAG_SCAN_TMPL         = 模板 id（默认＝访客到访通知那个；真空了才只走站内、安全空跑）
//       TAG_SCAN_FIELD_THING  = 承载「有人扫了XX的牌」那句的关键词（thing1）
//       TAG_SCAN_FIELD_TIME   = 承载扫牌时间的关键词（time4！这个模板的时间字段是 time4，不是 time2）
export const TAG_SCAN_TMPL = (process.env.TAG_SCAN_TMPL || '33iGB-mAiL7dB2WIwumHv2vBcYelRe2js0MpeWQHHm8').trim();
const TAG_SCAN_FIELD_THING = (process.env.TAG_SCAN_FIELD_THING || 'thing1').trim();
const TAG_SCAN_FIELD_TIME = (process.env.TAG_SCAN_FIELD_TIME || 'time4').trim();

// 扫牌时间 → 「2026年10月2日 18:05」（东八区）。
//   🔴 微信 time 类字段只认【带年份的完整日期时间】（文档示例「2016年8月8日 08:08」）；只给「月日 时分」
//      不带年份会被 47003 退（这是全站第一个用 time 类的推送，现有提醒都走 thing、没有先例可照）。
function scanTimeText(at) {
  const t = at ? new Date(at) : new Date();
  const ms = t.getTime();
  const d = new Date((Number.isFinite(ms) ? ms : Date.now()) + 8 * 3600 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = d.getUTCMonth() + 1;
  const dd = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}年${mm}月${dd}日 ${hh}:${mi}`;
}

//   一句话 ≤20 字：地点短就带上（「有人在西湖断桥附近看到咪咪」），长了就不带（「有人告诉你在哪看到了咪咪」）。点开落问候页，那条能点开地图。
export async function pushSighting(openid, pet, place, at, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  if (!TAG_SCAN_TMPL) return { ok: false, reason: 'no_template' };
  const name = String((pet && pet.name) || 'TA').trim() || 'TA';
  const head = name.length > 6 ? (name.slice(0, 6) + '…') : name;
  const p = String(place || '').replace(/\s+/g, '').trim();
  const withPlace = `有人在${p}附近看到${head}`;
  const line = p && withPlace.length <= 20 ? withPlace : `有人告诉你在哪看到了${head}`;
  const data = {
    [TAG_SCAN_FIELD_THING]: { value: clip20(line) },
    [TAG_SCAN_FIELD_TIME]: { value: scanTimeText(at) },
  };
  return sendSubscribeMessage({ openid, templateId: TAG_SCAN_TMPL, page: 'pages/inbox/inbox', data, req });
}

// 发一条「有人扫了身份牌」。openid=主人；pet=取 name/id；at=扫牌时刻。
//   没配 TAG_SCAN_TMPL → { ok:false, reason:'no_template' }（站内那条已经记了，不受影响）。
export async function pushTagScan(openid, pet, at, req) {
  if (!openid) return { ok: false, reason: 'no_openid' };
  if (!TAG_SCAN_TMPL) return { ok: false, reason: 'no_template' };
  const name = String((pet && pet.name) || 'TA').trim() || 'TA';
  const head = name.length > 6 ? (name.slice(0, 6) + '…') : name;
  const data = {
    [TAG_SCAN_FIELD_THING]: { value: clip20(`有人扫了${head}的牌`) },
    [TAG_SCAN_FIELD_TIME]: { value: scanTimeText(at) },
  };
  // 点通知落到「最近的问候」那页（主包页，所有版本都有；那条不点名的问候就在这里）。
  const page = 'pages/inbox/inbox';
  return sendSubscribeMessage({ openid, templateId: TAG_SCAN_TMPL, page, data, req });
}
