//   台词跟着这只宠物的真实数据换：疫苗/驱虫快到期 > 最近记过健康/饮食状况 > 档案缺关键项 > 默认。
//   带 q(点开直达提问，AI 直接开答、零打字) 或 fill(直达引导补档案)。
//   🔕 克制规则(防变吵)：同一个钩子当天点过一次 → 当天降回安静的默认台词(markHookUsed / _quietToday)；
//     官方示例宠物(isDemo)不该调本工具——入口层自己判(demo 房不显示气泡)。
//   数据默认读本地 store(秒算、无请求)；本地缓存空(新设备/没进过养宠数据页)时可选传 serverProfile
//   (服务器 pets.profile 原样对象)兜底——不传行为不变，本地没有就自然落到默认台词，绝不报错。
const store = require('./store');
// 「同一件事只认最新那条」的口径（2026-09-19 · M-DUE-LATEST）：和档案页、「我的」页红点共用一份。
const fieldChips = require('./field-chips');

const DUE_SOON_DAYS = 14; // 与养宠数据页同口径
// 到期扫描下界（2026-07-29 修，与 petdata.js OVERDUE_FLOOR_DAYS 同口径）：原来只有上限
// `days > DUE_SOON_DAYS` 一头，一条记录过期后 days 变负数，永远满足条件——而且这里挑的是
// 「days 最小的那条」，一条过期 400 天的旧记录会永远盖过一条真正快到期的新记录，气泡/AI
// 台词就再也不会提醒真正该提醒的那件事了。过期超过 60 天不再算「到期中」，不提醒（记录还在）。
const OVERDUE_FLOOR_DAYS = 60;
const USED_KEY = 'mm_ai_hook_used'; // { '<petId>:<hookKey>': 'YYYY-MM-DD' }

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function daysUntil(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(); const mid = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((t - mid) / 86400000);
}
function daysAgo(s) { const d = daysUntil(s); return d == null ? null : -d; }

// 🔁 排 bug 4-3（2026-10-13）：首页「接下来 / 头顶那句 / 有几件到期」共用的取数口子，别各写一份。
//   这台手机和服务器对过（hydratedAt）或有没推上去的改动 → 只认本机：删光一类 / 点了「不再提醒」，
//     不再被首页手里那份服务器快照挂回来（以前「本机这一类是空的就用服务器那份」，删光的又冒出来）。
//   还没对过（新手机、刚装、还没从服务器灌下来）→ 照旧：本机这一类是空的就用服务器那份。
//   ⚠️ store.getPetData 永远给一个带 health 的空壳，不能拿「有没有 health」判断本机有没有货（第一版就错在这）。
function dueLists(petId, serverProfile) {
  const d = store.getPetData(petId) || {};
  const h = d.health || {};
  const sp = (serverProfile && typeof serverProfile === 'object') ? serverProfile.health : null;
  const sh = (sp && typeof sp === 'object' && !Array.isArray(sp)) ? sp : {};
  const seeded = Number(d.hydratedAt) > 0 || !!(d.touched && Object.keys(d.touched).length);
  const pick = (a, b) => ((Array.isArray(a) && (seeded || a.length)) ? a : (Array.isArray(b) ? b : []));
  return { vaccines: pick(h.vaccines, sh.vaccines), deworming: pick(h.deworming, sh.deworming), cares: pick(h.cares, sh.cares) };
}

