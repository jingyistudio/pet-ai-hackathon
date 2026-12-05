// lib/reminders.js — 主动养护提醒的「触发引擎 + 文案 prompt」。
//   输入：一只宠物的档案（含生日/品种/性格）+ 当天上下文（今天日期、可选天气）。
//   输出：① 该不该给这只推提醒、推哪几条（带去重锚点 dedupeKey）；② 每条给 LLM 的 prompt（宠物口吻）。
//   纯逻辑、零 DB、零网络 —— 可 node 直测；真正发不发由上层（定时任务）按订阅额度 + 去重表决定。
//
//     (a) 成长里程碑：宠物年龄跨过某档（2月/4月/6月/1岁/7岁…）且该档没推过 → 一次性提醒该阶段注意事项。
//     (b) 天气变化：上层传入判定好的天气事件（降温/高温/连续阴雨）→ 结合品种给应季养护。
//
//   🔒 医疗底线：prompt 里统一要求 LLM 结尾附「涉及病情请咨询兽医」，且只提醒不诊断（与 pet/assistant 一致）。

import { daysUntil } from './pet-facts.js';
import { milestonesFor, weatherTips, breedTraits, WEATHER_CARE, isCat, breedCare, stageOf } from './breed-care.js';

// 从档案里尽力解析「宠物年龄天数」：优先生日精确算，否则从 age 文本（"6个月"/"1岁"/"2 岁"）粗估。
export function ageInDays(pet, today) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const birthday = p.birthday || pet.birthday;
  if (birthday) {
    const d = daysUntil(birthday); // 生日在过去 → 负数；年龄 = -d
    if (d != null && d <= 0) return -d;
  }
  // 兜底：从 age 文本粗估（宁可少推也别乱推，解析不出返回 null → 不触发成长提醒）。
  const s = String(pet.age || p.age || '');
  // 🔴 2026-08-13 修的真 bug：**区间一律不认**。
  //   AI 助手补档案时给的是「1 岁以内 / 1-3 岁 / 3-7 岁 / 7 岁以上」四档，而下面的正则会抠出
  //   区间里的**上界**——实测：「1 岁以内」→ 365 天，一只 2 个月的小猫当场收到「你满 1 岁啦，
  //   绝育后代谢降两成、粮量要调低」；「3-7 岁」→ 2555 天，3 岁的壮年猫被判成老年并推「安排老年体检」。
  //   这不是"少给一条提醒"，是**给出错误的养护建议**，而且品种知识库接进来之后错得更像真的。
  //   所以：区间＝年龄不明，一律返回 null（和"生日没填"同等对待），绝不猜。
  //   要拿到能用的年龄，只能靠精确生日或「6 个月」「2 岁」这种具体值——建档流程该怎么问见
  if (/以内|以下|以上|不到|左右|大概|约|~|～|-|—|至/.test(s)) return null;
  // 2026-09-19 M-AGE（petdata-9）：建档那排年龄 chips 里有「半岁」，里面没有数字，下面两条正则都抠不出来
  //   → 一直当「年龄不明」：成长提醒收不到、品种手册还让补生日。单独认成 180 天（只认整句「半岁」，
  //   「半岁左右」已经被上面的区间规则挡掉了）。⚠️ 别为了「10 岁以上」在区间规则里开口子——
  //   那会把「7 岁以上」这种区间重新放进来；那一格由小程序存成具体值（「10 岁」）。
  let base = null;
  if (/^半\s*岁$/.test(s.trim())) base = 180;
  else {
    const mMonth = /(\d+(?:\.\d+)?)\s*个?月/.exec(s);
    const mYear = /(\d+(?:\.\d+)?)\s*(?:岁|周?年|y)/i.exec(s);
    if (mYear) base = Math.round(parseFloat(mYear[1]) * 365);
    else if (mMonth) base = Math.round(parseFloat(mMonth[1]) * 30);
  }
  if (base == null) return null;
  // 2026-09-19 M-AGE（visitor-6）：年龄文字是【写下那天】的年龄，不是今天的——以前直接当今天用，
  //   建档时点了「2 个月」的幼宠，半年后、一年后还是 2 个月，4 月龄 / 6 月龄的成长提醒永远轮不到。
  //   现在加上「写下那天到今天过了几天」。起点＝profile.ageAsOf（后台收到年龄变化那天写的北京日期），
  //   老数据没有它就用建档日 createdAt（犬舍录入台建档那天就是写年龄那天，正合适）。
  //   🔴 绝不用 updatedAt：改名、改任何资料都会刷新它，年龄会被一次次清零回「2 个月」。
  //   起点和 lib/pet-age.js（朋友主页的年龄）、小程序 assistant-hook（主人主页的年龄）是同一个，
  //   三处说的是同一只宠物的同一个年龄，别各算各的。
  return base + _ageElapsedDays(pet, p, today);
}

