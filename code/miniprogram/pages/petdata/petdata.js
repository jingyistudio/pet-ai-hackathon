// 养宠数据（成熟版 · 执行端 B，2026-07-01 重构）——「概览 + 点开看详情」的宠物健康 App。
//   概览一眼看状态（到期提醒 / 今日快记 / 体重·开销·疫苗·遛宠 带迷你趋势），点任一卡片进详情（曲线·账本·历史）。
//   数据挂 pets.profile：本地(store)秒显 + 后端(updatePet)同步；后端没部署也不崩不丢（dirty 防旧后端覆盖）。
//      真实宠物健康数据（体重曲线/饮食饮水/遛宠/开销）是正当实用记录、做好即成熟，这里只「记录 + 趋势」，不做打卡奖励/连胜/排名。
const api = require('../../utils/api');
const store = require('../../utils/store');
const hookUtil = require('../../utils/assistant-hook');
const { track } = require('../../utils/track');
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags'); // 「一起照顾 TA 的人」那行跟它走（2026-10-07 提审闸）
// 写入通道（2026-07-29 抽出）：mutateData/mutateHealth/pushToServer 的实现都在这，
//   主页工作台复用同一份，见该文件抬头注释。这里保留同名方法做薄封装，调用点一处不改。
const petRecords = require('../../utils/pet-records');
// 走丢求助的「还开着吗 / 什么时候自动关」——与宠物主页共用一份，别在这儿另算（见该文件抬头）。
const lostWin = require('../../utils/lost-window');
// 工作台自动上台（T-HOME 刀4，2026-07-29）：记下第一条 体重/遛宠/开销/用药/医院 →
//   对应块自动出现在首页工作台。收口在 maybeAutoAdd 一个函数里，这里只在保存成功后调它。
const benchUtil = require('../../utils/bench-blocks');
// 微信「一次性订阅」额度：用户每授权一次，服务端才能推一条。所以要在**他刚设了下次提醒**
//   那一下顺手要一次（必须用户手势内，微信硬规定）——那一刻他正想着"到时候提醒我"，最顺。
const subscribeUtil = require('../../utils/subscribe');
//   词表已抽成公共常量 utils/field-chips.js（唯一事实来源，宠物主页也用同一批词）——加词只改那里。
const fieldChips = require('../../utils/field-chips');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）
const { SPECIES_CHIPS, VACCINE_CHIPS, DEWORM_CHIPS, SEX_CHIPS, STERILIZED_CHIPS, SYMPTOM_CHIPS } = fieldChips;

// ── 各类记录的编辑表单（编辑弹层据此通用渲染，加字段只改这里）──────────────
// 字段 type：text/digit/area/date/category/select/suggest；suggest 的候选按 sug 键在 openEditor 时按物种算好。
const FORMS = {
  vaccine: { title: '疫苗记录', list: 'vaccines', fields: [
    { key: 'name', label: '疫苗名称', type: 'suggest', sug: 'vaccine', ph: '点选常见疫苗，或自己输入' },
    { key: 'date', label: '接种日期', type: 'date' },
    { key: 'next', label: '下次到期日', type: 'date', optional: true, hint: '选了疫苗会按常见周期帮你预估，可改可清；到期前会在概览提醒你' },
    { key: 'note', label: '备注', type: 'area', optional: true, ph: '如 在 XX 医院打的' },
  ] },
  deworming: { title: '驱虫记录', list: 'deworming', fields: [
    { key: 'name', label: '类型', type: 'suggest', sug: 'deworm', ph: '点选类型，或自己输入' },
    { key: 'date', label: '驱虫日期', type: 'date' },
    { key: 'next', label: '下次到期日', type: 'date', optional: true, hint: '选了类型会按常见周期帮你预估，可改可清；到期前会在概览提醒你' },
    { key: 'note', label: '备注', type: 'area', optional: true, ph: '如 用的 XX 牌' },
  ] },
  medication: { title: '用药记录', list: 'medications', fields: [
    { key: 'name', label: '药名', type: 'text', ph: '如 心丝虫预防药' },
    { key: 'dosage', label: '剂量', type: 'text', optional: true, ph: '如 1 粒 / 0.5ml' },
    { key: 'cycle', label: '周期', type: 'text', optional: true, ph: '如 每月一次 / 每天早晚' },
    { key: 'note', label: '备注', type: 'area', optional: true, ph: '' },
  ] },
  weight: { title: '体重记录', list: 'weights', fields: [
    { key: 'value', label: '体重（公斤）', type: 'digit', ph: '如 4.5' },
    { key: 'date', label: '称重日期', type: 'date' },
  ] },
  // 「TA 今天不太对劲」（2026-07-30 新增）：养宠人真正会掏手机记的那个时刻，也是去医院时
  //   🔴 医疗红线：只记【现象】，不给任何判断/建议。hint 那句话是全表单唯一的说明，
  //      刻意写成"给医生看"而不是"我们帮你分析"——判断永远留给兽医。
  // 周期护理（2026-07-30）：洗澡/剪指甲/体检…性质跟疫苗驱虫一样，选了类型就按常见周期
  //   预估「下次提醒」，到期后统一在「接下来」出现（见 assistant-hook.soonestDue）。
  //   🔴 2026-08-21 加「多久一次」(cycleDays)：在此之前，用户在「都不是？自己写一件」里
  //      写的项目**名字不在词表里 → cycleDaysFor 返回 0 → 下次日期算不出来 → 点完
  //      「已经做了」这条提醒就永远消失了**。自定义做了一半，最后一环断在周期上。
  care: { title: '记一次护理', list: 'cares', fields: [
    { key: 'name', label: '做了什么', type: 'suggest', sug: 'care', ph: '点选，或自己写' },
    { key: 'date', label: '哪天做的', type: 'date' },
    { key: 'cycleDays', label: '多久一次', type: 'cycle', optional: true, hint: '点一个，下次日子我来算；选「不重复」就只记这一次' },
    { key: 'next', label: '下次提醒', type: 'date', optional: true, hint: '按上面的周期帮你算好了，可改可清；到期前会在首页「接下来」提醒你' },
    { key: 'note', label: '备注', type: 'area', optional: true, ph: '如 在楼下宠物店' },
  ] },
  symptom: { title: 'TA 今天不太对劲', list: 'symptoms', fields: [
    { key: 'tags', label: '哪里不对劲', type: 'multi', sug: 'symptom', hint: '可多选。只是记下现象，看病时给医生看' },
    { key: 'date', label: '哪天开始的', type: 'date' },
    { key: 'note', label: '还想补充点什么', type: 'area', optional: true, ph: '如 吐了两次，黄色的' },
  ] },
  expense: { title: '记一笔开销', list: 'expenses', fields: [
    { key: 'amount', label: '金额（元）', type: 'digit', ph: '如 128' },
    { key: 'category', label: '分类', type: 'category' },
    { key: 'date', label: '日期', type: 'date' },
    { key: 'note', label: '备注', type: 'area', optional: true, ph: '如 买了猫粮' },
  ] },
  walk: { title: '记一次遛宠', list: 'walks', fields: [
    { key: 'duration', label: '时长（分钟）', type: 'digit', ph: '如 30' },
    { key: 'distance', label: '距离（公里）', type: 'digit', optional: true, ph: '选填，如 2.5' },
    { key: 'date', label: '日期', type: 'date' },
    { key: 'note', label: '备注', type: 'area', optional: true, ph: '如 去了小公园' },
  ] },
  allergies: { title: '过敏 / 忌口', textField: 'allergies', fields: [
    { key: 'allergies', label: '过敏 / 忌口', type: 'area', ph: '如 对牛奶、鸡肉过敏；忌巧克力' },
  ] },
  history: { title: '病史', textField: 'history', fields: [
    { key: 'history', label: '病史 / 既往病', type: 'area', ph: '如 2025 年做过绝育手术；有轻度关节炎' },
  ] },
  vet: { title: '常去宠物医院', fields: [
    { key: 'vetName', label: '医院名称', type: 'text', ph: '如 爱宠动物医院' },
    { key: 'vetPhone', label: '电话', type: 'text', ph: '如 400-xxxx 或 座机' },
  ] },
  // ⚠️ species/color 2026-07-29 从主页「TA 是谁」半屏搬来：那两项填一次就不会再改，
  //    半屏瘦身后只留朋友会看到的字，物种/毛色和品种/生日/性别归到一处。见 onEditorSpecies 注释。
  basic: { title: '关于 TA', basic: true, fields: [
    { key: 'species', label: '物种', type: 'species' },
    { key: 'color', label: '毛色', type: 'suggest', sug: 'color', max: 20, optional: true, ph: '点选常见毛色，或自己输入' },
    { key: 'breed', label: '品种', type: 'suggest', sug: 'breed', max: 30, optional: true, ph: '点选常见品种，或自己输入' },
    { key: 'birthday', label: '生日', type: 'date', optional: true },
    { key: 'sex', label: '性别', type: 'select', options: SEX_CHIPS },
    { key: 'sterilized', label: '绝育', type: 'select', options: STERILIZED_CHIPS },
    // 芯片号这一格按物种换称呼：鹦鹉在国内是「标识卡编号」（刀 1.5 合规）。
    //   ⚠️ 措辞只说"要准备什么"，绝不替用户下法律结论、不写"你可能违法"——
    //      跟医疗上「只记现象不下诊断」是同一个原则。
    { key: 'chipId', label: '芯片号', type: 'text', optional: true, ph: '植入过芯片可以登记，医院扫芯片能核实身份' },
  ] },
};

// 「关于 TA」表单按物种微调（刀 1.5）：只改称呼和提示语，不动字段本身——
//   落库仍是同一个 chipId，换物种不会让已经填过的编号丢失。
function _basicFieldsFor(fields, species) {
  const sp = String(species || '').trim();
  const tip = fieldChips.SPECIES_LEGAL_TIP[sp] || '';
  return fields.map((f) => {
    if (f.key === 'chipId') {
      if (sp === 'bird') return Object.assign({}, f, { label: '标识卡编号', ph: '有的话记在这里，就医或带出门时用得上' });
      if (sp === 'turtle') return Object.assign({}, f, { label: '来源凭证编号', ph: '有的话记一下，换城市或就医时用得上' });
      return f;
    }
    if (f.key === 'species' && tip) return Object.assign({}, f, { hint: tip });
    return f;
  });
}

const EXPENSE_CATS = [
  { k: 'food', label: '食品' }, { k: 'medical', label: '医疗' }, { k: 'supplies', label: '用品' },
  { k: 'grooming', label: '美容' }, { k: 'other', label: '其他' },
];
const CAT_LABEL = EXPENSE_CATS.reduce((m, c) => { m[c.k] = c.label; return m; }, {});
const DUE_SOON_DAYS = 14;
// 到期扫描的下界（2026-07-29 修）：原来的判断只有 `dyn > DUE_SOON_DAYS` 这一头上限，没有下限——
//   一条记录一旦过期，dyn 是负数，永远满足 `<= DUE_SOON_DAYS`，于是永远留在到期列表里、永远在
//   提醒卡/AI 台词/主页宠物气泡里念叨，哪怕用户早就当面在医院补打过、只是没回来点掉这条旧记录。
//   OVERDUE_FLOOR_DAYS=60：过期 60 天内还当"该提醒的事"（还有紧迫感，值得念叨）；超过 60 天大概率
//   是用户换了别的方式记，或者这条本来就不重要——不再提醒，但记录本身不删，历史记录页仍看得到。
const OVERDUE_FLOOR_DAYS = 60;

// ── 小工具 ─────────────────────────────────────────────
function uid() { return (Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).replace(/[^A-Za-z0-9_-]/g, ''); }
function speciesLabelOf(sp) { const hit = SPECIES_CHIPS.find((x) => x.sp === sp); return hit ? hit.label : ''; }
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function monthStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1); }
function parseYMD(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; }
function todayMid() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function daysUntil(s) { const d = parseYMD(s); return d ? Math.round((d - todayMid()) / 86400000) : null; }
function fmtDate(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Number(m[2]) + '/' + Number(m[3]) : ''; }
function fmtDateFull(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Number(m[1]) + '.' + Number(m[2]) + '.' + Number(m[3]) : ''; }
function fenToYuanInput(fen) { const y = (Number(fen) || 0) / 100; return y ? String(y) : ''; }
function fmtYuan(fen) { return '¥' + ((Number(fen) || 0) / 100).toFixed(2); }
function fmtYuanShort(fen) { const y = (Number(fen) || 0) / 100; return '¥' + (Number.isInteger(y) ? y : y.toFixed(2)); }
function byDateDesc(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); }
// 却紧挨着舞台名字下面这行——顶栏这行现在改说事实(topSub，见 render())：品种/年龄/性别。

// ── 便便记录的统计（2026-08-09）：医生问诊固定问「拉了多久 / 拉了几次」，这两个数**我们自己算**，
//   绝不让用户去数——一条记录=一次排便，所以：当天几条=今天几次；连着几天有"不对劲"的记录=拉了多久。
//   连续天数从今天往回数；**今天还没记不算断**（人可能还没铲到），昨天开始才算。窗口 14 天封顶。
function poopStats(list) {
  const rows = (Array.isArray(list) ? list : []).filter(Boolean);
  const t = todayStr();
  const byDate = {};
  rows.forEach((r) => { const d = String(r.date || ''); if (!d) return; (byDate[d] = byDate[d] || []).push(r); });
  const todayCount = (byDate[t] || []).filter((r) => !r.none).length;
  let streak = 0;
  for (let i = 0; i < 14; i++) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const day = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    const recs = byDate[day];
    if (!recs || !recs.length) { if (i === 0) continue; break; } // 今天还没记 → 不算断
    if (recs.some(fieldChips.poopIsAbnormal)) streak += 1; else break;
  }
  // 最近一条（列表是新的在前；同一天多条时取排在最前的那条）
  const last = rows.slice().sort((a2, b2) => String(b2.date || '').localeCompare(String(a2.date || '')))[0] || null;
  const lastAgo = last ? -(daysUntil(last.date) || 0) : null;
  const hasBlood = rows.some((r) => Array.isArray(r.flags) && r.flags.indexOf('带血') >= 0
    && (daysUntil(r.date) == null || -daysUntil(r.date) <= 7));
  return { todayCount, streak, last, lastAgo, hasBlood };
}

// 同一件事会被记很多次（每年一针狂犬、每月一次体外驱虫、每月洗一次澡）：**只有每个名字下
//   日期最新的那条代表"现在的状态"**，老的那些只是历史。返回 { 有效记录的 id: true }。
//   不这么分的话：老记录的 next 永远停在过去 → 到期提醒里反复念叨一件早就做完的事，
//   历史列表里也挂着一排红色「已过期 300 天」，看着像一堆没做的欠账。
//   没有 id 的记录（老数据/后端丢过 id）一律当"有效"，宁可多提醒一次，不静默漏提醒。
// 2026-09-19（M-DUE-LATEST）：实现挪进 utils/field-chips.latestByName 共用——首页「接下来」、
//   「我的」页红点以前各扫各的、不去重，同一针狂犬这页不提醒了、首页还在喊过期。这里只留同名薄封装。
function currentDueIds(list) { return fieldChips.latestByName(list); }

function dueInfo(nextStr) {
  const d = daysUntil(nextStr);
  if (d == null) return { level: '', text: '' };
  if (d < 0) return { level: 'overdue', text: '已过期 ' + (-d) + ' 天' };
  if (d === 0) return { level: 'soon', text: '今天到期' };
  if (d <= DUE_SOON_DAYS) return { level: 'soon', text: '还有 ' + d + ' 天' };
  return { level: '', text: '下次 ' + fmtDate(nextStr) };
}