// 最近的一条「到期中」疫苗/驱虫（含已过期）。返回 { tag, name, days } 或 null。
// serverProfile 可选：这台手机还没和服务器对过时，本机空着的那一类用它的 health 算（见 dueLists）。
function soonestDue(petId, serverProfile) {
  const d = store.getPetData(petId);
  const h = dueLists(petId, serverProfile);
  let best = null;
  // cares=洗澡/剪指甲/体检这类周期护理（2026-07-30 并进来）：性质跟疫苗驱虫完全一样——
  //   有周期、会忘、忘了有后果。它们以前没地方放，用户只能记脑子里。并进这一条扫描之后，
  //   「接下来」那一格成为唯一的"我该做什么"入口，不用在一堆格子里自己找。
  //   ⚠️ 只是多一个数据源，判定逻辑一个字没改（同样看 r.next、同样的 14 天窗口和 60 天过期下界）。
  // kind/id 是 2026-08-14 加的（首页「接下来」那一格要能直接「做过了」，得知道该更新哪条记录）。
  //   纯增字段，老调用方只读 tag/name/days，不受影响。
  // 🔴 2026-09-19（M-DUE-LATEST）：先过 currentDueRecords——同名只认日期最新那条（含没设下次日期的）。
  //   以前不去重：主人今年用「＋添加」补记了新的一针狂犬（最自然的记法），档案页已经不提醒了，
  //   这里还拿去年那条停在过去的 next 说「狂犬已过期 N 天」；首页「已经打了」再拿旧那条补一条今天的，
  //   把主人真实的接种日期盖掉。
  [['疫苗', 'vaccine', h.vaccines], ['驱虫', 'deworming', h.deworming], ['护理', 'care', h.cares]].forEach(([tag, kind, list]) => {
    fieldChips.currentDueRecords(list).forEach((r) => {
      if (!r || !r.next) return;
      const days = daysUntil(r.next);
      if (days == null || days > DUE_SOON_DAYS || days < -OVERDUE_FLOOR_DAYS) return;
      if (!best || days < best.days) best = { tag: tag, kind: kind, id: r.id || '', name: r.name || tag, days: days };
    });
  });
  return best;
}

// 「到期中」的有几件（首页 2026-09-16 用：有宝贝的人第一屏多一行「有 N 件养护的事到期了」）。
//      而分享卡的封面是【当前屏幕截图】（utils/share.js 的 SHARE_POSTER 留空）——
//      屏上写着「体内外同驱过期 6 天了」，就等于把自家宠物的健康记录印在发给客户的卡片上。
//      一个数字漏不了什么，"哪一件"就漏了。要改成显示具体项目之前，先把分享封面换成固定图。
//   口径与 soonestDue 完全一致（同样的 14 天窗口、60 天过期下界、同样三个数据源），只是不挑最近的那条。
function dueCount(petId, serverProfile) {
  const d = store.getPetData(petId);
  const h = dueLists(petId, serverProfile);
  let n = 0;
  [h.vaccines, h.deworming, h.cares].forEach((list) => {
    fieldChips.currentDueRecords(list).forEach((r) => { // 同名只算最新那条（2026-09-19 · M-DUE-LATEST，同 soonestDue）
      if (!r || !r.next) return;
      const days = daysUntil(r.next);
      if (days == null || days > DUE_SOON_DAYS || days < -OVERDUE_FLOOR_DAYS) return;
      n += 1;
    });
  });
  return n;
}

// 近 3 天记过健康/饮食类日记？返回该条 { type, text } 或 null（读本地日记缓存，够用且零请求）。
function recentConcernLog(petId) {
  const logs = (store.getLogs && store.getLogs(petId)) || [];
  for (let i = 0; i < logs.length && i < 20; i++) {
    const l = logs[i];
    if (!l || (l.type !== 'health' && l.type !== 'feeding')) continue;
    const ago = daysAgo(l.date);
    if (ago != null && ago >= 0 && ago <= 3) return { type: l.type, text: l.text || '' };
  }
  return null;
}

//   对话页的「补档案」小问题，点了「以后再说」以前什么都不记：首页气泡照样喊「来陪我聊聊天嘛」(fill)，
//   一点开又强制问一遍同样那几题，聊天记录里一轮轮叠。现在点过「以后再说」的那一题 30 天内不再问，
const FILL_SKIP_KEY = 'mm_ai_fill_skip'; // { '<petId>:<字段>': 时间戳 }
const FILL_SKIP_MS = 30 * 86400000;
function _skipMap() { try { return wx.getStorageSync(FILL_SKIP_KEY) || {}; } catch (e) { return {}; } }
function markFillSkipped(petId, field) {
  if (!petId || !field) return;
  try { const m = _skipMap(); m[petId + ':' + field] = Date.now(); wx.setStorageSync(FILL_SKIP_KEY, m); } catch (e) {}
}
function fillSkippedRecently(petId, field) {
  const t = Number(_skipMap()[petId + ':' + field]) || 0;
  return !!t && Date.now() - t < FILL_SKIP_MS;
}