// 年龄文字写下以后又过了几天（算不出起点就是 0＝维持老行为）。today 给 'YYYY-MM-DD' 就用它，否则按北京时间的今天。
function _ageElapsedDays(pet, p, today) {
  const cnYmd = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
  let from = /^\d{4}-\d{2}-\d{2}$/.test(String(p.ageAsOf || '')) ? String(p.ageAsOf) : '';
  if (!from) {
    const c = pet && (pet.createdAt || pet.created_at);
    const t = c ? new Date(c).getTime() : NaN;
    if (Number.isFinite(t)) from = cnYmd(t);
  }
  if (!from) return 0;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(today || '')) ? String(today) : cnYmd(Date.now());
  const n = _daysBetween(from, to);
  return n != null && n > 0 ? n : 0;
}

// (a) 成长里程碑：返回「已达到、且在补推窗口内」的档位（可能 0 或多个；上层再按 sentKeys 去重）。
//   sentKeys＝这只宠物已经推过的 dedupeKey 集合（来自 DB 去重表）；不传＝全都算未推。
export function growthReminders(pet, today, sentKeys) {
  const days = ageInDays(pet, today);
  if (days == null) return [];
  const sent = sentKeys instanceof Set ? sentKeys : new Set(Array.isArray(sentKeys) ? sentKeys : []);
  const list = milestonesFor(pet.species);
  const out = [];
  for (const m of list) {
    // 已达到该档（年龄≥下限）且没超过补推窗口太久（避免老宠注册当天被一堆历史里程碑淹没）。
    const reached = days >= m.ageDays;
    const withinWindow = days <= m.ageDays + m.window;
    const key = `growth:${m.key}`;
    if (reached && withinWindow && !sent.has(key)) {
      // 2026-08-12：叠加品种。同样是 4 月龄，雪纳瑞该说的和金毛该说的不是一回事——
      //   品种要点和品种按钮【排在前面】，通用的往后排、补满 3 个（这一档的差异化价值全在这里）。
      const care = breedCare(pet.species, pet.breed);
      const stage = care ? stageOf(days, care.size, care.species) : null;
      const bTips = (care && stage && Array.isArray(care.stages[stage])) ? care.stages[stage] : [];
      const bTopics = (care && stage && care.topics && Array.isArray(care.topics[stage])) ? care.topics[stage] : [];
      const gTopics = Array.isArray(m.topics) ? m.topics : [];
      // 按 chip 去重，别出现两个一模一样的按钮
      const seen = new Set();
      const topics = [...bTopics, ...gTopics].filter((t) => {
        if (!t || !t.chip || !t.q || seen.has(t.chip)) return false;
        seen.add(t.chip); return true;
      }).slice(0, 3);
      out.push({
        type: 'growth',
        dedupeKey: key,
        title: `${pet.name || 'TA'}到${m.label}啦`,
        milestone: m.label,
        breed: care ? care.key : null,          // 有品种时文案可以说「你家这只是…」
        stage: stage || null,
        tips: bTips.length ? [...bTips.slice(0, 3), ...m.tips.slice(0, 2)] : m.tips,
        topics, // 引导按钮 [{chip,q}]：分段引导式对话用（点按钮走现有问答）
      });
    }
  }
  // 一次最多推一条成长提醒（挑最新达到、最接近的那档），避免一次轰炸多条。
  return out.length ? [out[out.length - 1]] : [];
}