// 一组数值 → 迷你柱状条高度百分比（最小 12% 让 0 值也有一丝可见）
function barsFrom(values) {
  const nums = (values || []).map((v) => Number(v) || 0);
  const max = Math.max.apply(null, nums.concat([0.0001]));
  return nums.map((v) => ({ h: Math.max(12, Math.round((v / max) * 100)) }));
}
// 体重专用：min-max 归一（上下各留 10% 缓冲）——体重变化幅度小，零基线的柱子看不出 4.0→4.3 的起伏。
//   单条记录不画趋势（返回空）；全相等 → 齐平中线，如实显示「没变化」。开销/遛宠仍走 barsFrom 零基线。
function weightBarsFrom(values) {
  const nums = (values || []).map((v) => Number(v) || 0);
  if (nums.length < 2) return [];
  const min = Math.min.apply(null, nums);
  const max = Math.max.apply(null, nums);
  const span = max - min;
  if (span <= 0) return nums.map(() => ({ h: 55 }));
  const pad = span * 0.1;
  return nums.map((v) => ({ h: Math.max(6, Math.round(((v - (min - pad)) / (span + pad * 2)) * 100)) }));
}
// 选了类型 → 按常见周期预估「下次到期日」。周期和日期算法都只有一个出处＝utils/field-chips
//   （2026-08-09 收口：以前疫苗写死 12 个月、驱虫一份表、护理另一份表，三处各写各的）。
//   只是预填，用户可改可清（hint 已注明）。
// ageMonths：只有疫苗用得上——幼宠首年联苗 2-4 周一针，跟成年的一年一次完全不同（见 field-chips）。
//   opts: { species, cycle }——species 消同名歧义（「换水」龟 3 天 / 鱼 7 天），
//   cycle 是用户在「多久一次」里点的天数，优先级最高（见 field-chips.cycleDaysFor）。
// 🔁 排 bug 4-5：算到过去的就是今天（已经到日子了），见 field-chips.nextDueOrToday。
function guessNextDue(kind, dateStr, name, ageMonths, opts) {
  return fieldChips.nextDueOrToday(dateStr || todayStr(), fieldChips.cycleDaysFor(kind, name, ageMonths, opts));
}
// 这只宠物几个月大：生日优先（精确），否则从「3 岁」「6个月」这类年龄文本粗估；都没有返回 null。
//   跟后端 lib/reminders.ageInDays 同一套兜底思路，只是这里只需要"月"这个粒度。
// 2026-09-19（M-AGE）：年龄文本改走 assistant-hook.ageDaysFromText，和首页、后台同一套读法——
//   区间（「1 岁以内」「3-7 岁」）当不知道、「半岁」认成 6 个月、从写下那天往后长（anchor）。
//   以前「2 个月」建档的幼宠一年后还按 2 个月算，疫苗「下次」一直按幼宠 3 周一针预估。
function petAgeMonths(birthday, ageText, anchor) {
  const b = parseYMD(birthday);
  if (b) {
    const now = new Date();
    const m = (now.getFullYear() - b.getFullYear()) * 12 + (now.getMonth() - b.getMonth()) - (now.getDate() < b.getDate() ? 1 : 0);
    return m >= 0 ? m : null;
  }
  const days = hookUtil.ageDaysFromText(ageText, anchor);
  return days == null ? null : Math.floor(days / 30); // 「4 个月」=120 天→4；满 4 个月前都还算幼宠
}
function lastMonths(n) { const out = []; const d = new Date(); for (let i = n - 1; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); out.push(x.getFullYear() + '-' + pad2(x.getMonth() + 1)); } return out; }
function lastDays(n) { const out = []; const d = todayMid(); for (let i = n - 1; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i); out.push(x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate())); } return out; }