// 物种说成人话：cat/dog 代号或中文都认；认不出返回 ''（对话页 speciesWord 同一套，气泡和对话页别判得不一样）。
function speciesKind(sp) {
  const s = String(sp || '').trim().toLowerCase();
  if (s === 'cat' || s.indexOf('猫') >= 0) return 'cat';
  if (s === 'dog' || s.indexOf('狗') >= 0 || s.indexOf('犬') >= 0) return 'dog';
  return '';
}

// 档案关键项缺了哪几项（与对话页引导填写同口径）：品种/年龄/绝育/疫苗/过敏。pet=服务端宠物对象(可空)。
// serverProfile 可选：本地缓存空时兜底看它(没传则退 pet.profile)——服务器上已填过的不再算「缺」。
//   2026-09-22：① 品种只有猫狗才算（对话页只问猫狗的品种，别的物种这一项永远补不上，气泡就永远喊 fill）；
//   ② 点过「以后再说」30 天内不算（见上 FILL_SKIP）。opts.ignoreSkip=true：主人自己要补时照算。
function missingKeys(petId, pet, serverProfile, opts) {
  pet = pet || {};
  const d = store.getPetData(petId);
  const h = (d && d.health) || {};
  const b = (d && d.basic) || {};
  const sp = (serverProfile && typeof serverProfile === 'object') ? serverProfile
    : ((pet.profile && typeof pet.profile === 'object') ? pet.profile : {});
  const sh = (sp.health && typeof sp.health === 'object') ? sp.health : {};
  const out = [];
  if (!pet.breed && speciesKind(pet.species || b.species)) out.push('breed');
  if (!pet.age && !b.birthday && !sp.birthday) out.push('age');
  if (!b.sterilized && !sp.sterilized && !h.sterilized && !sh.sterilized) out.push('sterilized');
  if (!(h.vaccines || []).length && !(sh.vaccines || []).length && !sp.vaccine) out.push('vaccine');
  if (!h.allergies && !sh.allergies && !sp.allergies) out.push('allergies');
  if (opts && opts.ignoreSkip) return out;
  return out.filter((k) => !fillSkippedRecently(petId, k));
}
function missingKeyCount(petId, pet, serverProfile, opts) {
  return missingKeys(petId, pet, serverProfile, opts).length;
}

function _usedMap() { try { return wx.getStorageSync(USED_KEY) || {}; } catch (e) { return {}; } }
function _quietToday(petId, key) { return _usedMap()[petId + ':' + key] === todayStr(); }
// 入口被点开时调：这个钩子当天不再喊，降回默认台词。
function markHookUsed(petId, key) {
  if (!petId || !key || key === 'default') return;
  try { const m = _usedMap(); m[petId + ':' + key] = todayStr(); wx.setStorageSync(USED_KEY, m); } catch (e) {}
}

// ── 成长里程碑（主动养护提醒的主页气泡侧）：与后端 lib/breed-care 同口径，只留触发所需字段。──
//   前端本地算＝气泡秒显不等网络；「已知晓」永久标记在【对话页真正展示提醒时】打（markGrowthAcked），
//   两端一致：点开对话看到提醒 → 这一档气泡不再喊；没看过就一直是待说状态（不像日常台词当天点过就安静）。
const CAT_MS = [
  { key: 'cat-2m', label: '2 月龄', d: 60, w: 45 }, { key: 'cat-4m', label: '4 月龄', d: 120, w: 45 },
  { key: 'cat-6m', label: '6 月龄', d: 180, w: 60 }, { key: 'cat-1y', label: '1 岁', d: 365, w: 60 },
  { key: 'cat-7y', label: '7 岁', d: 2555, w: 120 },
];
const DOG_MS = [
  { key: 'dog-2m', label: '2 月龄', d: 60, w: 45 }, { key: 'dog-4m', label: '4 月龄', d: 120, w: 45 },
  { key: 'dog-6m', label: '6 月龄', d: 180, w: 60 }, { key: 'dog-1y', label: '1 岁', d: 365, w: 60 },
  { key: 'dog-7y', label: '7 岁', d: 2555, w: 120 },
];
const GROWTH_ACK_KEY = 'mm_growth_ack'; // { '<petId>:<milestoneKey>': true } 永久已知晓