// (b) 天气提醒：上层已判定天气事件（cold_snap/heat_wave/rainy）→ 结合品种给要点。
//   dedupeKey 带上「事件+日期段」，避免一次降温反复推（同一周同类事件只推一次由上层的 key 控制）。
export function weatherReminder(pet, event, opts) {
  if (!event || !WEATHER_CARE[event]) return null;
  const o = opts || {};
  const tips = weatherTips(pet.species, pet.breed, event);
  if (!tips.length) return null;
  const label = WEATHER_CARE[event].label;
  // 去重锚点：同一「事件 + 周期标签」只推一次。周期标签由上层给（如 '2026-W30'），不给则按事件+日期。
  const period = o.period || (o.today ? String(o.today).slice(0, 10) : '');
  return {
    type: 'weather',
    dedupeKey: `weather:${event}:${period}`,
    title: `${label}了，${pet.name || 'TA'}要注意`,
    event,
    label,
    tempFrom: o.tempFrom,
    tempTo: o.tempTo,
    tips,
  };
}

//   这条才是整个提醒功能成立的关键：驱虫、疫苗恰恰是"不打开小程序就想不起来"的事，
//   只在 App 里显示等于没提醒。数据是主人自己记的 profile.health.{vaccines,deworming,cares}。
//
//   🔑 三条口径，都跟前端对齐，别各算各的：
//   ① **同名只看最新那条**（前端 petdata.currentDueIds / bench-blocks._nextUpcoming 同款）：
//      每年一针狂犬，去年那条的 next 停在过去，不处理就会年年重复推同一件早做完的事。
//   ② **推送窗口比 App 里的窄**：App 里 14 天内就标"该做了"，但提前 14 天弹微信通知太早、
//      会被当噪音关掉；到期当天才推又来不及约医院。取【3 天内 + 已过期 7 天内】。
//   ③ **dedupeKey 带那条记录的 next 日期** → 一次到期只推一条；用户改了日期才会再推一条。
//   ⏰ **必须能传入"今天是几号"**（2026-08-09 定触发时间时发现）：容器没设 TZ、跑在 UTC，
//      而 daysUntil 用的是容器本地日期。定时器只要配在北京时间 08:00 之前（= 前一天的
//      UTC 16:00 之后），服务器眼里还停在昨天，"还有几天"整体差一天——提醒会早一天弹出来，
//      而且没人看得出是错的。所以这里接受一个 todayYmd（调用方按北京时区给），
//      **传了就用纯字符串日期算，跟容器时区彻底无关**；不传才回落到 daysUntil（保持老行为）。
const DUE_AHEAD_DAYS = 3;
// 过期还能提醒多久（2026-08-14 由 7 天放宽到 60 天）。
//   🔴 改它的理由：原来的 7 天是一条"越拖越安静"的曲线——一件事过期第 8 天起，
//      系统就再也不吭声了。而现实恰恰相反：拖得越久越该提醒（狂犬过期两个月比过期两天严重）。
//      站内那一侧本来就按 60 天算（petdata 的 OVERDUE_FLOOR_DAYS、assistant-hook 的到期扫描），
//      推送这一侧却停在 7 天——同一件事，App 里红着、微信里装作没发生，两套口径互相打脸。
//   为什么不是无限：60 天之外大概率是"早就在医院补做了、只是没回来点掉这条旧记录"，
//      继续追着推就成了骚扰（同 petdata OVERDUE_FLOOR_DAYS 的判断，两处刻意取同一个数）。
//   ⚠️ 不会因此天天推：去重键带到期日（due:kind:name:YYYY-MM-DD），同一次到期只推一条，
//      推过就落 pushed_at，之后每天扫到也只是查一下发现推过就跳过。
const DUE_OVERDUE_DAYS = 60;
function _daysBetween(fromYmd, toYmd) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromYmd || ''));
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(toYmd || ''));
  if (!a || !b) return null;
  const A = Date.UTC(+a[1], +a[2] - 1, +a[3]);
  const B = Date.UTC(+b[1], +b[2] - 1, +b[3]);
  return Math.round((B - A) / 86400000);
}
// 微信推送额度极稀缺：宠物类目只能用一次性订阅，用户每同意一次才能推一条，推完就没了。
//   所以「谁配占这张票」要有取舍（EXOTIC_PET_SUPPORT_2026-08-21 §六）：
//   异宠受益人群只占两成、且几乎不看兽医（异宠就诊病例仅 0.56%），而它们的养护项频率高得多
//   （每天称重、每天看室温、隔天换水）——放进推送会把额度一天烧光，还会被用户直接关掉通知。
//   ⚠️ 所以异宠**默认只走站内提醒**（站内那条照常生成，一条都不少）。
//   ⚠️ 猫狗的口径一个字没动，避免回归。
const PUSH_SPECIES = ['cat', 'dog'];
export function pushWorthySpecies(species) {
  const s = String(species || '').toLowerCase();
  if (/chinchilla|龙猫/.test(s)) return false;   // 「龙猫」含"猫"字但不是猫，必须先排掉
  return PUSH_SPECIES.some((k) => s.includes(k)) || /猫|犬|狗/.test(s);
}
// 「一周没来」那条提醒的短提示（2026-09-13 · 本轮第 02 项「让主动提醒真的发出去」）。
//   一件具体的养护小事、宠物自己开口，≤20 字（订阅消息 thing 字段超长微信直接报 47003）。
//   🔴 刻意不写「好久不见 / 快回来看看」：回访提醒模板是给养护提醒用的，写成拉活文案既违背模板用途，
//      也最容易让人直接关掉通知——一关，连疫苗驱虫到期那种真正要紧的提醒也一起收不到了。
//   🔴 也刻意不写「你一周没来了」：「最后一次来」是按行为记录推的，万一判错（比如那几天恰好没记上），
//      一句具体的养护小事发错了人也不冒犯；一句「你好久没来」发错了就是在指责人。
//   同一只、同一次「没来」永远挑到同一句（seed 稳定）：定时器一天可能被触发不止一次，别让同一件事换着说法推两遍。
const LAPSE_TIPS = {
  cat: ['该帮我梳梳毛啦，顺便抱抱我', '我的水碗该换新水啦', '该看看我的耳朵干不干净啦', '猫砂盆该清一清啦', '该帮我剪剪指甲啦'],
  dog: ['该帮我梳梳毛啦，顺便抱抱我', '我的水碗该换新水啦', '该看看我的耳朵干不干净啦', '该帮我剪剪指甲啦', '今天带我出去走走吧'],
  other: ['该给我换换水、清清窝啦', '该帮我称称体重啦', '该帮我看看窝里干不干净啦'],
};
export function lapseTip(species, seed) {
  const sp = String(species || '').toLowerCase();
  // 「龙猫」含"猫"字但不是猫，必须先排掉（同 pushWorthySpecies）
  const group = /chinchilla|龙猫/.test(sp) ? 'other' : (/cat|猫/.test(sp) ? 'cat' : (/dog|狗|犬/.test(sp) ? 'dog' : 'other'));
  const list = LAPSE_TIPS[group];
  let h = 0; const str = String(seed || '');
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return list[h % list.length];
}