Page({
  data: {
    familyUi: FAMILY_UI_ENABLED,
    safeTop: 20,
    // home | weight | expense | walk | poop | hdue | hcond | habout
    //   后三个是「健康」那一页的三段，同一个页面靠段头 chip 横切（2026-08-14）
    view: 'home',
    petId: '', petName: '我的宝贝', petImg: '/assets/mimi-avatar.png', topSub: '', topShowFillBreed: false,
    // 〔2026-10-14〕「还没有宝贝 · 去创建」只在服务器回过话以后才摆（meReady）；没连上摆「再试一次」（meErr）。
    //   以前一进来 petId 还是空的就先摆「去创建」——换了新手机、网又慢的有宝贝的人一点就被带走。
    meReady: false, meErr: false,
    pdWait: false, // 本机这只一条都没有、也没和服务器对过：先摆骨架，等服务器那份（2026-10-14 · 不先摆「还没记过」再变）
    isAllEmpty: false, basicFilled: false, healthRowSub: '', needBirthday: false,
    // 「记录」组各行的副标（恒有值，没数据是「还没记过」）
    recWeight: '', recWalk: '', recExpense: '',
    pets: [],
    petSheetOpen: false, // 切换宠物的自绘半屏列表（showActionSheet 超 6 项会直接失效，别用）
    bodyScrollTop: 0, // 概览/详情共用一个 scroll-view：切视图时归零，避免滚动位置串台
    // AI 助手主入口（SPEC §6 · 活台词：到期>近期记录>缺档案>默认，见 utils/assistant-hook.js）
    aiHook: { key: 'default', title: '问问 AI 小助手', sub: '健康、疫苗、护理，TA 的档案我都懂', q: '', fill: false },
    // 概览
    due: [], dueCount: 0,
    // 首页 F2「要按时做的」完整列表
    dueSoonList: [], dueLaterList: [], doneRecent: [], dueOpen: '', doneAllOpen: false, dailyLine: '',
    weightCur: '', weightUnit: 'kg', weightDelta: '', weightBars: [], hasWeight: false,
    monthTotal: '¥0', monthLabel: '', expenseBars: [], hasExpense: false,
    walkWeek: '0', walkWeekCount: 0,
    basicLine: '',
    breedRowSub: '这个品种要注意什么，都在这儿',
    // ── 「TA 的牌子」面板（2026-09-02 重构：原来是三行长得一模一样的设置行）──
    //   tagMode = 牌子现在对外是什么样：normal(日常) / lost(走丢了)。二选一、影响所有扫码的人。
    //   ⚠️ 寄养刻意【不在】这个二选一里：走丢是对所有人广播，寄养是只发给一个人看的限时卡。
    //      做成同一个全局开关的话，任何路人扫牌都会读到"主人出门了、这几天不在家"。
    lostOn: false, lostLine: '未开启 · 走失了再开',
    tagMode: 'normal',
    lostUntilText: '',   // 「明天 14:00 自动关」/「一直开着，直到你关掉」；只在走丢态显示
    tagCallOn: true,     // 常态：捡到 TA 的人能打给你（只对拿着牌扫码的人；默认开）
    lostExpired: false, lostExpiredLine: '', // 到点自动关了、不到 7 天 → 问一句「TA 回来了吗？」（2026-09-19）
    lostSaving: false,   // 走丢 / 扫牌拨号正在等服务器回执（2026-09-19：存上了才说存上了）
    lostSheet: { open: false, on: false, phone: '', wechat: '', note: '', dur: '72h', expiredText: '' },
    tagKnown: false, petTagged: false, // 首页 F 二.8：这只挂没挂牌（applyServerPet 填）
    // 「开多久」chips。⚠️ 选中态必须由每个 item 自带 on 属性、每次重建整个数组——
    //   微信里循环项的 class 依赖外部数据时 setData 后不重渲染，点了不高亮
    //   （见 PROJECT_STATUS「wx:for 外部数组 class 不重渲染」）。
    lostDurs: [],
    transferAvailable: false, // 「交给新主人」开没开：2026-09-28 起人人都开（后台总闸 PET_TRANSFER_ENABLED 关了才藏）
    // 详情
    weights: [], weightHistory: [], weightChartBars: [], weightTrendText: '',
    expenses: [], expenseCount: 0, expenseMonthCount: 0, expenseDetailTotal: '¥0.00',
    walksList: [], walkCount: 0,
    vaccines: [], deworming: [], cares: [], medications: [], symptoms: [], allergies: '', history: '', vetName: '', vetPhone: '',
    // 加个提醒半屏（组件 components/reminder-picker）：常用 6 件按物种给，所以要把物种传下去
    pickerOpen: false, petSpecies: '', petAgeMonths: null,
    // 便便记录（2026-08-09）：半屏开关 + 今天已记几条（半屏标题显示"第 N 次"）+ 「给医生看」那一屏的数据
    poopSheetOpen: false, poopTodayCount: 0,
    poops: [], poopHead: '', poopSub: '', poopAlert: false,
    // 编辑弹层
    editor: { open: false, kind: '', title: '', fields: [], form: {}, id: '', canDelete: false, catOptions: EXPENSE_CATS, speciesOptions: SPECIES_CHIPS, sug: {} },
    catOptions: EXPENSE_CATS,
  },

  onLoad(options) {
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    this.setData({ safeTop: top });

    // 深链（2026-07-29）：?view= 直接落到某个详情视图（如从主页近况行/身份行跳进来时指定
    // health/weight），?add= 直接开某种记录的编辑弹层（如从「AI 台词」或推送跳进来说「记一针疫苗」）。
    // hdue/hcond/habout＝健康那一页的三段（2026-07-31 拆页 → 2026-08-14 收成"一页三段"）。
    //   🔴 为什么不是"一页三组 + 锚点滚过去"：真机量过——视口 743、内容 1297、最大只能滚 554，
    //   而滚到第二组要 581、第三组要 881，**两组都会触底停在同一屏**，用户点「在吃的药」和
    //   现在的分段是**换内容**不是**滚位置**，绕开了这个坑，还多了横向切换。
    // ⏪ 已下架的两个 view 值（2026-08-14）：
    //   · daily（今天：饮食 ± / 换水 ± / 遛宠）——整屏删，见 wxml 同批注释；
    //   · health（三组一次全铺的"全览"）——它和三个分段是同一批卡片的两种排法，
    //     正是"点进去一样"的根源。这里**不是简单丢掉**：老链接、老推送、老的首页格子里
    //     可能还带着 view=health，统一归一到 hdue，不让任何一条旧入口变成白屏。
    const VIEWS = ['home', 'weight', 'expense', 'walk', 'hdue', 'hcond', 'habout', 'poop'];
    const VIEW_ALIAS = { health: 'hdue', daily: 'home' };
    // 外面已经发出去的几种老写法（2026-09-19 · M-DEEPLINK nav-3 / petdata-5），这页以前一个都不认，全落在概览：
    //   · AI 小助手的「打开走失模式」带的是 tab=lost → 当 lost=1（弹走失半屏）；
    //   · 「去记身体记录」带的是 tab=health → 当 view=hdue；
    //   · 品种手册「去补上品种」带的是 open=profile → 当 add=basic（直接开「关于 TA」表单）。
    //   在这边兼容，已经推出去的通知、聊天记录里的旧按钮照样能用；写了新参数的以新参数为准。
    options = Object.assign({}, options || {});
    if (options.tab === 'lost' && !options.lost) options.lost = '1';
    if (options.tab === 'health' && !options.view) options.view = 'hdue';
    if (options.open === 'profile' && !options.add) options.add = 'basic';
    //   · 首页 F2（2026-10-12）：「接下来」那张的「全部 ›」/ 头顶气泡「要按时做的 ›」带的是 focus=due → 当 view=hdue。
    if (options.focus === 'due' && !options.view) options.view = 'hdue';
    let view = (options && options.view) || '';
    if (VIEW_ALIAS[view]) view = VIEW_ALIAS[view];
    const add = (options && options.add) || '';
    //   这一趟记下的那件护理，存完在首页多一格只看这个名字的（见 onEditorSave / utils/bench-blocks.js addOwnCare）。
    this._ownBenchPending = !!(options && options.own === '1' && add === 'care');
    if (view && VIEWS.indexOf(view) >= 0) {
      this.setData({ view });
      // 记住「这一趟是深链直接落进来的」——返回时不要先退到概览（见 onBack）。
      this._deepLinkView = view;
      this.resetBodyScroll();
    }

    const local = store.getMyPet();
    const activeId = store.getActivePetId && store.getActivePetId();
    const petId = activeId || (local && local.id) || '';
    // 带着 petId 进来（2026-09-19 · M-DEEPLINK nav-4 / petdata-5）：到期提醒的落点是 petdata?view=hdue&petId=X，
    //   以前这页只看「当前在看的那只」——养两只的人点「团子的驱虫要到了」，进来是另一只的「要按时做的」，
    //   找不到要办的事，还可能在错的宝贝名下点「已经做了」。
    //   先按通知里那只摆（本机有它的数据就秒显；**不先摆当前那只**，否则先闪一下另一只的待办、
    //   手快的人会在错的宝贝名下点掉）。
    //   🔒 「当前在看的是哪只」只在 getMe 回来、确认这只**确实是自己的**之后才改（同 pages/pet onLoad 读 query.petId）；
    //      不是自己的（别人转发的旧链接、被改过的链接）就当没带，退回当前那只。老推送没带 petId＝一切照旧。
    const wantId = options.petId ? String(options.petId) : '';
    if (local && (local.avatar || local.imageUrl) && (!wantId || local.id === wantId)) this.setData({ petName: local.name || '我的宝贝', petImg: local.avatar || local.imageUrl });
    this.loadPet(wantId || petId);

    // 请求发起时的本地改动计数：慢返回的旧快照不许顶掉刚记的数据（2026-07-29 起按 petId 存，
    //   见 utils/pet-records.js 抬头注释——主页工作台会跟这里共用同一份计数）。
    //   通知里那只要按那只取（applyServerPet 按宠物比对，拿错了会把服务器那份整块丢掉）。
    const reqSeq = petRecords.currentSeq(petId);
    const wantSeq = wantId ? petRecords.currentSeq(wantId) : reqSeq;
    // 🔁 2026-10-14 页面加载提速：首页 / 「我的」60 秒内拉过、之后没写过就直接用（api.getMeCached）。
    //   记过一笔推上去就是「写」，写过一律重拉——上面 reqSeq 那道「慢回来的旧快照不许顶掉刚记的」照旧成立。
    api.getMeCached(60000).then((me) => {
      if (!me) { this.setData({ meErr: true, pdWait: false }); return; }
      const pets = (Array.isArray(me.pets) ? me.pets : []).filter((p) => p && p.id);
      let pet = me.pet;
      const want = wantId ? pets.find((p) => p.id === wantId) : null;
      // 🔁 排 bug 5-13（2026-10-13）：通知里那只不是自己的——可能是一起照顾的那只（家人收到的到期提醒，后台以前落这一页）。
      //   问一下自己是谁：是家人就换去 TA 的家人版首页；以前停在这一页，显示的是自己那只或一页空白，还能在错的宝贝名下点「已经做了」。
      if (wantId && !want && FAMILY_UI_ENABLED && typeof api.myRoleForPet === 'function') {
        api.myRoleForPet(wantId).then((role) => {
          if (role === 'member') wx.redirectTo({ url: '/pkg-social/pet-view/pet-view?role=family&petId=' + encodeURIComponent(wantId), fail() {} }); // 家人版首页走非标签页（2026-10-19）
        }).catch(() => {});
      }
      if (want && store.setActivePetId) store.setActivePetId(want.id);
      // 建档日子按宠物记一份：年龄文字要从写下那天往后长（ageMonths 用，见 _ageAnchor）
      this._createdAtOf = {};
      pets.forEach((p) => { this._createdAtOf[p.id] = p.createdAt || ''; });
      // 每只的物种 / 年龄也记一份：换一只时当场换上，不等服务器那份回来（排 bug 4-19，见 onPickPet）
      this._metaOf = {};
      pets.forEach((p) => { this._metaOf[p.id] = { species: p.species || '', breed: p.breed || '', color: p.color || '', age: p.age || '', createdAt: p.createdAt || '', ageGrows: !!p.ageGrows }; });
      const aId = store.getActivePetId && store.getActivePetId();
      if (aId) { const f = pets.find((p) => p.id === aId); if (f) pet = f; }
      if (!pet && pets.length) pet = pets[0];
      this.setData({ pets: pets.map((p) => ({ id: p.id, name: p.name || '我的宝贝', img: p.avatar || p.imageUrl || '' })) });
      if (pet && pet.id) this.applyServerPet(pet, pet.id === wantId ? wantSeq : reqSeq);
      // 通知里那只不是自己的、自己又一只都没有 → 回到原来的空态。
      //   petId 为空时 loadPet('') 不会动 data.petId，要先清掉，不然页面还挂着那只的 id：
      //   不显示「先给 TA 做张主页」的空态，?add= 还会照样开出表单、往别人宠物名下记（2026-09-19 复核补）。
      else if (wantId && !want) { if (!petId) this.setData({ petId: '' }); this.loadPet(petId); }
      this.setData({ meReady: true, meErr: false, pdWait: false });
    }).catch(() => { this.setData({ meErr: true, pdWait: false }); }).then(() => {
      // ⚠️ ?add= 尽量等上面跑完才开编辑器：this._petMeta.species 是 applyServerPet 才设上的，
      //   openEditor 里疫苗/驱虫/品种的建议 chips 都按它取词表——提前开会退化成通用兜底
      //   (VACCINE_CHIPS.any)，物种明明知道却给不出对的那批 chips。
      // 🔴 但必须挂在 .catch 之后这一节，不能写在成功分支里（2026-07-29 当天修）：
      //   上面有两条静默失败路径——`if (!me) return` 和 `.catch(() => {})`。写在成功分支里的话，
      //   离线/接口抖动时用户点「称一次体重」跳过来，只会看到一个空概览页，什么都没发生，
      //   而且完全没有反馈。深链是这一版整个「一点就记」的骨架，绝不能有静默死路：
      //   拿不到物种最多是 chips 退化成通用兜底，表单照样能填能存，比压根不开好得多。
      // lost=1 → 直接把走失模式那个开关弹出来（首页「电话公开中 · 去关掉」走的就是这条）。
      //   放在 getMe 之后：这一屏的开关状态要以服务器那份为准——朋友看到的是服务器那份，
      // focus=phone：首页「填个电话，捡到的人能直接打给你」点进来的，打开就停在电话那一格（2026-10-20 · 1.4.2 A）
      if (options && options.lost === '1') this.onOpenLost({ focusPhone: options.focus === 'phone' });
      // add=pick → 开「加个提醒」半屏（首页工作台「接下来」那一格走的就是这条）；其余照旧开对应表单
      else if (add === 'pick') this.onOpenPicker();
      else if (add) this.openEditor(add, '');
    });

    track('petdata_view', { source: 'petdata', petId: petId, deepLinkView: view || '', deepLinkAdd: add || '' });
  },

  loadPet(petId) {
    if (!petId) { this._data = store.getPetData(''); this.render(); return; }
    this.setData({ petId: petId });
    this._loadDailyLine(petId); // 「要按时做的」里「每天的（打卡）」那一行（首页 F2）
    this._data = this.ensureIds(store.getPetData(petId), petId);
    this.render();
    //   以前先摆「记下 TA 打过的针」「还没称过」「还没记过」，服务器那份回来再整页变——先错后改。
    //   现在这种时候先摆骨架，等服务器那份；本机有过（对过 / 自己记过）就照旧先摆本机的。
    if (!this.data.meReady && !this.data.meErr && this.data.isAllEmpty && !this._data.hydratedAt) this.setData({ pdWait: true });
    // 深链直接落到「便便」那一屏（首页那一格就是这么进来的）：私域照片得现换短时链接，
    //   否则那一屏一张图都显示不出来——onOpen 里那次只覆盖"页面内点进去"的路径。
    if (this.data.view === 'poop') this.loadPoopPhotos();
    this.loadTransferAvailability(petId);
  },

  ensureIds(d, petId) {
    let changed = false;
    const walk = (list) => (Array.isArray(list) ? list.forEach((r) => { if (r && !r.id) { r.id = uid(); changed = true; } }) : null);
    d.health = d.health || {};
    // cares/symptoms 2026-08-09 补上：漏了它们＝那两类里万一有没 id 的记录，点进去会当成"新建一条"
    //   （编辑变复制、删不掉），且到期口径(currentDueIds)也认不出哪条是最新的。
    walk(d.health.vaccines); walk(d.health.deworming); walk(d.health.cares); walk(d.health.symptoms);
    walk(d.health.medications); walk(d.health.weights);
    walk(d.expenses); walk(d.walks);
    if (changed && petId) store.setPetData(petId, d);
    return d;
  },

  // reqSeq=发起 getMe 时的本地改动计数（可省略）：期间用户又记过数据 → 这份服务器快照已旧，直接丢弃，
  //   否则打开瞬间的快记会被慢返回的旧 profile 顶回去（本地 dirty 可能已被 push 成功清掉，光看 dirty 拦不住）。
  applyServerPet(pet, reqSeq) {
    const petId = pet.id;
    // 🔴 2026-09-19（M-DATA-OVERWRITE）：服务器那份怎么灌进本机，收成 petRecords.seedFromServer 一份
    //   （宠物房 / AI 助手共用）。和原来这里的写法比，差在三处：
    //   ① 本机有没推上去的改动时，不再「整份用本机的、再整份推上去」——本机那份可能是空的或旧的，
    //      那样会把别的手机上记的疫苗、账本整块盖掉；改成按条目合并（本机新记的留着、服务器上的也留着）；
    //   ② lost（走丢求助 / 扫牌拨号）不管本机有没有改动，一律以服务器为准——朋友看到的就是服务器那份，
    //      而且日常记录已经不再夹带 lost 往外推了，本机那份不跟服务器对齐就会一直显示过时的状态；
    //   ③ 慢返回的旧快照：本机已经对过、请求期间又记过东西才丢弃（返回 null），和原来 reqSeq 那道同一个意思。
    //      丢弃的只是记录这一份；这一页还一次都没拿到过名字、物种时照样用上（以前整个 return，
    //      请求期间拨一下扫牌拨号开关，这一页就再也拿不到物种、建议 chips 退化成通用那批）。
    const seeded = petRecords.seedFromServer(petId, pet, reqSeq);
    if (!seeded && this._petMeta && this._metaFor === petId) return;
    this._metaFor = petId;
    const profile = (pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
    // 物种/品种/毛色/年龄元信息：品种·毛色 chips 按物种出词表；顶栏事实串(topSub)在 render() 里
    //   统一算(2026-07-29 起不再是这里手拼的 breedAge)，render() 每次都会跟着 applyServerPet 跑一遍。
    this._petMeta = { species: pet.species || '', breed: pet.breed || '', color: pet.color || '', age: pet.age || '', createdAt: pet.createdAt || '', ageGrows: !!pet.ageGrows };
    this._petProfile = profile; // AI 入口活台词要看 flat profile(如口述疫苗档位 vaccine)
    // 挂没挂牌（lib/pets.js animUnlocked＝tag_bound）：走丢半屏没牌时多一句 + 那对按钮（首页 F 二.8）。
    //   服务器那份回来之前不知道 → tagKnown=false 什么都不说，免得挂了牌的人先闪一下「没挂牌」。
    this.setData({ tagKnown: true, petTagged: !!pet.animUnlocked });
    this.setData({
      petId: petId,
      petName: pet.name || this.data.petName,
      petImg: pet.avatar || pet.imageUrl || this.data.petImg,
    });
    this.loadTransferAvailability(petId);
    // 本机一开始不知道是哪只（换手机）→ 「每天的（打卡）」那一行以前一直不出来；这里补一次（同一只不重发）
    if (this._dailyLineFor !== petId) this._loadDailyLine(petId);
    // 基础资料的合并口径（后端为权威，缺则用本地镜像；档案编辑器存过还没推上去的以本地为准）也在 seedFromServer 里。
    this._data = this.ensureIds(store.getPetData(petId), petId);
    this.render();
    if (this.data.pdWait) this.setData({ pdWait: false });
    if (this.data.view === 'poop') this.loadPoopPhotos(); // 服务器带回来的记录里可能有还没换过的照片
  },

  // ── 本地数据 → 视图模型（概览 + 各详情一次算全，小数据无压力）──────────
  render() {
    const d = this._data || store.getPetData(this.data.petId);
    const h = d.health || {};
    const t = todayStr();
    // 这只宠物是什么：疫苗/驱虫显不显示、体重按公斤还是克，都看它。
    //   取本地档案镜像优先（用户刚在表单里改过物种、还没同步上去时也要立刻生效），服务端兜底。
    const speciesNow = ((d.basic && d.basic.species) || (this._petMeta && this._petMeta.species) || '');
    // 走丢「还在广播吗」＝开着 且 没到期。到期后这一屏立刻回到日常态，不需要用户再点一次关。
    const lostActive = lostWin.isActive(d.lost);
    // 到点自动关了、还不到 7 天：在「TA 的牌子」里问一句「TA 回来了吗？」（2026-09-19 · USER-2，见 lost-window.js）
    const lostExpired = !lostActive && lostWin.recentlyExpired(d.lost);
    const days7 = lastDays(7); // 遛宠周趋势用；原先「今天」那屏的 7 天迷你条也共用这份，那屏已删

    // ⏪ 饮食/饮水的今日数、7 天迷你条、近 7 天平均全部不再计算（2026-08-14）：
    //   「今天」那一屏和首页那两格都删了，没有任何界面读这几个字段。
    //   底层 d.daily 原样保留（loadPet/applyServerPet 照旧透传），随时能接回来。

    // 体重：最新值 + 与上次差 + 迷你趋势
    const wSorted = (h.weights || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const wLast = wSorted[wSorted.length - 1];
    const wPrev = wSorted[wSorted.length - 2];
    // 🔴 2026-08-21 体重按物种分单位（刀 5）：仓鼠 45 克、鸟 90 克，按公斤存会被取整抹掉精度。
    //    比大小 / 画曲线一律先换算成克（weightGrams），否则一只宠物混着老的 kg 记录和新的 g 记录时
    //    曲线会跳崖；**显示**则按每条记录自己的单位，不硬换算成另一个数。
    const wUnit = fieldChips.weightUnitFor(speciesNow);
    let weightDelta = '';
    if (wLast && wPrev) {
      const dg = fieldChips.weightGrams(wLast) - fieldChips.weightGrams(wPrev);
      const diff = wUnit === 'g' ? Math.round(dg) : Math.round(dg / 1000 * 100) / 100;
      weightDelta = (diff > 0 ? '较上次 +' : '较上次 ') + diff;
    }
    // 体重用 min-max 归一（weightBarsFrom）：零基线下 4.0→4.3 的柱子几乎一样高，看不出趋势；单条记录不画
    const weightBars = weightBarsFrom(wSorted.slice(-7).map(fieldChips.weightGrams));
    const weightHistory = wSorted.slice().reverse().map((r) => ({ id: r.id, valueLabel: (Number(r.value) || 0) + ' ' + fieldChips.weightUnitOf(r), dateLabel: fmtDateFull(r.date) }));
    const weightChartBars = weightBarsFrom(wSorted.slice(-10).map(fieldChips.weightGrams)).map((b, i) => ({ h: b.h, label: fmtDate(wSorted.slice(-10)[i].date) }));

    // 到期提醒（id/kind 带上，是为了「已经打了」能精确找到这一条源记录去清 next——2026-07-29）
    //   2026-08-09 两处修：
    //   ① 护理(cares)并进来。它本来就跟疫苗/驱虫同一种东西(有周期、会忘、忘了有后果)，首页
    //      「接下来」早就在扫它了(assistant-hook.soonestDue)，唯独这一页漏了 → 同一条洗澡提醒
    //      在首页看得到、进了档案页反而不见，还害得 isAllEmpty 说"还没开始记"。
    //   ② 只认每个名字下**最新那条**(currentDueIds)：同一件事每年/每月记一次，老记录的 next
    //      永远停在过去 → 列表挂着一排红色「已过期 300 天」、到期卡反复念叨早就做完的事。
    //      走「已经打了」那条路径会清掉老记录的 next，自己点「＋添加」补记的不会——这才是常态。
    const due = [];
    const dueLists = [['疫苗', 'vaccine', h.vaccines, '已经打了'], ['驱虫', 'deworming', h.deworming, '已经做了'], ['护理', 'care', h.cares, '已经做了']];
    dueLists.forEach(([tag, kind, list, doneLabel]) => {
      const cur = currentDueIds(list);
      (list || []).forEach((r) => {
        if (!r.next || (r.id && !cur[r.id])) return;
        const dyn = daysUntil(r.next);
        if (dyn == null || dyn > DUE_SOON_DAYS || dyn < -OVERDUE_FLOOR_DAYS) return;
        const info = dueInfo(r.next);
        due.push({ tag, kind, id: r.id, name: r.name || tag, text: info.text, level: info.level, days: dyn, doneLabel });
      });
    });
    due.sort((a, b) => a.days - b.days);
    // 疫苗/驱虫/护理状态串：只喂给下面的 healthRowSub 用，2026-07-29 起不再单独渲染到 mini 格
    // （那个格子删了，见 wxml 里的说明），所以 healthDueLevel/healthDueText 两个只服务于旧格子
    // 的字段一并去掉，只留 vaccineLine 这一个还有用的。
    const dueSrcLists = [h.vaccines, h.deworming, h.cares];
    const dueSrcCount = dueSrcLists.reduce((s, l) => s + (l || []).length, 0);
    let vaccineLine = '暂无记录';
    // 同名只认最新那条（2026-09-19 · M-DUE-LATEST）：不然补记了一条「不重复」的，这一行还报旧那条的「下次 8/14」
    const allNext = [].concat(fieldChips.currentDueRecords(h.vaccines), fieldChips.currentDueRecords(h.deworming), fieldChips.currentDueRecords(h.cares))
      .sort((a, b) => String(a.next).localeCompare(String(b.next)));
    if (allNext.length) { const nx = allNext.find((r) => daysUntil(r.next) >= 0) || allNext[allNext.length - 1]; vaccineLine = '下次 ' + fmtDate(nx.next); }
    else if (dueSrcCount) { vaccineLine = '已记录 · 未设到期'; }

    // 开销：本月合计 + 近 6 月趋势
    const mth = monthStr();
    const monthFen = (d.expenses || []).reduce((s, r) => (String(r.date || '').slice(0, 7) === mth ? s + (Number(r.amountFen) || 0) : s), 0);
    const monthCount = (d.expenses || []).filter((r) => String(r.date || '').slice(0, 7) === mth).length; // 与「本月合计」配套的本月笔数（别拿历史总笔数配本月金额）
    const months = lastMonths(6);
    const monthSums = months.map((m) => (d.expenses || []).reduce((s, r) => (String(r.date || '').slice(0, 7) === m ? s + (Number(r.amountFen) || 0) : s), 0));
    const expenseBars = barsFrom(monthSums);
    const expenses = (d.expenses || []).slice().sort(byDateDesc).map((r) => ({ id: r.id, amountLabel: fmtYuan(r.amountFen), category: r.category || 'other', catLabel: CAT_LABEL[r.category] || '其他', dateLabel: fmtDateFull(r.date), note: r.note || '' }));

    // 遛宠：本周距离/次数（days7 已在函数顶部算过，这里复用）
    //   ⏪ 那条 7 天迷你柱只画在已删的「今天」屏上，随之取消计算（2026-08-14）；
    //      遛宠自己的详情页用的是本周距离和次数，不吃这份数据。
    const daySums = days7.map((day) => (d.walks || []).reduce((s, r) => (r.date === day ? s + (Number(r.distanceKm) || 0) : s), 0));
    const weekDist = Math.round(daySums.reduce((s, v) => s + v, 0) * 10) / 10;
    const weekCount = (d.walks || []).filter((r) => days7.indexOf(r.date) >= 0).length;
    const walksList = (d.walks || []).slice().sort(byDateDesc).map((r) => ({ id: r.id, durationLabel: (Number(r.durationMin) || 0) + ' 分钟', distanceLabel: Number(r.distanceKm) ? (Number(r.distanceKm) + ' km') : '', dateLabel: fmtDateFull(r.date), note: r.note || '' }));

    // 健康详情列表
    // 到期状态只挂在「每个名字下最新那条」上（同 due 扫描的口径，见 currentDueIds）：
    //   历史那几条只显示日期，不再顶着红色「已过期 xxx 天」——那是早就做完的事，不是欠账。
    const mapDated = (arr) => {
      const cur = currentDueIds(arr);
      return (arr || []).slice().sort(byDateDesc).map((r) => {
        const info = (r.id && !cur[r.id]) ? { level: '', text: '' } : dueInfo(r.next);
        return { id: r.id, name: r.name || '(未命名)', dateLabel: fmtDateFull(r.date), note: r.note || '', dueLevel: info.level, dueText: info.text };
      });
    };
    const medications = (h.medications || []).slice().map((r) => ({ id: r.id, name: r.name || '(未命名)', sub: [r.dosage, r.cycle].filter(Boolean).join(' · '), note: r.note || '' }));
    // 不舒服记录：新的排最前（看病时最关心"最近怎么样"）。标题＝选的那几个现象拼起来，
    //   没选现象只写了补充的，就用补充当标题，不摆「(未命名)」这种占位。
    const symptoms = (h.symptoms || []).slice().sort(byDateDesc).map((r) => {
      const tags = (Array.isArray(r.tags) ? r.tags : []).filter(Boolean);
      const note = r.note || '';
      return { id: r.id, name: tags.length ? tags.join(' · ') : note, dateLabel: fmtDateFull(r.date), note: tags.length ? note : '' };
    });

    // 便便记录（2026-08-09）：列表给「给医生看」那一屏，摘要给顶部那句和首页格子。
    //   照片存的是私域 COS key，`<image>` 渲不了 → 进这一屏时用 /api/media/sign 现换短时链接，
    //   换到的存在 this._photoUrls（见 loadPoopPhotos）。没换到的位子显示"没拍"，不留破图。
    const poopRows = (h.poops || []).slice().sort(byDateDesc);
    const pstat = poopStats(poopRows);
    const purls = this._photoUrls || {};
    const poops = poopRows.slice(0, 30).map((r) => {
      const photos = (Array.isArray(r.photos) ? r.photos : [])
        .map((k) => (/^https?:\/\//i.test(k) ? k : (purls[k] || '')))
        .filter(Boolean);
      const ago = -(daysUntil(r.date) || 0);
      return {
        id: r.id,
        dayLabel: ago === 0 ? '今天' : (ago === 1 ? '昨天' : fmtDateFull(r.date)),
        // 「没拉」那一行只写"没拉"——哪天已经由左边的 dayLabel 说了，
        //   写成"TA 今天没拉"会让昨天的记录读成今天（自测抓到）。
        shape: r.none ? '没拉' : (r.shape || ''),
        none: !!r.none,
        flags: Array.isArray(r.flags) ? r.flags.map((t) => ({ t: t, bad: t === '带血' })) : [],
        note: r.note || '',
        photo: photos[0] || '',
        photos: photos,
      };
    });
    // 顶部那句：只陈述事实（连着几天、今天几次、有没有带血），**不给任何判断/建议**——判断是兽医的事。
    let poopHead = ''; let poopSub = '';
    if (pstat.last) {
      if (pstat.streak >= 2) {
        poopHead = (pstat.last.shape || '不太对劲') + (pstat.todayCount ? (' · 今天 ' + pstat.todayCount + ' 次') : '');
        poopSub = '连着 ' + pstat.streak + ' 天了' + (pstat.hasBlood ? ' · 其中有带血的一次' : '');
      } else {
        poopHead = (pstat.lastAgo === 0 ? '今天' : (pstat.lastAgo === 1 ? '昨天' : (pstat.lastAgo + ' 天前')))
          + (pstat.last.none ? ' · 没拉' : (pstat.last.shape ? (' · ' + pstat.last.shape) : ''));
        poopSub = pstat.todayCount ? ('今天 ' + pstat.todayCount + ' 次') : '把这一屏给医生看就行';
      }
    }

    // 档案行（物种/毛色/品种/性别/绝育/生日/芯片，浓缩一行，2026-07-29 加了物种/毛色后封顶 4 项，
    //   否则一口气堆七段全部挤成省略号，比只显示几段更没用）。品种优先，没填品种就退到物种名。
    const b = d.basic || {};
    const basicParts = [b.breed || speciesLabelOf(b.species), b.color, b.sex, b.sterilized,
      b.birthday ? ('生日 ' + fmtDate(b.birthday)) : '', b.chipId ? '芯片已登记' : ''].filter(Boolean);
    const basicFilled = basicParts.length > 0;
    const basicLine = basicFilled ? basicParts.slice(0, 4).join(' · ') : '品种、生日还没填过';

    // 健康档案行副标：从固定的目录式文字改成按真实状态说话（2026-07-29）——
    //   有到期就直接把哪一针、还有几天摆出来（跟上面到期提醒卡是同一份数据，不重算口径）；
    //   有记录但没设到期，说清"有几条、缺什么"；全空才回落原来那句目录式介绍。
    let healthRowSub = '疫苗 · 驱虫 · 用药 · 过敏 · 病史 · 医院';
    if (vaccineLine !== '暂无记录') {
      if (due.length) healthRowSub = vaccineLine + ' · ' + due[0].name;
      else if (vaccineLine === '已记录 · 未设到期') healthRowSub = '已记 ' + dueSrcCount + ' 条 · 还没设下次时间';
      else healthRowSub = vaccineLine;
    }

    // 顶栏事实串（2026-07-29 替掉"晚上好"问候）：品种/年龄/性别，跟主页舞台的身份行同一套口径
    // （ageText/sexText 是 utils/assistant-hook.js 的共用函数，生日优先→age 文本→建档年龄段兜底）。
    // 三段全空时 topSub 是空串，wxml 那一行直接不渲染；有年龄缺品种时补一句可点的"补上品种"。
    const ageTxt = hookUtil.ageText(this.data.petId, {}, this._petProfile);
    const sexTxt = hookUtil.sexText(this.data.petId, this._petProfile);
    const topSub = [b.breed, ageTxt, sexTxt].filter(Boolean).join(' · ');
    const topShowFillBreed = !!(ageTxt && !b.breed);

    // 全空判定（2026-07-29）：体重/开销/遛宠/饮食饮水/疫苗驱虫一条记录都没有 → 概览换成起步邀请卡，
    //   不再对着七个"0/—/暂无"的格子空喊。任一类一旦开张，这个态永久消失（自限，不长期唠叨）。
    //   ⚠️ 2026-08-09：这里原来只数疫苗/驱虫，于是"记了洗澡护理 / 记了不舒服 / 记了在吃的药"
    //      的人，回到概览照样看见「记下 TA 打过的针·还没开始记」——界面对着已经用起来的人说假话。
    //      健康档案里任何一类有记录都算开张。
    //      2026-08-14：饮食/饮水那一支从判定里拿掉了（界面已删，不能再拿它当"开张"的证据——
    //      否则一个只点过喂食计数的老用户，回到概览会既看不到那个功能、又看不到起步邀请卡）。
    const hasHealthRecord = ['vaccines', 'deworming', 'cares', 'symptoms', 'medications', 'poops'].some((k) => (h[k] || []).length > 0);
    const isAllEmpty = !wLast && !(d.expenses || []).length && !(d.walks || []).length && !hasHealthRecord;

    // 「记录」组四行的副标（2026-07-30）：一眼看出这一类有没有数据、最近怎么样，不用点进去。
    //   ⚠️ 恒有文案，没数据就说「还没记过」——这里是"全部资料的索引"，索引该完整；
    //   跟首页工作台「缺席即静默」是两层不同的规则（首页只摆今天要看的）。
    //   🔴 只准用**真实存在的局部变量**算（wLast / weightDelta / weekCount / weekDist /
    //     monthFen / monthCount）。绝不能顺手写 hasWeight、weightCur、
    //     hasWalk、walkWeek、monthTotal 这类名字——那些只是下面 setData 的**字段名**，
    //     在这个作用域里根本不存在，写了就是 ReferenceError：render() 当场抛错 → setData
    //     一行都执行不到 → 整个档案页永远显示初始空值，且 node --check 完全查不出来
    //     （2026-07-30 用 miniprogram-automator 真跑才炸出来）。改这一段前先确认名字有定义。
    const recWeight = wLast
      ? ((Number(wLast.value) || 0) + ' ' + fieldChips.weightUnitOf(wLast) + (weightDelta ? (' · ' + weightDelta) : ''))
      : '还没称过';
    const recWalk = (d.walks || []).length
      ? ('本周 ' + weekCount + ' 次' + (weekDist ? (' · ' + weekDist + ' km') : ''))
      : '还没记过';
    // 「便便」那一行的副标：没记过就说没记过（这一行是索引，恒显示）
    const recPoop = pstat.last
      ? ((pstat.lastAgo === 0 ? '今天' : (pstat.lastAgo === 1 ? '昨天' : (pstat.lastAgo + ' 天前')))
        + (pstat.last.none ? ' · 没拉' : (pstat.last.shape ? (' · ' + pstat.last.shape) : ''))
        + (pstat.streak >= 2 ? (' · 连着 ' + pstat.streak + ' 天') : ''))
      : '还没记过';
    const recExpense = (d.expenses || []).length
      ? ('本月 ' + fmtYuanShort(monthFen) + (monthCount ? (' · ' + monthCount + ' 笔') : ''))
      : '还没记过';

    // 〔2026-10-12 · 首页 F2〕「要按时做的」完整列表：快到了（7 天内 + 过期）→ 接下来（其余有下次日期的）→ 做过的（最近三条）。
    //   口径同首页「接下来」（bench-blocks upcomingDue / soonestDue）：同名只认最新那条；日期不是今年的写年份。
    const upAll = benchUtil.upcomingDue(this.data.petId, null, { limit: 50, species: speciesNow, ageMonths: petAgeMonths(b.birthday, (this._petMeta && this._petMeta.age) || '', this._ageAnchor()) });
    const DONE_LABEL = { vaccine: '已经打了', deworming: '已经做了', care: '已经做了' };
    const dueSoonList = upAll.filter((x) => x.days <= 7).map((x) => Object.assign(x, { key: x.kind + ':' + x.id, doneLabel: '做完了' }));
    const dueLaterList = upAll.filter((x) => x.days > 7).map((x) => Object.assign(x, { key: x.kind + ':' + x.id, doneLabel: DONE_LABEL[x.kind] || '做完了' }));
    const doneRecent = [['vaccine', h.vaccines], ['deworming', h.deworming], ['care', h.cares]]
      .reduce((acc, [kind, list]) => acc.concat((list || []).filter((r) => r && r.date).map((r) => ({ kind, id: r.id, name: r.name || '', date: r.date }))), [])
      .sort(byDateDesc).slice(0, 3)
      .map((r) => Object.assign(r, { dateText: benchUtil.dateText(r.date) }));
    this.setData({
      due, dueCount: due.length,
      dueSoonList, dueLaterList, doneRecent,
      weightCur: wLast ? (Number(wLast.value) || 0) : '', weightUnit: wLast ? fieldChips.weightUnitOf(wLast) : wUnit,
      hasWeight: !!wLast, weightDelta, weightBars,
      weightHistory, weightChartBars, weights: h.weights || [],
      monthTotal: fmtYuanShort(monthFen), monthLabel: (new Date().getMonth() + 1) + ' 月', expenseBars, hasExpense: (d.expenses || []).length > 0,
      expenses, expenseCount: expenses.length, expenseMonthCount: monthCount, expenseDetailTotal: fmtYuan(monthFen),
      healthRowSub,
      walkWeek: String(weekDist), walkWeekCount: weekCount,
      walksList, walkCount: walksList.length,
      // 🔴 按物种整段隐藏（刀 1.2）：兔/爬宠/鸟/鱼没有对应的疫苗规范，给一张空表用户会自己填，
      //   而「该打疫苗了」对兔子就是错误医嘱。**「不显示」在这里就是正确的建议。**
      //   ⚠️ 但只要已经存过记录就照常显示——撤 UI 绝不能让用户看不见自己填过的东西。
      showVaccine: fieldChips.hasVaccine(speciesNow) || (h.vaccines || []).length > 0,
      showDeworm: fieldChips.hasDeworm(speciesNow) || (h.deworming || []).length > 0,
      vaccines: mapDated(h.vaccines), deworming: mapDated(h.deworming), cares: mapDated(h.cares), medications, symptoms,
      poops, poopHead, poopSub, poopAlert: pstat.streak >= 2 || pstat.hasBlood, poopTodayCount: pstat.todayCount,
      allergies: h.allergies || '', history: h.history || '', vetName: h.vetName || '', vetPhone: h.vetPhone || '',
      basicLine, basicFilled, isAllEmpty,
      // 「要按时做的」那一段顶上那条补生日提示（2026-08-14）：填过就永远不再出现。
      //   🔴 这一条不是可有可无的装饰，是整条提醒链路的地基：
      //      服务器上的每日任务只扫「填了生日的宠物」，而建宠流程从头到尾只问照片和名字——
      //      线上一只填了生日的都没有，所以成长提醒每天扫到的宠物数恒为 0，一条都发不出去。
      //      月龄还决定幼宠联苗 21 天一针、幼犬驱虫按月这些最值钱的自动排期能不能算出来。
      needBirthday: !b.birthday,
      // 半屏的常用 6 件按物种给（猫看到换猫砂、狗看到洗澡）：服务器 meta 优先，没有就用本地档案里填的
      petSpecies: (this._petMeta && this._petMeta.species) || b.species || '',
      // 幼宠疫苗按年龄估（≤4 月龄的联苗 3 周一针），半屏要拿它算「下次提醒」
      petAgeMonths: petAgeMonths(b.birthday, (this._petMeta && this._petMeta.age) || '', this._ageAnchor()),
      recWeight, recWalk, recExpense, recPoop,
      topSub, topShowFillBreed,
      lostOn: lostActive,
      lostNoPhone: lostActive && !String((d.lost && d.lost.phone) || '').trim(), // 同首页（2026-10-20 · 1.4.2 A）
      lostLine: lostActive ? '已开启 · 扫码的人能看到你的联系方式' : '未开启 · 走失了再开，帮 TA 回家',
      tagMode: lostActive ? 'lost' : 'normal',
      lostUntilText: lostActive ? lostWin.untilText(d.lost && d.lost.until) : '',
      lostExpired,
      lostExpiredLine: lostExpired ? lostWin.expiredLine(d.lost && d.lost.until) : '',
      tagCallOn: !(d.lost && d.lost.tagCall === false),
      // AI 入口活台词随数据一起刷（记录变了台词立刻跟上）
      // ⚠️ species 2026-07-29 补上：漏传时 growthMilestone 靠不到物种、默认落 DOG_MS，
      //   猫会拿到狗的成长里程碑窗口（现在两张表数值凑巧相同看不出来，一旦按物种分化就会错）。
      aiHook: hookUtil.buildHook(this.data.petId, {
        name: this.data.petName,
        species: (this._petMeta && this._petMeta.species) || b.species || '',
        breed: (this._petMeta && this._petMeta.breed) || b.breed || '',
        age: (this._petMeta && this._petMeta.age) || '',
        createdAt: (this._petMeta && this._petMeta.createdAt) || '',
        ageGrows: !!(this._petMeta && this._petMeta.ageGrows), // M-AGE：新后台才让首页成长气泡跟着长（见 utils/assistant-hook.js _ageDays）
        profile: this._petProfile || {},
      }),
    });
  },

  // 从 AI 助手聊完回来（引导填写会改本地档案）→ 重读本地数据刷新概览与台词
  onShow() {
    if (this._data && this.data.petId) {
      this._data = store.getPetData(this.data.petId);
      this.render();
    }
  },

  // AI 助手主入口：带着活台词的问题直达对话页（零打字出答案）；点过当天降默认台词
  onAskAI() {
    const hook = this.data.aiHook || {};
    // ⚠️ 只有 concern 点开就当天安静（2026-07-29 修）：以前不分青红皂白，点开任何台词当天
    //   都会降回默认的「TA 的档案我都懂」——而 due(到期事实)/fill(档案缺口) 都不会因为
    //   点开看了一眼就消失，这句自信的默认台词立刻被下面几个"暂无/0/—"的格子戳穿。
    if (hook.key === 'concern') hookUtil.markHookUsed(this.data.petId, hook.key);
    track('assistant_entry', { source: 'petdata', petId: this.data.petId, hook: hook.key || 'default' });
    let url = '/pkg-social/assistant/assistant';
    if (hook.fill) url += '?fill=1';
    else if (hook.q) url += '?q=' + encodeURIComponent(hook.q);
    wx.navigateTo({ url: url });
  },

  // ── 视图导航 ─────────────────────────────────────────
  //   概览/详情共用一个 scroll-view，切视图必须把滚动位置归零，否则详情里滚一半回概览会停在半截。
  //   滚动位置记在 _bodyScroll（bindscroll 高频，不 setData）；scroll-top 同值不触发滚动，先同步成当前值再归零。
  onBodyScroll(e) { this._bodyScroll = (e && e.detail && e.detail.scrollTop) || 0; },
  resetBodyScroll() {
    if (!this._bodyScroll) return;
    this.setData({ bodyScrollTop: this._bodyScroll }, () => this.setData({ bodyScrollTop: 0 }));
    this._bodyScroll = 0;
  },
  onOpen(e) {
    const v = e.currentTarget.dataset.view;
    this.setData({ view: v });
    this.resetBodyScroll();
    if (v === 'poop') this.loadPoopPhotos(); // 私域照片要现换短时链接才显示得出来
  },
  onHome() { this.setData({ view: 'home' }); this.resetBodyScroll(); },
  // 返回：页面内部有两层（概览 ⇄ 详情视图），所以正常是「详情 → 概览 → 退出页面」。
  //   ⚠️ 但深链直接落进某个详情的那一趟例外（_deepLinkView，见 onLoad）：用户是从首页工作台
  //   点进来的，中间那层概览他这趟根本没见过，"返回"对他就是"回我来的地方"。不特判的话
  //   页面内自己又导航到别的视图后（view 不再等于进来时那个），恢复成常规两层返回。
  onBack() {
    // 半屏开着时「返回」＝先关半屏，不整页退出：填了一半的记录不该连人带页一起没了（2026-08-09）。
    if (this.data.editor.open) { this.onCloseEditor(); return; }
    if (this.data.pickerOpen) { this.setData({ pickerOpen: false }); return; }
    if (this.data.poopSheetOpen) { this.setData({ poopSheetOpen: false }); return; }
    if (this.data.lostSheet.open) { this.onCloseLostSheet(); return; }
    if (this.data.petSheetOpen) { this.setData({ petSheetOpen: false }); return; }
    // 健康那三段算「同一个目的地」（2026-08-14）：从首页深链进「要按时做的」、顺手切到
    //   「最近的状况」，再按返回——如果按老规则逐字比对 view，deep 会判 false，人就被送到
    //   「我是从外面直接进来的」这件事，所以三段之间互相认账。
    const HSEGS = { hdue: 1, hcond: 1, habout: 1 };
    const sameDest = this._deepLinkView === this.data.view
      || (HSEGS[this._deepLinkView] && HSEGS[this.data.view]);
    const deep = this._deepLinkView && sameDest;
    if (!deep && this.data.view !== 'home') { this.setData({ view: 'home' }); this.resetBodyScroll(); return; }
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) });
  },
  // 「TA 的品种手册」：36 个品种 × 四个生命阶段 + 权威出处（数据在后端，纯查表）。
  //   没填品种也能进——那一页会如实说「还不知道 TA 是什么品种」并给去补的入口，
  //   比在这里把入口藏起来好：用户得先看见有这东西，才有动力去填。
  onBreed() {
    // 名字读 petName（2026-09-19 · petdata-5）：这页 data 里从来没有 pet，以前恒传「TA」，
    //   品种手册标题永远是「TA 的品种手册」。
    //   ⚠️ 名字不做 encodeURIComponent：品种页 onLoad 直接用 options.name、不解码，编码过的中文会原样显示成
    //      「%E5%9B%A2…」。改成去掉会弄断链接的那几个符号（& = ? # %）后原样带过去，去完是空就还叫「TA」。
    const safeName = String(this.data.petName || '').replace(/[&=?#%]/g, '').trim() || 'TA';
    wx.navigateTo({
      url: '/pages/breed/breed?petId=' + encodeURIComponent(this.data.petId || '') + '&name=' + safeName,
    });
  },

  onBoarding() { wx.navigateTo({ url: '/pkg-shop/boarding/boarding' }); },
  // 「谁能看到 TA」→ 打开**真的那张访客主页**（2026-08-09 从首页主按钮下面搬过来）。
  //   跟 pet.js onPreviewCard 同一条 URL：所见即所享，绝不另画一份模拟预览（两份必然漂移）。
  onPreviewCard() {
    if (!this.data.petId) { wx.showToast({ title: '先给 TA 做一张主页', icon: 'none' }); return; }
    wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(this.data.petId) + '&from=preview' });
  },
  // 「一起照顾 TA 的人」→ 主人处理家人申请 / 管理家里人（家人一起养 2d · 屏⑥）。
  onFamilyManage() {
    if (!FAMILY_UI_ENABLED) return; // 行已经藏了，这里再兜一层
    if (!this.data.petId) { wx.showToast({ title: '先给 TA 做一张主页', icon: 'none' }); return; }
    wx.navigateTo({ url: '/pages/family-manage/family-manage?petId=' + encodeURIComponent(this.data.petId) + '&name=' + encodeURIComponent(this.data.petName || '') });
  },
  // 🔁 2026-10-14：一进来和服务器那份回来各问一次、「我的」刚问过还要再问——走 60 秒内存，同一只只发一次
  loadTransferAvailability(petId) {
    if (!petId) return;
    const get = typeof api.getPetTransfersCached === 'function' ? api.getPetTransfersCached : api.getPetTransfers;
    if (typeof get !== 'function') return;
    get(petId).then((r) => { if (this.data.petId === petId) this.setData({ transferAvailable: !!(r && r.available) }); }).catch(() => {});
  },
  onTransfer() { wx.navigateTo({ url: '/pkg-shop/transfer/transfer?petId=' + encodeURIComponent(this.data.petId || '') }); },
  // 无宠物空态的主按钮：去首页创建（与 assistant/visitor 的「去创建」同一条路，首页自带内测码闸门）
  onGoCreate() { wx.reLaunch({ url: '/pages/home/home' }); },
  onRetryMe() { wx.redirectTo({ url: '/pages/petdata/petdata', fail: () => wx.reLaunch({ url: '/pages/petdata/petdata' }) }); }, // 没连上那张卡：整页重开

  // ══ 「TA 的牌子」面板 ═══════════════════════════════════════════════════
  // 牌子对外只有两个状态，二选一：日常 / 走丢了。寄养不在这个二选一里（见 data.tagMode 注释）。

  // 点「日常」或「走丢了」。切到走丢＝要填联系方式和时长 → 开半屏；切回日常＝直接关，不拦。
  onPickTagMode(e) {
    const mode = (e.currentTarget.dataset && e.currentTarget.dataset.mode) || '';
    if (mode === 'lost') { this.onOpenLost(); return; }
    if (mode === 'normal' && this.data.lostOn) this.onLostBack();
  },

  // ── 走丢 / 扫牌拨号的写入（2026-09-19 · M-LOST-SYNC）────────────────────────
  //   以前：先写本机、马上弹「已开启」、后台慢慢推、失败一声不吭。狗刚丢、信号差或碰上服务器冷启动时，
  //   手机号其实还挂在主页上。现在：只推 lost 这一块（petRecords.saveLost，以服务器最新那份为底拼），
  //   【等服务器回执成功】才改界面、才说成功；没成功就照实说，分清「肯定没存上」和「不确定」。
  _lostNow() {
    const d = this._data || store.getPetData(this.data.petId);
    return petRecords.serverLost(this.data.petId) || (d && d.lost) || {};
  },
  _commitLost(patch, action, opts) {
    const petId = this.data.petId;
    opts = opts || {};
    if (!petId) { wx.showToast({ title: '先给 TA 做一张主页', icon: 'none' }); return Promise.resolve(false); }
    if (this._lostSaving) return Promise.resolve(false);
    this._lostSaving = true;
    this.setData({ lostSaving: true });
    try { wx.showLoading({ title: '正在保存', mask: true }); } catch (e) {}
    const done = (r) => {
      this._lostSaving = false;
      try { wx.hideLoading(); } catch (e) {}
      this.setData({ lostSaving: false });
      if (r && r.ok) {
        this._data = this.ensureIds(store.getPetData(petId), petId);
        this.render();
        if (opts.closeSheet) this.setData({ 'lostSheet.open': false });
        const OK = {
          open: '已开启，先别急，我们一起找', edit: '改好了，朋友那边看到的是新的联系方式',
          close: '已关掉，欢迎 TA 回家', closeExpired: '好的，欢迎 TA 回家',
          reopen: '又开了 72 小时，先别急，我们一起找', offEdit: '存好了 · 走丢求助现在没开',
          tagOn: '捡到 TA 的人能打给你了', tagOff: '已关掉 · 扫牌的人不能直接打给你了',
        };
        wx.showToast({ title: OK[action] || '已保存', icon: 'none', duration: 2200 });
        return true;
      }
      wx.showToast({ title: lostWin.failText(r && r.kind, action, opts.retry), icon: 'none', duration: 3200 });
      return false;
    };
    return petRecords.saveLost(petId, patch).then(done, () => done({ ok: false, kind: 'unsure' }));
  },

  // 「TA 回来了」：关掉走丢广播。刻意不叫「关闭」——关的时候人是高兴的。
  //   只改 on/until，电话微信留言以服务器那份为底原样留着——那是下次走丢时唯一能让人联系上主人的东西
  //   （PET_PROFILE_UX_REDESIGN §6 同一条教训）。到点已经自动关了的，这一下是把「还开着」的记号清掉。
  onLostBack() {
    const action = lostWin.isActive(this._lostNow()) ? 'close' : 'closeExpired';
    this._commitLost({ on: false, until: '' }, action, { retry: '再点一次' }).then((ok) => {
      if (ok) track('petdata_lost', { source: 'petdata', petId: this.data.petId, on: 0 });
    });
  },
  // 到点自动关了、TA 还没回来 →「还没，再开 72 小时」。联系方式沿用上次的；一个都没留过就进半屏填。
  onLostReopen() {
    const l = this._lostNow();
    if (!l.phone && !l.wechat) { this.onOpenLost(); return; }
    this._commitLost({ on: true, until: lostWin.untilFromDuration('72h') }, 'reopen', { retry: '再点一次' }).then((ok) => {
      if (ok) track('petdata_lost', { source: 'petdata', petId: this.data.petId, on: 1, dur: '72h' });
    });
  },

  // 常态开关：捡到 TA 的人能不能直接打给你（只对手里真拿着牌扫码的人；分享链接永远看不到）。
  //   开关一拨界面就动了，所以没存上时要把它拨回去（同值 setData 不会重画，先设成新值再设回旧值）。
  onToggleTagCall(e) {
    const on = !!(e.detail && e.detail.value);
    const revert = () => this.setData({ tagCallOn: on }, () => this.setData({ tagCallOn: !on }));
    if (this._lostSaving) { revert(); return; }
    this._commitLost({ tagCall: on }, on ? 'tagOn' : 'tagOff', { retry: '再拨一次开关' }).then((ok) => {
      if (ok) track('petdata_tagcall', { petId: this.data.petId, on: on ? 1 : 0 });
      else revert();
    });
  },

  // ── 走失半屏：填联系方式 + 选开多久 ──────────────────────────────────
  //   进这个半屏的入口（「走丢了」那一行 / 宠物主页「TA 走丢了？」/ 红条）都带着「要开」的来意，
  //   所以现在没在有效开启时，开关直接预设成开、时长 72 小时（2026-09-19 · USER-2：以前默认是关，
  //   不会误开也不会被追问；真要从没开到开，保存时还有一道「开启走丢求助？」的确认（见 onSaveLost）。
  //   已经到点自动关、库里 on 还是 true 的，按「已自动关」显示，不显示成开着。
  // 走丢半屏里没挂牌那一句下面的那对按钮——和入场券说明页、首页「做成动作」半屏同一对、同一个落点
  onLostTagScan() {
    track('tag_buy_scan', { petId: this.data.petId || '', from: 'lost' });
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode', 'wxCode'],
      success: (r) => {
        const path = String((r && r.path) || '');
        const res = String((r && r.result) || '');
        let url = '';
        if (/^\/?pages\/claim\/claim/.test(path)) url = '/' + path.replace(/^\//, '');
        else if (/\/[nt]\/[^/?#\s]+/.test(res)) url = '/pages/claim/claim?q=' + encodeURIComponent(res);
        if (!url) { wx.showToast({ title: '没认出这块牌，换个角度再扫一次', icon: 'none' }); return; }
        wx.navigateTo({ url });
      },
    });
  },
  onLostTagShop() {
    track('tag_buy_shop', { petId: this.data.petId || '', from: 'lost' });
    tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）
  },
  onOpenLost(opt) {
    const intent = !(opt && opt.intent === false);
    const focusPhone = !!(opt && opt.focusPhone === true); // bindtap 进来的 opt 是点击事件，没有这个键
    const l = this._lostNow();
    const active = lostWin.isActive(l);
    const o = (store.getOwner && store.getOwner()) || {}; // 走失联系方式：本条没填过就从「主人信息」带出(填一次到处带)
    // 已经开着的：把当前设置还原成对应 chip。
    //   🔁 排 bug 3-3（2026-10-13 · 线上 1.2.9 也有）：以前「有 until 就当 72h」——选了 24 小时的，改个留言一保存，
    //   到期就被换成「从现在起 72 小时」，电话公开得比主人选的久。现在多一颗「照旧 · 还剩 N 小时」并默认选它，
    //   保存时原样带回原来的到期时刻；只有主人自己点了 24 / 72 小时 / 一直开着，才重新算。
    this._lostKeepUntil = (active && l.until) ? String(l.until) : '';
    const dur = active ? (l.until ? 'keep' : 'always') : '72h';
    this.setData({
      lostSheet: {
        open: true, on: active || intent, phone: l.phone || o.phone || '', wechat: l.wechat || o.wechat || '', note: l.note || '',
        focusPhone, // 放进快照里一起比：只是光标停在哪，不算「改过要不要保存」
        dur: dur,
        expiredText: (l.on && lostWin.expired(l.until)) ? lostWin.expiredLine(l.until) : '',
      },
      lostDurs: this._durChips(dur),
    });
    this._lostSnap = JSON.stringify(this.data.lostSheet);
    this._fillOwnerContact();
  },
  // 本机「主人信息」是空的（换手机 / 退出登录过），就去服务器拿一次再填（2026-09-19 · petdata-12）：
  //   免得关半屏时被问「要保存吗」；顺手补进本机「主人信息」（只补本机空着的，不盖这台手机上填的）。
  _fillOwnerContact() {
    const s0 = this.data.lostSheet || {};
    if (s0.phone || s0.wechat || typeof api.getOwnerContact !== 'function') return;
    const petId = this.data.petId;
    api.getOwnerContact().then((r) => {
      const c = r && r.contact;
      const cur = this.data.lostSheet || {};
      if (!c || !cur.open || this.data.petId !== petId) return;
      let snap = null;
      try { snap = JSON.parse(this._lostSnap || 'null'); } catch (e) { snap = null; }
      const patch = {};
      ['phone', 'wechat'].forEach((k) => {
        const v = String(c[k] || '').trim();
        if (v && !cur[k] && !(snap && snap[k])) { patch['lostSheet.' + k] = v; if (snap) snap[k] = v; }
      });
      if (!Object.keys(patch).length) return;
      this.setData(patch);
      if (snap) this._lostSnap = JSON.stringify(snap);
      try {
        let dirty = false;
        try { dirty = !!wx.getStorageSync('mm_owner_dirty'); } catch (e) {} // 本机有没同步上去的改动：以本机为准，不回填
        if (!dirty) {
          const o = store.getOwner();
          const merged = Object.assign({}, o);
          let changed = false;
          ['phone', 'wechat', 'backup', 'emergencyVet'].forEach((k) => { if (!merged[k] && c[k]) { merged[k] = String(c[k]); changed = true; } });
          if (changed) store.setOwner(merged);
        }
      } catch (e) {}
    }).catch(() => {});
  },
  // 同上面记录弹层：点到 mask（含被它盖住的左上角「‹」）不该把刚填的联系方式一声不响地丢掉。
  //   ⚠️ 但这一屏跟记录表单不同：它带一个**会对外公开手机号**的开关，所以这句问话必须把后果说明白。
  //   必须说"保存后会发生什么"，不能只说"要不要保存"。**
  onCloseLostSheet() {
    if (this._lostSaving) return; // 正在等服务器回执：别在半路把半屏关了
    if (JSON.stringify(this.data.lostSheet || {}) === (this._lostSnap || '')) { this.setData({ 'lostSheet.open': false }); return; }
    const on = !!(this.data.lostSheet && this.data.lostSheet.on);
    wx.showModal({
      title: on ? '要开启走失求助吗' : '走失求助的改动还没保存',
      content: on ? '保存后，扫到码或拿到主页链接的人都能看到你的电话' : '保存后，走失求助会关掉，主页上不再有你的联系方式',
      confirmText: '保存', cancelText: '不保存', confirmColor: '#6E5AAE',
      // 这个弹窗已经把「保存后会公开电话」说清楚了，保存时不再弹第二次「开启走丢求助？」
      success: (m) => { if (m.confirm) this.onSaveLost({ confirmed: true }); else this.setData({ 'lostSheet.open': false }); },
    });
  },
  // 「填个电话，捡到的人能直接打给你 ›」（2026-10-20 · 1.4.2 A）：打开走丢半屏，停在电话那一格
  onLostAddPhone() { this.onOpenLost({ focusPhone: true }); },
  onLostToggle(e) { this.setData({ 'lostSheet.on': !!e.detail.value }); },
  onLostInput(e) { this.setData({ ['lostSheet.' + e.currentTarget.dataset.k]: e.detail.value }); },
  _durChips(cur) {
    const list = lostWin.DURATIONS.map((x) => ({ key: x.key, label: x.label, on: x.key === cur }));
    const keep = this._lostKeepUntil && lostWin.remainText(this._lostKeepUntil);
    return keep ? [{ key: 'keep', label: '照旧 · 还剩 ' + keep, on: cur === 'keep' }].concat(list) : list;
  },
  onLostDur(e) {
    const k = (e.currentTarget.dataset && e.currentTarget.dataset.k) || '72h';
    this.setData({ 'lostSheet.dur': k, lostDurs: this._durChips(k) });
  },
  // 保存走丢半屏（2026-09-19 · M-LOST-SYNC / USER-2）：只推 lost、等服务器回执才关半屏说成功；
  //   从没开 → 开：先确认一次「开启后谁能看到你的电话和微信」（半屏预设成开之后，
  onSaveLost(e) {
    if (this._lostSaving) return;
    const s = this.data.lostSheet || {};
    const on = !!s.on;
    const patch = {
      on,
      phone: String(s.phone || '').trim(),
      wechat: String(s.wechat || '').trim(),
      note: String(s.note || '').trim(),
      // 关掉时把窗口一起清空：留着一个过期时间没有意义，下次再开又要重选。「照旧」＝原来的到期时刻原样带回（排 bug 3-3）。
      until: on ? ((s.dur === 'keep' && this._lostKeepUntil) ? this._lostKeepUntil : lostWin.untilFromDuration(s.dur)) : '',
    };
    if (on && !patch.phone && !patch.wechat) { wx.showToast({ title: '至少留一个联系方式', icon: 'none' }); return; }
    const wasActive = lostWin.isActive(this._lostNow());
    const action = on ? (wasActive ? 'edit' : 'open') : (wasActive ? 'close' : 'offEdit');
    const go = () => this._commitLost(patch, action, { closeSheet: true, retry: '再点一次保存' }).then((ok) => {
      if (ok) track('petdata_lost', { source: 'petdata', petId: this.data.petId, on: on ? 1 : 0, dur: on ? (s.dur || '') : '' });
    });
    if (action === 'open' && !(e && e.confirmed)) {
      wx.showModal({
        title: '开启走丢求助？',
        content: '开启后，扫到牌子或拿到 TA 主页链接的人，都能看到你的电话和微信',
        confirmText: '开启', cancelText: '再想想', confirmColor: '#6E5AAE',
        success: (m) => { if (m.confirm) go(); },
      });
      return;
    }
    go();
  },

  // 切换宠物：自绘半屏列表（wx.showActionSheet 最多 6 项，宠物 >6 只时会直接失效弹不出来）
  onSwitchPet() {
    const pets = this.data.pets;
    if (!pets || pets.length < 2) return;
    this.setData({ petSheetOpen: true });
  },
  onClosePetSheet() { this.setData({ petSheetOpen: false }); },
  onPickPet(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    this.setData({ petSheetOpen: false });
    const p = (this.data.pets || []).find((x) => x && x.id === id);
    if (!p || p.id === this.data.petId) return;
    store.setActivePetId(p.id);
    // 🔁 排 bug 4-19（2026-10-13）：物种 / 年龄要当场换成这一只的——以前要等下面 getMe 回来才换，
    //   这段时间（或那次没连上）「加个提醒」的常用项、幼宠联苗 3 周那条、品种 chips 都还按上一只算（猫的换猫砂摆给狗）。
    //   _metaFor 故意不动：服务器那份回来照常整份套上（applyServerPet 靠它判断这一只拿没拿到过）。
    this._petMeta = (this._metaOf && this._metaOf[p.id]) || { species: '', breed: '', color: '', age: '', createdAt: '', ageGrows: false };
    this._petProfile = null;
    this.setData({ petName: p.name, petImg: p.img || this.data.petImg, view: 'home' });
    this.resetBodyScroll();
    this.loadPet(p.id);
    this.loadTransferAvailability(p.id);
    const reqSeq = petRecords.currentSeq(p.id);
    api.getMe().then((me) => { const f = (me && Array.isArray(me.pets)) ? me.pets.find((x) => x && x.id === p.id) : null; if (f) this.applyServerPet(f, reqSeq); }).catch(() => {});
  },

  //   连同它的 onDailyPlus / onDailyMinus / stepDaily 一起——「今天」那一屏已经没了，
  //   首页那两格也没了，这三个函数再没有任何调用方。理由见 utils/bench-blocks.js 的 ⏪ 注释。
  //   🔴 数据一条没删（daily.food / daily.water 仍在服务器上，每类最近 400 天）。

  // 健康三段之间横向切换（2026-08-14）：只换 view、不跳页——同一个页面里换内容，
  //   所以不会像"锚点滚过去"那样触底停在同一屏（那个方案 2026-07-31 真机验过不成立）。
  //   ⚠️ 切完必须把滚动条拨回顶部：三段内容长短差很多，从长的那段切到短的那段，
  //      不复位的话会停在半空、看起来像张空白页。
  onHSeg(e) {
    const v = (e.currentTarget.dataset || {}).v || '';
    if (!v || v === this.data.view) return;
    this.setData({ view: v });
    this.resetBodyScroll();
    track('petdata_hseg', { petId: this.data.petId, seg: v });
  },
  // 起步邀请卡「记一针疫苗」（2026-07-29）：全空态唯一的主行动，直接开表单，不绕健康档案列表页。
  onOnboardVaccine() { this.openEditor('vaccine', ''); },
  // 到期提醒「已经打了」（2026-07-29）：开一张预填新记录(同名/今天/自动估下次到期)，3 步零打字。
  //   记下 _dueSource 是哪一条源记录触发的——保存成功后要把那条的 next 清掉，不然它会一直「到期中」
  //   （过期扫描本身也加了 60 天下界兜底，这里是更及时的那道：用户一确认就立刻消失，不用等 60 天）。
  onDueDone(e) {
    // 顺手攒一张票（2026-08-14）：这是全 App **和提醒最相关、也最高频**的一个手势——
    //   点它的人正在处理一件到期的事，此刻问他"要不要到期时喊你"是最自然的。
    //   ⚠️ 必须放在函数最前面的同步位置：下面 openEditor 会 setData，之后就出了微信认的
    //   「点击行为同步流程」，订阅框弹不出来。
    this.askReminderSub('due_done');
    const kind = e.currentTarget.dataset.kind;
    const name = e.currentTarget.dataset.name;
    const sourceId = e.currentTarget.dataset.id;
    this.openEditor(kind, ''); // openEditor 会先把 _dueSource 清成 null，所以下面这行必须写在它之后
    if (!this.data.editor.open) return; // 没宠物 id 时 openEditor 会拒绝开表单，别再往一个关着的弹层里塞预填
    this._dueSource = { kind, id: sourceId };
    const t = todayStr();
    const patch = { 'editor.form.name': name, 'editor.form.date': t };
    // ⚠️ name 必须传（2026-08-09 修）：护理的周期是按「洗澡/体检/洁牙」各自算的，
    //   不传名字 guessNextDue('care') 恒返回空 → 洗澡点「已经做了」补记完，下次提醒是空的，
    //   这条提醒从此消失、再也不会回来找他（疫苗/驱虫是固定周期，之前没露馅）。
    // 🔴 2026-09-19（petdata-4）：还要带上**原来那条自己的周期**和物种，跟首页「接下来」那颗按钮
    //   走同一个 fieldChips.nextForDone。以前这里只传名字：自己写的「给龟洗壳 · 每周」点完下次提醒是空的、
    //   存完就再也不提醒；「洗澡」改成每两周的被改回每月；养鱼的「换水」拿到龟的 3 天。
    //   周期也预填进表单的「多久一次」（只有护理表单有这一格），用户看得见按什么算的、随时能改。
    const d = this._data || store.getPetData(this.data.petId);
    const srcList = FORMS[kind] ? (this.listOf(d, FORMS[kind]) || []) : [];
    const src = sourceId ? srcList.find((r) => r && r.id === sourceId) : null;
    const done = fieldChips.nextForDone(kind, name, src, this._speciesNow(), this.ageMonths(), t);
    if (kind === 'care' || done.cycleDays) patch['editor.form.cycleDays'] = done.cycleDays; // 疫苗 / 驱虫：只带原来那条自己存的（排 bug 4-4）
    if (done.next) { patch['editor.form.next'] = done.next; this._autoNext = done.next; }
    this.setData(patch);
    this.snapForm(); // 这几笔是系统替他预填的，不算"他填过"——不然直接关掉会被问"要保存吗"
  },

  // ── 编辑弹层 ─────────────────────────────────────────
  listOf(d, cfg) { if (!cfg.list) return null; if (cfg.list === 'expenses' || cfg.list === 'walks') return d[cfg.list] || []; d.health = d.health || {}; return d.health[cfg.list] || []; },
  openEditor(kind, id) {
    let cfg = FORMS[kind]; if (!cfg) return;   // let：体重表单下面会按物种换单位重建一份
    // 没有宠物 id ＝ 这一份填了也没地方存（mutateData 会直接 return，却照样弹「已保存」）。
    //   页面本体有无宠空态挡着，但深链 ?add=xxx 是绕过那道门直接开表单的——离线/账号没就位时
    //   会开出一个"填完了什么也没发生"的假表单。宁可不开，让他看到空态那句「先给 TA 做张主页」。
    if (!this.data.petId) { wx.showToast({ title: '先给 TA 做一张主页，就能开始记啦', icon: 'none' }); return; }
    // 每次开新表单先清掉「已经打了」留下的痕迹（onDueDone 会在这句之后自己重新设一遍）——
    //   不清的话，用户从这条路径打开又直接取消，下次从别处开同类型表单会误清一条不相干的旧记录。
    this._dueSource = null;
    // 「自己加一个」只认从首页那排进来后打开的第一张护理表单；之后再开别的表单（或取消后再开）就不算了。
    this._ownBench = !!(this._ownBenchPending && kind === 'care');
    this._ownBenchPending = false;
    const d = this._data || store.getPetData(this.data.petId);
    let form = {}; let canDelete = false;
    if (cfg.list) {
      const list = this.listOf(d, cfg); const rec = id ? list.find((r) => r && r.id === id) : null;
      if (rec) { form = this.recordToForm(kind, rec); canDelete = true; } else { form = this.recordToForm(kind, {}); id = ''; }
    } else if (cfg.basic) {
      const b = d.basic || {};
      // 品种/物种/毛色：本地没存过则用后端 pets 顶层列预填（建宠时 AI 照片识别认出的品种/毛色也落在这，点确认即收档）
      form = {
        species: b.species || (this._petMeta && this._petMeta.species) || '',
        color: b.color || (this._petMeta && this._petMeta.color) || '',
        breed: b.breed || (this._petMeta && this._petMeta.breed) || '',
        birthday: b.birthday || '', sex: b.sex || '', sterilized: b.sterilized || '', chipId: b.chipId || '',
      };
    } else if (cfg.textField) {
      form[cfg.fields[0].key] = (d.health && d.health[cfg.textField]) || '';
    } else if (kind === 'vet') {
      form = { vetName: (d.health && d.health.vetName) || '', vetPhone: (d.health && d.health.vetPhone) || '' };
    }
    // suggest 型字段的候选 chips：按物种给（认不出物种就不给品种 chips、只留输入框）。
    //   基本信息表单里物种本身就是这份表单在编的字段，候选要跟着表单里刚选的物种走，不是跟着
    //   宠物原来存的物种——这样「换了物种，品种/毛色候选立刻换一批」才成立，见 onEditorSpecies。
    const species = (cfg.basic && form.species) ? form.species : ((this._petMeta && this._petMeta.species) || '');
    if (cfg.basic) cfg = Object.assign({}, cfg, { fields: _basicFieldsFor(cfg.fields, species) });
    // 体重表单的标签/示例按物种换单位：给养仓鼠的人写「如 4.5」公斤是错的引导。
    if (kind === 'weight') {
      const wu = fieldChips.weightUnitFor((this._petMeta && this._petMeta.species) || '');
      cfg = Object.assign({}, cfg, { fields: cfg.fields.map((f) => (f.key === 'value'
        ? Object.assign({}, f, { label: wu === 'g' ? '体重（克）' : '体重（公斤）', ph: wu === 'g' ? '如 45' : '如 4.5' })
        : f)) });
    }
    const sug = {};
    (cfg.fields || []).forEach((f) => {
      if (f.sug === 'breed') sug[f.key] = fieldChips.breedChipsFor(species);
      else if (f.sug === 'vaccine') sug[f.key] = fieldChips.vaccineChipsFor(species);
      else if (f.sug === 'deworm') sug[f.key] = DEWORM_CHIPS;
      // 护理建议词按物种：否则养蛇的人在「做了什么」里会看到"换猫砂""挤肛门腺"
      else if (f.sug === 'care') sug[f.key] = fieldChips.careNamesFor(species);
      else if (f.sug === 'color') sug[f.key] = fieldChips.colorChipsFor(species);
    });
    // multi 型字段（多选 chips）的候选：**每个选项自带 on 属性**，绝不在 wxml 里用
    //   {{form[key].indexOf(opt)}} 判选中——wx:for 项的 class 依赖外部数组时 setData 那个数组
    //   不会重渲染，选中态点不亮（本仓踩过，见 memory wechat-wxfor-external-array-class-no-rerender）。
    //   已选中但不在预设里的（老数据）也补进列表，不然编辑旧记录会看不见自己选过的那些。
    const multi = {};
    (cfg.fields || []).forEach((f) => {
      if (f.type !== 'multi') return;
      const picked = Array.isArray(form[f.key]) ? form[f.key] : [];
      // 症状词按物种：爬宠的「蜕皮不完整」「拒食」、鸟的「炸毛缩着」，跟猫狗那 16 个没有交集
      const presets = f.sug === 'symptom' ? fieldChips.symptomChipsFor(species) : [];
      const all = presets.concat(picked.filter((t) => presets.indexOf(t) < 0));
      multi[f.key] = all.map((t) => ({ t: t, on: picked.indexOf(t) >= 0 }));
    });
    // 「关于 TA」弹层瘦身（2026-10-01）：顶部改名行 + 填过的收小结、点「改」才展开；全空＝全展开（新用户不丢选项）。
    //   只对 basic 生效；别的编辑器（疫苗/护理/体重…）走原来的通用循环，一个字不变。
    const isBasic = !!cfg.basic;
    let ba = null;
    if (isBasic) {
      const fm = form;
      const aFilled = !!(fm.species || fm.color || fm.breed);
      const bFilled = !!(fm.sex || fm.sterilized);
      const hasAny = aFilled || bFilled || !!fm.birthday || !!fm.chipId;
      ba = {
        hasAny, aFilled, bFilled,
        expandA: !hasAny ? true : !aFilled,   // 填了就收小结，空就展开让填；全空＝全展开
        expandB: !hasAny ? true : !bFilled,
        expandBday: !hasAny, expandChip: !hasAny,
        sumA: [speciesLabelOf(fm.species), fm.color, fm.breed].filter(Boolean).join(' · '),
        sumB: [fm.sex, fm.sterilized].filter(Boolean).join(' · '),
        bdayText: fm.birthday ? fmtDateFull(fm.birthday) : '',
        chipText: fm.chipId ? '已登记' : '',
        // 展开态要用到的选项/称呼（sex/sterilized 的 chips、chipId 按物种换的称呼与提示、species 合规提示）
        sexOptions: (cfg.fields.find((x) => x.key === 'sex') || {}).options || [],
        sterilizedOptions: (cfg.fields.find((x) => x.key === 'sterilized') || {}).options || [],
        chipLabel: (cfg.fields.find((x) => x.key === 'chipId') || {}).label || '芯片号',
        chipPh: (cfg.fields.find((x) => x.key === 'chipId') || {}).ph || '',
        speciesHint: (cfg.fields.find((x) => x.key === 'species') || {}).hint || '',
      };
    }
    this._autoNext = ''; // 「下次到期日」自动预估值的痕迹：只有还是预估值时才允许被联动改写，用户手选过的日期不动
    this.setData({ editor: { open: true, kind, title: cfg.title, fields: cfg.fields, form, id: id || '', canDelete, catOptions: EXPENSE_CATS, speciesOptions: SPECIES_CHIPS, cycleOptions: fieldChips.CYCLE_CHIPS, sug, multi, isBasic, ba, nameEditing: false, nameDraft: this.data.petName } });
    this.snapForm();
  },
  onOpenEditor(e) { this.openEditor(e.currentTarget.dataset.kind, e.currentTarget.dataset.id || ''); },
  // 这只宠物几个月大：生日优先，其次年龄文本；都没有返回 null（= 按成年口径估，不瞎猜）
  ageMonths() {
    const b = (this._data && this._data.basic) || {};
    return petAgeMonths(b.birthday, (this._petMeta && this._petMeta.age) || '', this._ageAnchor());
  },
  // 年龄文字是哪天写下的：新后台记的 profile.ageAsOf → 没有就用建档那天（2026-09-19 · M-AGE，同 assistant-hook._ageDays）
  _ageAnchor() {
    const p = this._petProfile || {};
    return p.ageAsOf || ((this._createdAtOf || {})[this.data.petId]) || '';
  },
  // 刚设好一条会到期的提醒 → 顺手要一次微信订阅额度（用户手势内；拒绝/接口不可用都静默）
  //   ⚠️ 必须在【点击事件的同步流程里】调（微信硬规定：requestSubscribeMessage 只认用户点击行为，
  //   放进 wx.showModal 的回调里订阅框根本弹不出来——所以我们**不做"先弹个框劝你勾总是保持"**
  //   那种铺垫，铺垫改成半屏上的一行静态小字，见 components/reminder-picker 的 rp-tip）。
  //   已知代价：从「这条还没保存 → 保存」那条 modal 路径进来的这一次，额度领不到；
  //   记录本身照存不误，下次再领。为这点额度去把主保存路径搬进 modal 里，不值。
  //   ① 去掉 `if (!next) return` 这道门。原来只有"填了下次到期日"才要票，可**票是通用的**——
  //      记一次不舒服、称一次体重同样是"这个人在用养宠功能"，凭什么不能顺手攒？
  //      门开着的时候，绝大多数用户一次票都攒不到（线上实测推送恒为 0）。
  //   ② 改调 maybeAskReminderSub：节流和"静默模式"判定收在 utils/subscribe 里，
  //      调用点只管"这是不是一个合适的用户手势"，不各自写各自的防打扰逻辑。
  askReminderSub(trigger) {
    try { subscribeUtil.maybeAskReminderSub(trigger || 'petdata'); } catch (e) {}
  },

  // ── 加个提醒（2026-08-09 · 半屏组件 reminder-picker）───────────────────
  //   组件只管"选哪件事 + 哪天"，落库仍走本页唯一那条写入通道（mutateData），不另开第二条路。
  //   选中的事项落进**已有的** vaccines / deworming / cares 三类记录里，所以这一刀零后端改动。
  onOpenPicker() {
    if (!this.data.petId) { wx.showToast({ title: '先给 TA 做一张主页，就能开始记啦', icon: 'none' }); return; }
    this.setData({ pickerOpen: true });
    track('petdata_reminder_open', { source: 'petdata', petId: this.data.petId });
  },
  onPickerClose() { this.setData({ pickerOpen: false }); },

  // ── 便便记录（2026-08-09）────────────────────────────────────────────
  //   ⏪ 早些时候做成过「今天便便 ±」计次块，当天被推翻：计次假设人天天记，
  //      而真实行为是**正常的日子没人掏手机、只有不对劲才记**。改成"一条=一次"的记录制。
  onOpenPoop() {
    if (!this.data.petId) { wx.showToast({ title: '先给 TA 做一张主页，就能开始记啦', icon: 'none' }); return; }
    this.setData({ poopSheetOpen: true });
    track('petdata_poop_open', { source: 'petdata', petId: this.data.petId });
  },
  onPoopClose() { this.setData({ poopSheetOpen: false }); },
  // 点一条记录 = 放大看照片（这一屏就是给医生看的，能点开看清是刚需）
  onPoopPreview(e) {
    const i = +e.currentTarget.dataset.i;
    const row = (this.data.poops || [])[i];
    const urls = (row && row.photos) || [];
    if (urls.length) wx.previewImage({ current: urls[0], urls: urls });
  },
  onPoopSave(e) {
    const d0 = e.detail || {};
    if (!this.data.petId) { this.setData({ poopSheetOpen: false }); return; }
    const rec = Object.assign({
      id: uid(), date: d0.date || todayStr(), shape: d0.shape || '',
      flags: Array.isArray(d0.flags) ? d0.flags : [], photos: Array.isArray(d0.photos) ? d0.photos : [],
      note: d0.note || '',
    }, d0.none ? { none: true } : {}, this._meta());
    this.mutateData((d) => {
      d.health = d.health || {};
      d.health.poops = [rec].concat(d.health.poops || []);
    });
    this.setData({ poopSheetOpen: false });
    track('petdata_poop_add', { source: 'petdata', petId: this.data.petId, shape: rec.shape, flags: rec.flags.length, photos: rec.photos.length });
    wx.showToast({ title: '记好了', icon: 'none' });
    this.loadPoopPhotos();
  },
  // 私域 key → 短时展示链接。只在真要看这一屏时换（换到的缓存在 _photoUrls，同一次进出不重复换）。
  loadPoopPhotos() {
    const list = ((this._data && this._data.health) || {}).poops || [];
    const have = this._photoUrls || {};
    const keys = [];
    list.slice(0, 30).forEach((r) => {
      (Array.isArray(r.photos) ? r.photos : []).forEach((k) => {
        if (k && !/^https?:\/\//i.test(k) && !have[k] && keys.indexOf(k) < 0) keys.push(k);
      });
    });
    if (!keys.length) return;
    if (typeof api.signMediaKeys !== 'function') return;
    api.signMediaKeys(keys).then((r) => {
      this._photoUrls = Object.assign(this._photoUrls || {}, (r && r.urls) || {});
      this.render();
    }).catch(() => {}); // 换不到就显示"没拍"占位，不留破图、也不打扰用户
  },
  // 词表里没有的事 → 关掉半屏、交回原来那张护理表单（那里能自己写名字）
  onPickerCustom() { this.setData({ pickerOpen: false }); this.openEditor('care', ''); },
  onPickerSave(e) {
    // 🔴 首页 F2：订阅请求放在最前面——下面 mutateData 会 setData，之后就出了微信认的「点击行为同步流程」，
    //   订阅框弹不出来（以前这一行在 mutateData 后面，加完提醒那一下常常问不出来）。同 onDueDone 的做法。
    this.askReminderSub('picker_save');
    const d0 = e.detail || {};
    const cfg = FORMS[d0.kind];
    if (!cfg || !cfg.list || !this.data.petId) { this.setData({ pickerOpen: false }); return; }
    // cycleDays 从半屏带过来一起存：它是「下次的下次」算不算得出来的唯一依据。
    // 🔁 排 bug 4-4：疫苗 / 驱虫以前一个都不存（半屏点了「每 3 个月」，下次办完又按常见周期算回去）；
    //   现在存用户自己改过的那档（ownCycle），没改过不存——不然幼宠联苗 3 周那条按月龄的规则会被写死。
    const cyc = d0.kind === 'care' ? (d0.cycleDays || 0) : (Number(d0.ownCycle) || 0);
    const rec = this.formToRecord(d0.kind, { name: d0.name, date: d0.date, next: d0.next, note: '', cycleDays: cyc });
    if (!rec) { this.setData({ pickerOpen: false }); return; }
    this.mutateData((d) => {
      d.health = d.health || {};
      d.health[cfg.list] = [rec].concat(d.health[cfg.list] || []);
    });
    // 首页工作台自动摆上「接下来」那一格（幂等；用户删过就不会自动回来）——建了第一条提醒的人，
    //   下次回首页就该看见它，不用自己去加。
    benchUtil.maybeAutoAdd(this.data.petId, 'due', this._petProfile);
    // 回到首页那一条亮一下、标「刚加」（pages/pet _freshDue 读，30 分钟内有效）
    // 带上记录编号（排 bug 低 · 2026-10-13）：以前只记名字，同名的另一条（去年那针、另一类里同名的）也会被标「刚加」
    try { wx.setStorageSync('mm_due_fresh_' + this.data.petId, { name: rec.name, id: rec.id, at: Date.now() }); } catch (e2) {}
    this.setData({ pickerOpen: false });
    track('petdata_reminder_add', { source: 'petdata', petId: this.data.petId, kind: d0.kind, name: d0.name, lastUnknown: d0.date ? 0 : 1 });
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rec.next || '');
    // 🔁 排 bug 4-5：下次就是今天（上次那天选得很早）→ 说已经到日子了，别报一个日期让人以为还早
    const due = rec.next && rec.next <= todayStr();
    wx.showToast({ title: due ? '记好了 · 已经到日子了，今天提醒你' : (m ? ('记好了 · ' + Number(m[1]) + ' 年 ' + Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日提醒你') : '记好了'), icon: 'none', duration: 2400 });
  },

  // ── 「要按时做的」列表（首页 F2）：点一条展开三件事——做完了 / 改日期 / 不再提醒 ─────────────
  onDueRow(e) {
    const key = e.currentTarget.dataset.key || '';
    this.setData({ dueOpen: this.data.dueOpen === key ? '' : key });
  },
  // 改日期＝打开这一条的表单（下次日期那一格在里面）
  onDueEdit(e) { this.openEditor(e.currentTarget.dataset.kind, e.currentTarget.dataset.id || ''); },
  // 不再提醒：把这一条的下次日期清掉（记录本身不删，做过的照样留着）。先问一句，免得手滑。
  onDueStop(e) {
    const kind = e.currentTarget.dataset.kind;
    const id = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name || '';
    const cfg = FORMS[kind];
    if (!cfg || !cfg.list || !id) return;
    wx.showModal({
      title: '不再提醒' + (name ? '「' + name + '」' : '') + '？',
      content: '以前记的都还在，只是到日子不再喊你。想再提醒，点「加个提醒」重新加一条就好。',
      confirmText: '不再提醒', cancelText: '先留着',
      success: (r) => {
        if (!r.confirm) return;
        this.mutateData((d) => {
          d.health = d.health || {};
          (d.health[cfg.list] || []).forEach((x) => { if (x && x.id === id) x.next = ''; });
          // 只有下次日期的那条（「不记得了」建的）清掉日期就什么都不剩了，整条拿掉
          d.health[cfg.list] = (d.health[cfg.list] || []).filter((x) => !(x && x.id === id && !x.date));
        });
        this.setData({ dueOpen: '' });
        track('petdata_reminder_stop', { petId: this.data.petId, kind });
        wx.showToast({ title: '好，不再提醒了', icon: 'none' });
      },
    });
  },
  // 「做过的」右边「查看全部 ›」：展开下面原来那三张分类卡（疫苗 / 驱虫 / 洗澡·护理，能加能改）
  onDoneAll() { this.setData({ doneAllOpen: !this.data.doneAllOpen }); },
  // 每天的打卡在首页点；这一行进「最近 7 天谁做了什么」（G1 · 2026-10-12，原来是「去首页点 ›」）
  onGoCheckins() {
    if (!this.data.petId) return;
    wx.navigateTo({ url: '/pkg-social/checkin-week/checkin-week?petId=' + encodeURIComponent(this.data.petId) + '&name=' + encodeURIComponent(this.data.petName || '') });
  },
  _loadDailyLine(petId) {
    if (!petId || typeof api.getCheckins !== 'function') return;
    this._dailyLineFor = petId;
    // 首页刚拉过这只今天的打卡（60 秒内、之后没写过）就直接用
    const get = typeof api.getCheckinsCached === 'function' ? api.getCheckinsCached : api.getCheckins;
    get(petId).then((r) => {
      if (this.data.petId !== petId) return;
      const items = (r && Array.isArray(r.items)) ? r.items : [];
      this.setData({ dailyLine: items.map((x) => x.label).filter(Boolean).join(' · ') });
    }).catch(() => this.setData({ dailyLine: '' })); // 老后台没有打卡接口：这一段不摆
  },
  // ── 关弹层前的「别把他刚填的弄丢」守卫（2026-08-09）─────────────────────
  //   .mask 是 position:fixed;inset:0;z-index:50——**把顶栏那个「‹」整个盖住了**。用户在弹层里
  //   填完，顺手点左上角当「返回 / 填好了」，点到的其实是 mask ＝ 关闭并丢弃，一个字都不留、
  //   还没有任何提示，看起来就是"填了个记录，一返回就没了"。
  //   解法不是禁止点外面（那会让人关不掉），而是：动过的表单关之前先问一句，并把「保存」放在主位。
  snapForm() { this._formSnap = JSON.stringify((this.data.editor && this.data.editor.form) || {}); },
  editorTouched() { return JSON.stringify((this.data.editor && this.data.editor.form) || {}) !== (this._formSnap || ''); },
  onCloseEditor() {
    if (!this.editorTouched()) { this.setData({ 'editor.open': false }); return; }
    wx.showModal({
      title: '这条还没保存',
      content: '刚填的内容要保存下来吗？',
      confirmText: '保存', cancelText: '不保存', confirmColor: '#6E5AAE',
      success: (m) => {
        if (m.confirm) this.onEditorSave(); // 存不下去时 onEditorSave 会提示缺什么、弹层留在原地
        else this.setData({ 'editor.open': false });
      },
    });
  },
  noop() {},
  // 「关于 TA」瘦身（2026-10-01）：展开某一组 / 顶部改名。只 basic 用。
  onBasicExpand(e) { const g = e.currentTarget.dataset.g; if (g) this.setData({ ['editor.ba.expand' + g]: true }); },
  onBasicNameEdit() { this.setData({ 'editor.nameEditing': true, 'editor.nameDraft': this.data.petName }); },
  onBasicNameInput(e) { this.setData({ 'editor.nameDraft': e.detail.value }); },
  onBasicNameCancel() { this.setData({ 'editor.nameEditing': false }); },
  onBasicNameSave() {
    const nm = String((this.data.editor && this.data.editor.nameDraft) || '').trim();
    if (!nm) { wx.showToast({ title: '名字不能空着', icon: 'none' }); return; }
    if (nm === this.data.petName) { this.setData({ 'editor.nameEditing': false }); return; }
    const petId = this.data.petId;
    if (!petId) { wx.showToast({ title: '还没有 TA 的档案', icon: 'none' }); return; }
    if (this._savingName) return; this._savingName = true;
    // 改名单独走现成 PATCH /api/pets/[petId] 并 await——名字是公开 UGC，违规要当场给人话提示，
    //   不能走档案那条"本地先存、后台静默重试"的路（那条失败不吭声＝静默失败）。
    api.request('/api/pets/' + petId, { method: 'PATCH', data: { name: nm } })
      .then(() => {
        this._savingName = false;
        const pets = (this.data.pets || []).map((p) => (p.id === petId ? Object.assign({}, p, { name: nm }) : p));
        this._petMeta = Object.assign({}, this._petMeta, { name: nm });
        this.setData({ petName: nm, pets, 'editor.nameEditing': false, 'editor.nameDraft': nm });
        wx.showToast({ title: '名字改好了', icon: 'none' });
      })
      .catch((err) => {
        this._savingName = false;
        const data = (err && err.data) || {};
        const code = (err && err.code) || data.code;
        const msg = code === 'content_blocked'
          ? (data.failClosed ? '这会儿没法检查名字，稍后再改一次' : '这个名字没通过检查，换一个试试')
          : (data.error || '没改成，稍后再试');
        wx.showToast({ title: msg, icon: 'none', duration: 2600 });
      });
  },
  onEditorInput(e) { this.setData({ ['editor.form.' + e.currentTarget.dataset.k]: e.detail.value }); },
  onEditorDate(e) {
    const k = e.currentTarget.dataset.k; const v = e.detail.value;
    const patch = { ['editor.form.' + k]: v };
    // 疫苗/驱虫改了接种/驱虫日期，且「下次到期日」还是自动预估值 → 跟着重算（用户自己选过的日期不动）
    const kind = this.data.editor.kind; const form = this.data.editor.form || {};
    if (k === 'date' && (kind === 'vaccine' || kind === 'deworming' || kind === 'care') && form.next && form.next === this._autoNext) {
      const next = guessNextDue(kind, v, form.name, this.ageMonths(), this._dueOpts(form));
      patch['editor.form.next'] = next; this._autoNext = next;
    }
    this.setData(patch);
  },
  // 当前这只宠物的物种（编基本信息时以表单里刚选的为准，见 openEditor 的同款口径）
  _speciesNow() {
    const ed = this.data.editor || {}; const form = ed.form || {};
    if (ed.kind === 'basic' && form.species) return form.species;
    // 服务器那份还没回来（离线 / 刚进页）时退到本地档案里填过的物种，和 render 里 speciesNow 同一个来源
    //   （2026-09-19 · petdata-4：同名项按物种取周期，物种丢了「换水」就会拿到别的物种的天数）。
    return (this._petMeta && this._petMeta.species) || (((this._data && this._data.basic) || {}).species) || '';
  },
  // 传给 cycleDaysFor 的可选参数：用户点的周期 + 物种（消同名歧义）
  _dueOpts(form) {
    return { species: this._speciesNow(), cycle: Number((form || {}).cycleDays) || 0 };
  },
  // 「多久一次」chips：点一下就重算下次日期；再点一下同一个＝取消（回到不重复）
  onEditorCycle(e) {
    const days = Number(e.currentTarget.dataset.v) || 0;
    const form = this.data.editor.form || {};
    const cur = Number(form.cycleDays) || 0;
    const val = cur === days ? 0 : days;
    const patch = { 'editor.form.cycleDays': val };
    // 周期变了，「下次提醒」跟着重算——但用户手改过的日期不动（沿用 _autoNext 这条既有约定）
    if (!form.next || form.next === this._autoNext) {
      const next = val ? guessNextDue(this.data.editor.kind, form.date, form.name, this.ageMonths(), { species: this._speciesNow(), cycle: val }) : '';
      patch['editor.form.next'] = next; this._autoNext = next;
    }
    this.setData(patch);
  },
  onEditorCat(e) { this.setData({ 'editor.form.category': e.currentTarget.dataset.k }); },
  onEditorSelect(e) { this.setData({ ['editor.form.' + e.currentTarget.dataset.k]: e.currentTarget.dataset.v }); },
  // 物种：跟普通 select 的差别是——换了物种，品种/毛色的候选 chips 要跟着立刻换一批
  //   （比如从「猫」切到「狗」，毛色候选从三花/狸花换成黄白/黑白），不然候选跟表单里的物种对不上。
  onEditorSpecies(e) {
    const sp = e.currentTarget.dataset.v;
    const patch = { 'editor.form.species': sp };
    if (this.data.editor.kind === 'basic') {
      patch['editor.sug.breed'] = fieldChips.breedChipsFor(sp);
      patch['editor.sug.color'] = fieldChips.colorChipsFor(sp);
      // 芯片号/标识卡的称呼、以及龟那句"留好来源证明"，都跟着刚选的物种立刻变
      patch['editor.fields'] = _basicFieldsFor(FORMS.basic.fields, sp);
    }
    this.setData(patch);
  },
  // suggest 型：点 chip 填入该字段（再点同一枚=清空改自己输入），输入框仍可自由打字
  // multi 型字段（多选 chips）：toggle 那一项的 on，同时把「选中的字符串数组」同步回 form[k]，
  //   保存时 formToRecord 直接读 form[k] 就行，不用再从 chips 里反推。
  onEditorMulti(e) {
    const k = e.currentTarget.dataset.k;
    const i = +e.currentTarget.dataset.i;
    const list = ((this.data.editor.multi || {})[k] || []).slice();
    if (!list[i]) return;
    list[i] = Object.assign({}, list[i], { on: !list[i].on });
    this.setData({
      ['editor.multi.' + k]: list,
      ['editor.form.' + k]: list.filter((x) => x.on).map((x) => x.t),
    });
  },
  onEditorSuggest(e) {
    const k = e.currentTarget.dataset.k; const v = e.currentTarget.dataset.v;
    const form = this.data.editor.form || {};
    const clearing = form[k] === v;
    const patch = { ['editor.form.' + k]: clearing ? '' : v };
    // 疫苗/驱虫选了类型 → 按常见周期预填「下次到期日」（只在为空或还是上次预估值时；预估可改可清）
    const kind = this.data.editor.kind;
    if (k === 'name' && (kind === 'vaccine' || kind === 'deworming' || kind === 'care')) {
      // 选中词表里的项 → 顺手把「多久一次」也点上（用户看得见我们按什么周期算的，也随时能改）。
      //   ⚠️ 只在用户还没自己点过周期时预填，别覆盖他的选择。
      if (!clearing && kind === 'care' && !Number(form.cycleDays)) {
        const hit = fieldChips.reminderItem(v, this._speciesNow());
        if (hit && hit.days) patch['editor.form.cycleDays'] = hit.days;
      }
      if (!clearing && (!form.next || form.next === this._autoNext)) {
        const next = guessNextDue(kind, form.date, v, this.ageMonths(), this._dueOpts(Object.assign({}, form, { cycleDays: patch['editor.form.cycleDays'] != null ? patch['editor.form.cycleDays'] : form.cycleDays })));
        patch['editor.form.next'] = next; this._autoNext = next;
      } else if (clearing && form.next && form.next === this._autoNext) {
        patch['editor.form.next'] = ''; this._autoNext = ''; // 取消选类型 → 连带清掉预估值，别留一个来历不明的日期
      }
    }
    this.setData(patch);
  },

  onEditorSave() {
    const kind = this.data.editor.kind; const cfg = FORMS[kind]; const form = this.data.editor.form || {};
    // 🔴 绝不说假话：没有宠物 id 时下面每条写入通道都会静默 return，而结尾照样弹「已保存」——
    //   用户眼里就是"填了、说存好了、回来却没有"。存不了就直说，并且把表单留着别关掉。
    if (!this.data.petId) { wx.showToast({ title: '还没有 TA 的档案，记不下来', icon: 'none' }); return; }
    if (cfg.basic) {
      const breed = String(form.breed || '').trim().slice(0, 30);
      const color = String(form.color || '').trim().slice(0, 20);
      const species = String(form.species || '').trim();
      const chipId = String(form.chipId || '').trim().slice(0, 40);
      // basicDirty=档案编辑器里真实保存过 → pushToServer 才携带档案字段。快记/走失等普通推送不带，
      //   否则本地镜像会把主页抽屉/AI 助手改的品种静默回滚（对抗审查 2026-07-04 揪出的 blocker）。
      this.mutateData((d) => { d.basic = { species, color, birthday: form.birthday || '', sex: form.sex || '', sterilized: form.sterilized || '', breed, chipId }; d.basicDirty = true; });
      // _petMeta 同步刷新（AI 台词/建议 chips 用得到）；顶栏 topSub 不用在这儿手动算——
      // 上面 mutateData 已经带着刚存的 d.basic 跑过一遍 render()，topSub 已经是新值了。
      this._petMeta = Object.assign({ species: '', age: '', color: '' }, this._petMeta, { breed, species, color });
    } else if (cfg.list) {
      const rec = this.formToRecord(kind, form);
      if (!rec) {
        const tip = kind === 'weight' ? '体重要填个大于 0 的数字哦' : (kind === 'vaccine' ? '给这针起个名字吧，比如 狂犬疫苗' : (kind === 'deworming' ? '选一个驱虫类型吧，比如 体内驱虫' : '填一点内容再保存～'));
        wx.showToast({ title: tip, icon: 'none' }); return;
      }
      const editId = this.data.editor.id;
      // 「已经打了」补的新记录存下后，把触发它的那条旧记录的 next 清掉（2026-07-29）——不清的话
      // 旧记录会一直满足到期扫描条件(过期扫描的 60 天下界只是兜底，这里是用户一确认就立刻生效的那道)，
      // 明明已经补记了却继续在提醒卡/AI 台词/宠物气泡里念叨同一件事。只在「新建」时联动，编辑旧记录
      // 本身不触发（这条路径本来就不是从 onDueDone 来的）。
      const dueSrc = (!editId && this._dueSource && this._dueSource.kind === kind) ? this._dueSource : null;
      this.mutateData((d) => {
        const bag = (cfg.list === 'expenses' || cfg.list === 'walks') ? d : (d.health = d.health || {}, d.health);
        const list = (bag[cfg.list] || []).slice();
        const idx = editId ? list.findIndex((r) => r && r.id === editId) : -1;
        if (idx >= 0) { rec.id = editId; list[idx] = rec; } else list.unshift(rec);
        if (dueSrc && dueSrc.id) {
          const src = list.find((r) => r && r.id === dueSrc.id && r.id !== rec.id);
          if (src) src.next = '';
          // 首页 F2：「上次是哪天 → 不记得了」建的那条只有下次日期、没有做过的日期——办完以后它什么也不剩，
          //   整条拿掉（不然「查看全部」里会多一条没日期的空行）。有日期的照旧只清下次日期，做过的记录留着。
          if (src && !src.date) list.splice(list.indexOf(src), 1);
        }
        bag[cfg.list] = list;
      });
      this._dueSource = null;
    } else if (cfg.textField) {
      const val = String(form[cfg.fields[0].key] || '').trim();
      this.mutateHealth((hh) => { hh[cfg.textField] = val; });
    } else if (kind === 'vet') {
      this.mutateHealth((hh) => { hh.vetName = String(form.vetName || '').trim(); hh.vetPhone = String(form.vetPhone || '').trim(); });
    }
    // 工作台自动上台（T-HOME 刀4）：记的是哪一类 → 对应工具块自动出现在首页工作台，收口在
    //   maybeAutoAdd 一个函数（幂等，已经在工作台上/删过都不会重复添加/不会自动回来）。
    //   疫苗/驱虫映射到「接下来」——它本来就恒摆，这里调用多半是空操作，保留只为映射表完整。
    //   symptom 刻意**不在**这张表里：记了一次不舒服就往首页永久摆一块「不舒服」，等于把一次
    //   偶发的小状况钉成常驻提醒，天天看见。这一格只能用户自己想加才加（同它不进建议池的道理）。
    // 顺手攒一张票（2026-08-14 放开）：原来只有「疫苗/驱虫/护理 且填了下次到期日」才要票，
    //   于是只记体重、只记不舒服的人一张也攒不到，到期那天照样推不出去。票是通用的，
    //   任何一次"我在认真用养宠功能"的保存都值得顺手攒一张。节流交给 utils/subscribe。
    this.askReminderSub('record_save');
    // walk 已不在首页货架上（2026-08-14 下架），从这张表里一并摘掉——留着会让 maybeAutoAdd
    //   拿一个白名单外的类型去查，白跑一趟。
    const BENCH_TYPE_OF_KIND = { weight: 'weight', expense: 'expense', medication: 'medication', vet: 'vet', vaccine: 'due', deworming: 'due' };
    const benchType = BENCH_TYPE_OF_KIND[kind];
    const addedToBench = (benchType && this.data.petId) ? benchUtil.maybeAutoAdd(this.data.petId, benchType, this._petProfile) : false;
    // 「自己加一个」（1e）：从首页那排进来记的护理 → 首页多一格只看这个名字的（care:<名字>），不和别的护理混在一格里。
    let ownAdded = '';
    if (kind === 'care' && this._ownBench && this.data.petId) {
      const nm = String(form.name || '').trim();
      if (nm && benchUtil.addOwnCare(this.data.petId, nm)) ownAdded = nm.slice(0, 12);
    }
    this._ownBench = false;
    this.setData({ 'editor.open': false });
    track('petdata_save', { source: 'petdata', petId: this.data.petId, kind });
    // 🔴 把算好的日子说出来（2026-08-14）：原来存完只说一句「已保存」，用户不知道这件事
    //   有没有人接手——而"到期我会替你记着"恰恰是这个功能唯一值钱的地方，不说等于没做。
    //   有下次日期就报日期；算不出就如实说还能补，绝不含糊承诺一个不存在的提醒。
    //   （「加个提醒」半屏那条路径 2026-08-09 起已经会说「到期我提醒你」，这里把两条路径的
    //    口径统一成带具体日期的这一句，同一件事在两处不能一处有承诺一处没有。）
    let tip = addedToBench ? '已保存 · 放到首页工作台了' : '已保存';
    if (kind === 'vaccine' || kind === 'deworming' || kind === 'care') {
      const nm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(form.next || '');
      // toast 一行放得下的字数有限，日期写成「11月9日」而不是「2026.11.9」——
      //   年份对"下次什么时候"这件事没有信息量，只会把这句话挤成两行。
      // 🔁 排 bug 4-5：下次是今天 → 「已经到日子了」；自己点了一个过去的日子 → 如实说已经过了，不再说「X 月 X 日提醒你」
      const nx = form.next || ''; const t0 = todayStr();
      tip = !nm ? '记好了 · 下次什么时候做，随时能补上'
        : (nx === t0 ? '记好了 · 已经到日子了，今天提醒你'
          : (nx < t0 ? '记好了 · 这件已经过了日子，记得补上' : ('记好了 · ' + Number(nm[2]) + '月' + Number(nm[3]) + '日提醒你')));
    }
    if (ownAdded) tip = '记好了 · 首页多了一格「' + ownAdded + '」';
    wx.showToast({ title: tip, icon: 'none' });
  },

  onEditorDelete() {
    const kind = this.data.editor.kind; const cfg = FORMS[kind]; const editId = this.data.editor.id;
    if (!cfg || !cfg.list || !editId) return;
    wx.showModal({ title: '删除这条记录？', content: '删了就找不回来了哦', confirmText: '删除', confirmColor: '#e8547a', success: (m) => {
      if (!m.confirm) return;
      this.mutateData((d) => { const bag = (cfg.list === 'expenses' || cfg.list === 'walks') ? d : (d.health = d.health || {}, d.health); bag[cfg.list] = (bag[cfg.list] || []).filter((r) => r && r.id !== editId); });
      this.setData({ 'editor.open': false });
      track('petdata_delete', { source: 'petdata', petId: this.data.petId, kind });
      wx.showToast({ title: '已删除', icon: 'none' });
    } });
  },

  recordToForm(kind, r) {
    r = r || {};
    // care 的字段形状跟疫苗/驱虫一样（名称+做的日期+下次提醒+备注），并进同一分支，不另写一份
    if (kind === 'care') return { name: r.name || '', date: r.id ? (r.date || '') : (r.date || todayStr()), cycleDays: Number(r.cycleDays) || 0, next: r.next || '', note: r.note || '' };
    // 🔁 排 bug 4-4：疫苗 / 驱虫的周期（半屏里点的）跟着表单走一圈，改一下日期再存不会丢。
    // 🔁 排 bug 4-6：已有的那条没有「做的日子」（「不记得了」建的、只排了下次）→ 表单里也空着，
    //   不再自动填今天——以前点「改日期」改完下次日子，存完平白多出一条「今天做过」。新记一条（没有 id）才默认今天。
    if (kind === 'vaccine' || kind === 'deworming') return { name: r.name || '', date: r.id ? (r.date || '') : (r.date || todayStr()), cycleDays: Number(r.cycleDays) || 0, next: r.next || '', note: r.note || '' };
    if (kind === 'medication') return { name: r.name || '', dosage: r.dosage || '', cycle: r.cycle || '', note: r.note || '' };
    if (kind === 'weight') return { value: r.value != null && r.value !== '' ? String(r.value) : '', date: r.date || todayStr() };
    if (kind === 'symptom') return { tags: Array.isArray(r.tags) ? r.tags.slice() : [], date: r.date || todayStr(), note: r.note || '' };
    if (kind === 'expense') return { amount: fenToYuanInput(r.amountFen), category: r.category || 'food', date: r.date || todayStr(), note: r.note || '' };
    if (kind === 'walk') return { duration: r.durationMin ? String(r.durationMin) : '', distance: r.distanceKm ? String(r.distanceKm) : '', date: r.date || todayStr(), note: r.note || '' };
    return {};
  },
  // 健康记录（疫苗/驱虫/用药/体重）每条带来源标签 source:'user'/verified/updatedAt（Pet Identity 数据预留，
  //   EXEC_BRIEF_B §5）：用户自填=user；编辑一条记录 updatedAt 会刷新为当天（formToRecord 重建、id 保留）。
  _meta() { return { source: 'user', verified: false, updatedAt: todayStr() }; },
  formToRecord(kind, f) {
    f = f || {}; const id = uid();
    // 判空注意：date 有 todayStr() 默认值，不能当「填过内容」——疫苗/驱虫必须有名字、体重必须大于 0，否则会存出「(未命名)」/0kg 脏记录。
    // care 多存一个 cycleDays（用户点的「多久一次」，天数）。pets.profile 是 JSONB 浅合并，
    //   后端一行不用改（已核实 api/pets/[petId].js：profile = COALESCE(profile,'{}') || 新值，无字段白名单）。
    if (kind === 'care') { const name = String(f.name || '').trim(); if (!name) return null; return Object.assign({ id, name, date: f.date || '', cycleDays: Number(f.cycleDays) || 0, next: f.next || '', note: String(f.note || '').trim() }, this._meta()); }
    if (kind === 'vaccine' || kind === 'deworming') {
      const name = String(f.name || '').trim(); if (!name) return null;
      // 周期只有用户自己定过才带（排 bug 4-4）；后台 cleanDated 收 cycleDays，0 不写
      const cyc = Number(f.cycleDays) || 0;
      return Object.assign({ id, name, date: f.date || '' }, cyc > 0 ? { cycleDays: cyc } : {}, { next: f.next || '', note: String(f.note || '').trim() }, this._meta());
    }
    if (kind === 'medication') { const name = String(f.name || '').trim(); if (!name && !String(f.dosage || '').trim() && !String(f.cycle || '').trim() && !String(f.note || '').trim()) return null; return Object.assign({ id, name, dosage: String(f.dosage || '').trim(), cycle: String(f.cycle || '').trim(), note: String(f.note || '').trim() }, this._meta()); }
    if (kind === 'weight') {
      const unit = fieldChips.weightUnitFor((this._petMeta && this._petMeta.species) || '');
      const value = fieldChips.roundWeight(f.value, unit);   // 克按整数、公斤保留两位
      if (!(value > 0)) return null;
      return Object.assign({ id, value, unit, date: f.date || '' }, this._meta());
    }
    // 症状：一个都没选、也没写补充 → 不存（date 有默认值不算"填过内容"，同上面几条的判空口径）
    if (kind === 'symptom') {
      const tags = (Array.isArray(f.tags) ? f.tags : []).filter(Boolean).slice(0, 12);
      const note = String(f.note || '').trim().slice(0, 200);
      if (!tags.length && !note) return null;
      return Object.assign({ id, tags, note, date: f.date || '' }, this._meta());
    }
    if (kind === 'expense') { const amountFen = Math.round((Number(f.amount) || 0) * 100); if (!amountFen && !String(f.note || '').trim()) return null; return { id, amountFen, category: f.category || 'other', date: f.date || '', note: String(f.note || '').trim() }; }
    if (kind === 'walk') { const durationMin = Math.round(Number(f.duration) || 0); const distanceKm = Math.round((Number(f.distance) || 0) * 100) / 100; if (!durationMin && !distanceKm && !String(f.note || '').trim()) return null; return { id, durationMin, distanceKm, date: f.date || '', note: String(f.note || '').trim() }; }
    return null;
  },

  // ── 落库：本地即存(标 dirty) → 重渲染 → 后端补推 ──────────
  // 实现搬进了 utils/pet-records.js（首页工作台要复用同一份三道保护，见该文件抬头注释）；
  //   这里留同名薄封装，调用点（onEditorSave / onPoopSave / onPickerSave 等）一处不改。
  //   ⚠️ 走丢 / 扫牌拨号 2026-09-19 起不走这里（mutate 会把 lost 的改动丢掉），走 _commitLost。
  mutateData(fn) {
    const fresh = petRecords.mutate(this.data.petId, fn);
    if (!fresh) return;
    this._data = fresh;
    this.render();
  },
  mutateHealth(fn) { this.mutateData((d) => { d.health = d.health || {}; fn(d.health); }); },
});