// ── 年龄文字怎么读（2026-09-19 · M-AGE：visitor-6 / petdata-8 / petdata-9）──────────────
//   和后端 lib/reminders.ageInDays、lib/pet-age.js 同一套规矩，三条都是踩过的：
//   ① 区间一律当「不知道」：早期 AI 小助手存过「1 岁以内 / 1-3 岁 / 3-7 岁 / 7 岁以上」四档，
//      正则会抠出上界——「1 岁以内」显示成「1 岁」、「3-7 岁」显示成「7 岁」。不猜，返回 null。
//      （正则与 lib/reminders.js 那条逐字一致；别在这里给「以上」开口子，那会把「7 岁以上」放回来。）
//   ② 「半岁」＝180 天：年龄选项里唯一没有数字的一档，以前解析不出来，等于没填。
//      新存的值已经换成「6 个月」（utils/breed-list.ageValueOf），这一条是给老数据的。
//   ③ 年龄文字是**写下那天**的年龄，要加上从那天到今天过了多少天（见 ageDaysFromText 的 anchor）。
const AGE_RANGE_RE = /以内|以下|以上|不到|左右|大概|约|~|～|-|—|至/;
function _ageTextBaseDays(text) {
  const s = String(text || '').trim();
  if (!s || AGE_RANGE_RE.test(s)) return null;
  if (s.replace(/\s/g, '') === '半岁') return 180;
  const mMonth = /(\d+(?:\.\d+)?)\s*个?月/.exec(s);
  const mYear = /(\d+(?:\.\d+)?)\s*(?:岁|周?年)/.exec(s);
  if (mYear) return Math.round(parseFloat(mYear[1]) * 365);
  if (mMonth) return Math.round(parseFloat(mMonth[1]) * 30);
  return null;
}
// 写下年龄文字的那天 → 到今天过了几天。anchor 认两种写法：「YYYY-MM-DD」（profile.ageAsOf）
//   和服务器时间串（pets.created_at，按北京时间落到哪一天，和后端同一个口径）。认不出＝0（不加，退回老做法）。
function _daysSinceAnchor(anchor) {
  const s = String(anchor || '').trim();
  if (!s) return 0;
  let ymd = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  if (!ymd) {
    const t = Date.parse(s.replace(' ', 'T')); // iOS 认不了中间带空格的时间串
    if (!isFinite(t)) return 0;
    const bj = new Date(t + 8 * 3600 * 1000);
    ymd = bj.getUTCFullYear() + '-' + pad2(bj.getUTCMonth() + 1) + '-' + pad2(bj.getUTCDate());
  }
  const d = daysUntil(ymd);
  return (d != null && d < 0) ? -d : 0;
}
// 年龄文字 → 今天的年龄天数。anchor＝写下这句话的那天：profile.ageAsOf（新后台在年龄改动时记下）
//   → 没有就用建档那天 createdAt（犬舍录入台建的宠物，建档那天就是写年龄那天）。
//   🔴 别拿 updatedAt 当起点：改名、改任何资料都会刷新它，年龄会被清零。
//   没有 anchor＝不加（和以前一样），绝不报错。
function ageDaysFromText(text, anchor) {
  const base = _ageTextBaseDays(text);
  if (base == null) return null;
  return base + _daysSinceAnchor(anchor);
}