export function dueReminders(pet, todayYmd) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const h = (p.health && typeof p.health === 'object') ? p.health : {};
  const groups = [['vaccine', h.vaccines], ['deworming', h.deworming], ['care', h.cares]];
  const out = [];
  for (const [kind, list] of groups) {
    if (!Array.isArray(list) || !list.length) continue;
    // 同名取日期最新的那条（日期一样时取列表里靠前的，和小程序 petdata.currentDueIds 的比法一致）
    //   🔴 2026-09-19 M-DUE-LATEST（petdata-10）：先在同名的【全部】记录里挑最新，再看它有没有下次日期。
    //   以前是先把没有 next 的记录滤掉再挑——主人补记一条「洗澡」、周期点了「不重复」（没有 next），
    //   档案页已经不提醒了（它在全部记录里挑最新），后台却还拿旧那条的 next 推「洗澡过期 5 天啦」。
    //   🔴 2026-10-12（首页 F2）：没有做过日期的那条按下次日期比（date || next，同小程序 field-chips.latestByName、lib/pet-facts）。
    //   「加个提醒 → 上次是哪天：不记得了」存的就是只有 next 的一条；只按 date 比它永远输给去年那条同名的——
    //   要么推去年那条的旧日子，要么（旧那条办完清了 next）干脆一条都不推。
    const latest = {};
    const when = (x) => String(x.date || x.next || '');
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const k = String(r.name || '').trim();
      if (!latest[k] || when(r) > when(latest[k])) latest[k] = r;
    }
    for (const k of Object.keys(latest)) {
      const r = latest[k];
      if (!r.next) continue;   // 最新那条没有下次日期＝这件事主人说了不用再提醒
      const days = todayYmd ? _daysBetween(todayYmd, r.next) : daysUntil(r.next); // 未来=正、今天=0、过期=负
      if (days == null || days > DUE_AHEAD_DAYS || days < -DUE_OVERDUE_DAYS) continue;
      const name = String(r.name || '').trim() || (kind === 'vaccine' ? '疫苗' : (kind === 'deworming' ? '驱虫' : '护理'));
      const overdue = days < 0;
      out.push({
        type: 'due', kind, name, days, dueDate: String(r.next).slice(0, 10),
        dedupeKey: `due:${kind}:${name}:${String(r.next).slice(0, 10)}`,
        title: overdue ? `${name}过期了` : `${name}要到时间了`,
        // 站内那条（宠物口吻，短句、不 emoji）。**刻意不走 LLM**：这句话是事实通知不是聊天，
        //   每天给每只宠物调一次大模型既慢又费钱，而且措辞越花哨越容易把日期说错。
        body: overdue
          ? `我的${name}已经过期 ${-days} 天啦，抽空帮我补上好不好。`
          : (days === 0 ? `今天该给我做${name}啦，别忘了。` : `我的${name}还有 ${days} 天就到时间了，记得帮我安排上。`),
      });
    }
  }
  // 最近的排前面（同一天有好几件时，先推最紧的那件）
  out.sort((a, b) => a.days - b.days);
  return out;
}