// 本地估宠物年龄天数：优先生日精确算，否则从 age 文本粗估；都没有返回 null（不触发成长台词）。
//   opts.strict（成长里程碑用）：新后台记下 profile.ageAsOf 之前，年龄文字**不长大、「半岁」不认**，
//   和线上老后台（v98）的成长提醒算法保持一致——否则首页冒出「我到 6 月龄啦，有件事想跟你说」，
//   点进对话后台却没有这一档提醒，这句话就永远挂在那儿、点了也没下文。区间照样当不知道（老后台也是）。
function _ageDays(petId, pet, serverProfile, opts) {
  const d = store.getPetData(petId);
  const b = (d && d.basic) || {};
  const sp = (serverProfile && typeof serverProfile === 'object') ? serverProfile
    : ((pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {});
  const bd = b.birthday || sp.birthday || (pet && pet.birthday);
  const days = daysUntil(bd); // 生日在过去→负；年龄=-days
  if (days != null && days <= 0) return -days;
  const s = String((pet && pet.age) || sp.age || '');
  const asOf = String(sp.ageAsOf || '').trim();
  // 新后台（rowToPet 带 ageGrows）按建档日往上长，和它对齐就不用 strict；老后台（v98）没有这个键，照老算法（2026-09-19 总负责人合并时补）。
  if (opts && opts.strict && !asOf && !(pet && pet.ageGrows)) {
    if (s.replace(/\s/g, '') === '半岁') return null;
    return ageDaysFromText(s, '');
  }
  return ageDaysFromText(s, asOf || (pet && pet.createdAt) || '');
}
function _growthAckMap() { try { return wx.getStorageSync(GROWTH_ACK_KEY) || {}; } catch (e) { return {}; } }
function _growthAcked(petId, key) { return !!_growthAckMap()[petId + ':' + key]; }
// 对话页真正展示了某一档提醒后调：这一档主页气泡不再喊。
function markGrowthAcked(petId, key) {
  if (!petId || !key) return;
  try { const m = _growthAckMap(); m[petId + ':' + key] = true; wx.setStorageSync(GROWTH_ACK_KEY, m); } catch (e) {}
}
// 当前已达到、在补推窗口内、且没标记已知晓的【最新一档】里程碑（没有返回 null）。
function growthMilestone(petId, pet, serverProfile) {
  const days = _ageDays(petId, pet, serverProfile, { strict: true }); // strict 见 _ageDays 注释（2026-09-19）
  if (days == null) return null;
  const sp = String((pet && pet.species) || '').toLowerCase();
  const list = (sp.indexOf('cat') >= 0 || sp.indexOf('猫') >= 0) ? CAT_MS : DOG_MS;
  let hit = null;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (days >= m.d && days <= m.d + m.w && !_growthAcked(petId, m.key)) hit = m; // 取最新达到的一档
  }
  return hit;
}

// 主入口：算这只宠物现在最该说的一句话。
// 返回 { key, title, sub, bubble, q, fill }：title/sub 给卡片，bubble 给首页气泡(第一人称)，
// q=点开直达的问题(空=普通打开)，fill=true 表示直达引导补档案。
// serverProfile 可选(服务器 pets.profile 原样对象)：本地缓存空时兜底，不传行为不变。
function buildHook(petId, pet, serverProfile) {
  const name = (pet && pet.name) || '宝贝';

  const due = petId ? soonestDue(petId, serverProfile) : null;
  if (due && !_quietToday(petId, 'due')) {
    const what = due.tag === '驱虫' ? '驱虫' : '疫苗';
    const overdue = due.days < 0;
    return {
      key: 'due',
      title: overdue ? (what + '已经过期了，问问我怎么补？') : (what + '快到期了，问问我要准备什么？'),
      sub: '点开直接告诉你答案，不用再打字',
      bubble: overdue ? ('我的' + what + '过期啦…') : ('我的' + what + '快到期啦'),
      q: overdue
        ? (name + ' 的' + what + '已经过期了，现在补还来得及吗？要注意什么？')
        : (name + ' 的' + what + '快到期了，要准备什么？'),
      fill: false,
    };
  }

  const concern = petId ? recentConcernLog(petId) : null;
  if (concern && !_quietToday(petId, 'concern')) {
    return {
      key: 'concern',
      title: '最近记的那件事，要不要问问我？',
      sub: '我看过 TA 记的这些，点开直接给你建议',
      bubble: concern.type === 'feeding' ? '我最近胃口不太对…' : '我最近有点小状况…',
      q: name + ' 最近记的情况，有什么要注意的？',
      fill: false,
    };
  }

  // 成长里程碑到了（且这一档还没在对话里看过）：豆豆自己念出来，点开进对话由「主动提醒」分段展开。
  //   放在健康类(疫苗到期/近期状况)之后、补档案之前；不按当天安静——是「待说的提醒」，看过才消失。
  const ms = petId ? growthMilestone(petId, pet, serverProfile) : null;
  if (ms) {
    const lb = String(ms.label).replace(/\s/g, '');
    return {
      key: 'growth',
      milestoneKey: ms.key,
      title: '我到' + lb + '啦，有件事想跟你说',
      sub: '点开听我说说这个阶段要注意啥',
      bubble: '我到' + lb + '啦，有件事想跟你说',
      q: '', // 空 q：进对话页由「豆豆主动提醒」自己分段冒出来，不劫持成一句普通提问
      fill: false,
    };
  }

  // ⚠️ 这条不再看 _quietToday('fill')（2026-07-29 修）：以前点开一次「陪我聊几句」当天就会
  //   降回默认台词「TA 的档案我都懂」——而档案缺口(≥2 项)不会因为点开看了一眼就补上，页面
  //   下面六个格子还在写着「暂无/0/—」，这句「我都懂」立刻被戳穿。fill 是「页面此刻缺什么」
  //   的客观陈述，跟 concern(「最近记的那件事」)性质不同——concern 是"有一件新鲜事想聊"，
  //   聊完这件事就翻篇了，理应当天安静；fill 只要缺口还在就该一直提，配套是 onAskAI/
  //   onAskAssistant 不再对 due/fill 调 markHookUsed，只有 concern 还会当天静音。
  if (petId && missingKeyCount(petId, pet, serverProfile) >= 2) {
    return {
      key: 'fill',
      title: '陪我聊几句，顺手把档案补齐',
      sub: '全程点选不打字，两分钟就好',
      bubble: '来陪我聊聊天嘛',
      q: '',
      fill: true,
    };
  }

  return {
    key: 'default',
    title: '问问 AI 小助手',
    sub: name + ' 的健康、疫苗、护理，TA 的档案我都懂',
    bubble: '有什么想问我的？',
    q: '',
    fill: false,
  };
}