// 汇总：给这只宠物、这一天，算出所有待推提醒（成长 + 天气），已按去重过滤。
//   ctx = { today:'YYYY-MM-DD', weatherEvent?, tempFrom?, tempTo?, weatherPeriod?, sentKeys?:Set }
export function pendingReminders(pet, ctx) {
  const c = ctx || {};
  const sent = c.sentKeys instanceof Set ? c.sentKeys : new Set(Array.isArray(c.sentKeys) ? c.sentKeys : []);
  const out = [];
  // 成长
  for (const r of growthReminders(pet, c.today, sent)) out.push(r);
  // 天气
  if (c.weatherEvent) {
    const w = weatherReminder(pet, c.weatherEvent, {
      today: c.today, period: c.weatherPeriod, tempFrom: c.tempFrom, tempTo: c.tempTo,
    });
    if (w && !sent.has(w.dedupeKey)) out.push(w);
  }
  return out;
}

// ── 文案 prompt：把一条提醒 + 宠物性格，组成给 LLM 的 system+user，让 TA 用「宠物数字分身」口吻讲出来。──
//   复用 pet/assistant 的语气红线：第一人称、宠物口吻、温柔口语、不 emoji、结尾附咨询兽医。
//   personaLine＝'ENFJ 团宠领袖' 这类；tags＝性格标签；让不同性格的同一条提醒说出不同味道。
export function buildReminderPrompt(pet, reminder) {
  const name = pet.name || 'TA';
  const personaBits = [
    pet.personaType || pet.personaName ? `${[pet.personaType, pet.personaName].filter(Boolean).join(' ')}` : '',
    pet.personaTagline || '',
    Array.isArray(pet.tags) && pet.tags.length ? `性格标签：${pet.tags.join('、')}` : '',
  ].filter(Boolean).join('；');

  const kind = isCat(pet.species) ? '猫' : '狗';
  const scene = reminder.type === 'weather'
    ? `最近${reminder.label}了${reminder.tempFrom != null && reminder.tempTo != null ? `（气温从 ${reminder.tempFrom}℃ 到 ${reminder.tempTo}℃）` : ''}。`
    : `${name}现在到了「${reminder.milestone}」这个阶段。`;

  const system = [
    `你就是${pet.breed || kind}「${name}」本人，用第一人称、${name}自己的口吻，主动给主人发一条养护小提醒（像一条微信消息）。`,
    personaBits ? `你的性格：${personaBits}。把这个性格的味道自然带进语气里，别生硬贴标签。` : '',
    '',
    `【这次要提醒的事】${scene}`,
    `【要点（你自己的话讲，别照抄、别列 1234 硬清单，挑最重要的 2-3 点融进去）】`,
    ...reminder.tips.map((t) => `- ${t}`),
    '',
    '写作规则（必须全部遵守）：',
    `1. 第一人称，你就是${name}，用「我」说话，像 TA 在跟主人撒娇/关心地提醒，有温度、口语、大白话。`,
    '2. 60-110 字，一小段，别写成说明书、别列长清单、别分很多点。',
    '3. 不用 emoji，不用打卡/积分/连续天数式说法。',
    '4. 只提醒该注意什么，不下诊断、不说具体药名剂量；如果提到健康风险，结尾自然带一句「要是不放心就问问兽医」这类，不要生硬。',
    '5. 语气要像这只宠物的数字分身在主动关心主人，而不是客服播报或医学科普。',
    '',
    '直接输出这段话本身，不要任何前后缀、引号或解释。',
  ].filter((x) => x !== null && x !== undefined).join('\n');

  const user = reminder.type === 'weather'
    ? `用${name}的口吻，提醒主人${reminder.label}天气里该怎么照顾好${name}。`
    : `用${name}的口吻，告诉主人${name}长到「${reminder.milestone}」了，这个阶段要注意什么。`;

  return { system, user };
}

// ── 分段引导式「短招呼」prompt：只生成开头一句暖招呼(宠物口吻+性格)，不列要点。──
//   要点靠引导按钮(topics)让主人点着问、走现有问答，所以这里【故意短】，避免一进对话就一大段字。
export function buildOpenerPrompt(pet, reminder) {
  const name = pet.name || '我';
  const personaBits = [
    pet.personaType || pet.personaName ? `${[pet.personaType, pet.personaName].filter(Boolean).join(' ')}` : '',
    pet.personaTagline || '',
  ].filter(Boolean).join('；');
  const occasion = reminder.type === 'growth'
    ? `你（${pet.breed || '我'}「${name}」）刚长到「${reminder.milestone}」这个阶段。`
    : `最近${reminder.label || '天气变化'}了。`;
  const system = [
    `你就是「${name}」本人，用第一人称、TA 自己的口吻，给主人发【一句】开场招呼（像刚冒出来的一条微信）。`,
    personaBits ? `你的性格：${personaBits}。让这句话带一点这个性格的味道。` : '',
    `【场景】${occasion}`,
    '要求：',
    '1. 只写【一句话】，最多 30 个字，温柔口语像撒娇，用「我」。',
    reminder.type === 'growth' ? `2. 自然报告「我到${reminder.milestone}啦」这件事 + 一点小情绪（开心/长大了），不要讲任何养护要点、不列清单。` : '2. 自然带出这个天气，不讲养护要点。',
    '3. 不用 emoji，不用引号。直接输出这一句，别加任何前后缀。',
  ].filter(Boolean).join('\n');
  const user = reminder.type === 'growth'
    ? `用「${name}」的口吻，说一句「我长到${reminder.milestone}啦」的开场话。`
    : `用「${name}」的口吻，说一句关于最近${reminder.label}的开场话。`;
  return { system, user };
}

export default { ageInDays, growthReminders, weatherReminder, pendingReminders, buildReminderPrompt, buildOpenerPrompt };