// ── 主页白卡上的「身份行 / 近况行」用的两个文字化 ────────────────────────────
//   放在这里而不是页面里，是为了和 TA 气泡里那些台词共用**同一套**年龄推导
//   （生日优先 → age 自由文本兜底 → 建档时点的年龄段），两处漂移过一次就再也说不清了。

// 「3 岁」/「5 个月」/「2 周」；一点都推不出来就返回空串（调用方自己决定这一段要不要渲染）。
function ageText(petId, pet, serverProfile) {
  const days = _ageDays(petId, pet, serverProfile);
  if (days == null) {
    // 生日和 age 文本都没有 → 用建档时点过的年龄段兜底（幼年/成年/老年）
    const sp = (serverProfile && typeof serverProfile === 'object') ? serverProfile
      : ((pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {});
    return String(sp.ageStage || '').trim();
  }
  if (days < 60) return Math.max(1, Math.round(days / 7)) + ' 周';
  if (days < 365) return Math.max(1, Math.round(days / 30)) + ' 个月';
  return Math.floor(days / 365) + ' 岁';  // 只到整岁：卡上一行字，不做「3 岁 4 个月」这种精度
}

// 性别一个字：'男孩子' / '女孩子' / ''（存的是 male/female 或中文，两种都认）
function sexText(petId, serverProfile) {
  const d = store.getPetData(petId);
  const raw = String(((d && d.basic) || {}).sex || (serverProfile && serverProfile.sex) || '').trim();
  if (!raw) return '';
  if (/^(male|公|男|弟弟|男孩子?)$/i.test(raw)) return '男孩子';
  if (/^(female|母|女|妹妹|女孩子?)$/i.test(raw)) return '女孩子';
  return raw;
}

// 最近一次体重「4.2kg」；本地记录优先（刚称完立刻看得到），没有再看服务器，都没有就空。
function latestWeight(petId, serverProfile) {
  const pick = (list) => {
    const arr = (Array.isArray(list) ? list : []).filter((r) => r && r.value);
    if (!arr.length) return null;
    return arr.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))[arr.length - 1];
  };
  const local = store.getPetData(petId);
  const rec = pick(local && local.health && local.health.weights)
    || pick(serverProfile && serverProfile.health && serverProfile.health.weights);
  if (rec) return String(rec.value) + 'kg';
  const flat = String((serverProfile && serverProfile.weight) || '').trim(); // 老数据的扁平文本字段
  return flat;
}

module.exports = {
  dueLists, buildHook, markHookUsed, soonestDue, dueCount, missingKeyCount, missingKeys, markFillSkipped, fillSkippedRecently, speciesKind, growthMilestone, markGrowthAcked, ageText, sexText, latestWeight, ageDaysFromText };
