// 首页工作台「顺手记」工具块解析器（T-HOME，2026-07-29）。
//   与 utils/pet-blocks.js（主页块）故意分开、不共用一份过滤逻辑——
//   主页块"没内容就不给加"（怕朋友看到空块）；工具块恰恰要给"没数据也能记第一笔"的入口，
//   过滤方向正相反，硬塞进同一份会互相打架。
//   ⚠️ 只读本地/服务器实时字段，不落库任何内容快照——体重/到期这些数字随时随宠物数据变。
//
// 展示块形状（喂给 components/pet-blocks 的「工具」内容分支，tool:true）：
//   { id, type, size, tool:true, wide?, big?, unit?, label?, title?, hint?, view?, add?, step?, dial? }
//   有 big → 大数字卡（今天吃了/体重/...）；否则是文字卡（接下来/在吃的药）。
//   id 恒等于 type——工具块一种类型最多摆一份，不像主页块允许多个链接块，type 本身就是稳定唯一 id。
//
// 点一格会发生什么，由这三个字段决定（页面侧 onBenchTapBlock 按这个顺序判）：
//   step:true → 卡里自带 −/＋ 两颗按钮就地加减，点卡片其余地方走 view/add 导航（食/水）
//   dial      → 一键拨号（TA 的医院填过电话时）
//   add       → 跳养宠数据并**直接弹出那张录入表单**（?view=X&add=X）
//   view      → 只跳到对应详情视图看
//   现在点下去就是那张表单，填完数字保存，停在对应详情页正好看见刚记的那条。
//   （首页仍然零原生输入控件——输入永远发生在 petdata 页，iOS 18.4+ 那条红线不破。）
//
// 布局存储规则（T-HOME 刀3，2026-07-29）：
//   _defaultTypes()＝从没进过工作台装修态的新用户看到的默认摆法(接下来/今天吃了恒摆，体重有数据才带)；
//   一旦用户打开过装修态(哪怕什么都没改)，store.setBenchLayout 就会把当时的类型列表存成
//   mm_bench_layout，之后恒读这份存的布局，不再用 _defaultTypes 的"体重没数据就隐藏"规则——
//   写进 mm_bench_layout 的每一项都是「用户的布局」，空态也该显邀请文案，不能悄悄消失
//   （那会让人以为拖丢了，见「系统摆的 vs 你自己要的」这条项目红线）。

const store = require('./store');
const hookUtil = require('./assistant-hook');
const fieldChips = require('./field-chips');

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function daysAgoStr(n) {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function monthPrefix() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1); }
// 「几天前」：只说到 30 天，再久就没必要精确了（这是给"最近怎么样"用的，不是做时间轴）
function _agoText(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return '';
  const then = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - then) / 86400000);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 30) return days + ' 天前';
  return '30 天前';
}
// 「还有几天到期」：返回天数（负数＝已过期），认不出日期返回 null。
//   ⚠️ 跟 assistant-hook.soonestDue 里那份是同一个算法，但**刻意不共用**：那边算完还要过
//   14 天窗口 / 60 天下界两道筛子（「接下来」只报最近要紧的那一件），这里的驱虫/护理格子
//   要的是"不管多远都如实说还有几天"。共用会把两种口径搅在一起，改一边坏另一边。
function _daysUntil(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  return Math.round((target - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
}

// ── 每种类型的展示信息 + 加块小样用的中文名 ──────────────────────────────
const LABELS = {
  due: '接下来', weight: '体重', poop: '便便',
  expense: '养宠开销', medication: '在吃的药', symptom: '不舒服', vet: 'TA 的医院',
  deworming: '驱虫', care: '洗澡 · 护理', allergy: '过敏 / 忌口',
};
// 每块左上角那枚线性图标（2026-07-29 改版）：卡片有了"物件感"，一眼扫过去靠图形区分类目，
//   不用逐个读标题。全部取自 assets/icons 既有资产，不新造、不用 emoji（图标手册铁律）。
const ICONS = {
  due: '/assets/icons/bell.svg',        // 到期提醒（疫苗/驱虫都可能，用铃铛比 vaccine 更通用）
  poop: '/assets/icons/poop.svg', // 便便：线性三层轮廓，不用 emoji（图标手册铁律）
  weight: '/assets/icons/scale.svg',
  expense: '/assets/icons/receipt.svg',
  medication: '/assets/icons/pill.svg',
  symptom: '/assets/icons/alert.svg',
  vet: '/assets/icons/hospital.svg',
  // 2026-07-31 新增三格，全部取自健康档案那一页已在用的同款图标（同一件事在两处长得一样）
  deworming: '/assets/icons/bug.svg',
  care: '/assets/icons/flower.svg',
  allergy: '/assets/icons/ban.svg',
};

// 体重滚轮的两列取值（整数 0–99 / 小数 0–9）。放在这里而不是页面里：它是「体重这个类目
//   长什么样」的领域知识，组件只负责把 range 渲染成滚轮，不该知道体重的量纲。
//   2026-08-21 按物种分单位（刀 5）：克制物种（仓鼠/鸟/爬宠/龟/鱼/豚鼠/龙猫）走「十位 + 个位」
//   两列 = 0–1999 克、1 克精度；公斤制（猫/狗/兔）保持原来的「整数 + 一位小数」。
//   为什么不能都用公斤：45 克的仓鼠存成 0.045kg，落库取整会变成 50 克（见 field-chips.roundWeight）。
const WEIGHT_INT = (function () { const a = []; for (let i = 0; i <= 99; i++) a.push(String(i)); return a; }());
const WEIGHT_DEC = (function () { const a = []; for (let i = 0; i <= 9; i++) a.push('.' + i); return a; }());
const WEIGHT_RANGE = [WEIGHT_INT, WEIGHT_DEC];
const GRAM_TEN = (function () { const a = []; for (let i = 0; i <= 199; i++) a.push(String(i * 10)); return a; }());
const GRAM_ONE = (function () { const a = []; for (let i = 0; i <= 9; i++) a.push('+' + i); return a; }());
const WEIGHT_RANGE_G = [GRAM_TEN, GRAM_ONE];
function weightRangeFor(species) {
  return fieldChips.weightUnitFor(species) === 'g' ? WEIGHT_RANGE_G : WEIGHT_RANGE;
}
// 滚轮的两列索引 → 真实体重值；反向由 _weightPickValue 算。unit 决定两列怎么合成。
function weightFromPick(value, unit) {
  const a = value || [];
  if (unit === 'g') {
    const i = Math.max(0, Math.min(GRAM_TEN.length - 1, Number(a[0]) || 0));
    const j = Math.max(0, Math.min(GRAM_ONE.length - 1, Number(a[1]) || 0));
    return i * 10 + j;
  }
  const i = Math.max(0, Math.min(WEIGHT_INT.length - 1, Number(a[0]) || 0));
  const j = Math.max(0, Math.min(WEIGHT_DEC.length - 1, Number(a[1]) || 0));
  return Math.round((i + j / 10) * 10) / 10;
}
function _weightPickValue(v, unit, species) {
  const n = Number(v);
  const base = (n > 0) ? n : fieldChips.weightDefaultFor(species);   // 没称过时停在这个物种的常见量级
  if (unit === 'g') {
    const g = Math.max(0, Math.min(1999, Math.round(base)));
    return [Math.floor(g / 10), g % 10];
  }
  const i = Math.max(0, Math.min(99, Math.floor(base)));
  const j = Math.max(0, Math.min(9, Math.round((base - Math.floor(base)) * 10)));
  return [i, j];
}
// 这只宠物的物种：优先用调用方传进来的（pets 顶层列），回落本地档案镜像。
function _speciesOf(petId, species) {
  if (species) return species;
  const d = store.getPetData(petId) || {};
  return (d.basic && d.basic.species) || '';
}

// 「接下来」：下一件要按时做的事。
//   14 天窗口只该决定"要不要变色报警"，不该决定"说不说这件事"。
//   现在三档：① 14 天内/已过期 → 带信号色 ② 更远的一件 → 如实说，安静色 ③ 真没有下次日期 → 才说不用操心。
// 同一件事只看最新那条（跟档案页 currentDueIds 同口径）：去年那针的 next 停在过去，不该再冒出来。
function _nextUpcoming(petId, serverProfile) {
  // 🔁 排 bug 4-3（2026-10-13）：本机 / 服务器取哪份，跟头顶那句同一个口子（assistant-hook.dueLists）
  const h = hookUtil.dueLists(petId, serverProfile);
  const lists = [h.vaccines, h.deworming, h.cares];
  // 🔴 2026-09-19（M-DUE-LATEST / petdata-10）：以前是先挑「带 next 的」、再在里面挑最新——
  //   主人补记了一条同名的、选了「不重复」（没有 next），旧那条照样被当成最新。
  //   现在改成和档案页、soonestDue 同一个口子 fieldChips.currentDueRecords：先在全部记录里挑最新，再看它有没有 next。
  let best = null;
  lists.forEach((list) => fieldChips.currentDueRecords(list).forEach((r) => {
    const days = _daysUntil(r.next);
    if (days == null || days < 0) return;          // 过期的那支由 soonestDue 管（它带 60 天下界）
    if (!best || days < best.days) best = { name: r.name || '下一件事', days: days };
  }));
  return best;
}
function _dueBlock() {
  return function (petId, serverProfile) {
    let due = null;
    try { due = hookUtil.soonestDue(petId, serverProfile); } catch (e) {}
    if (due) {
      const overdue = due.days < 0;
      // 日期从标题里挪进副标（2026-08-09）：副标才染得了色，标题保持墨色不喊叫；
      //   顺带把「点开去看看」这句废话去掉——右边那个 › 已经在说"可以点"了。
      const when = overdue ? ('已过期 ' + (-due.days) + ' 天') : (due.days === 0 ? '今天到期' : ('还有 ' + due.days + ' 天'));
      // 有到期项＝这里是「看一眼详情」，不是「马上记一笔」，所以只给 view 不给 add。
      //   在此之前，处理一件到期的事要「点开这一格 → 进健康页 → 找到那条 → 点已经打了 → 存表单」，
      //   五步。而这是提醒这条线上**唯一真正的闭环动作**——闭不上环，到期项就一直挂着、
      //   一直念叨，用户最后把整个提醒当噪音。现在首页一点就完成，下次日期自动往后排。
      //   顺带：这一下也是全 App 和提醒最相关的手势，正好用来攒微信推送额度（见 utils/subscribe）。
      //   act 只在**认得出是哪条记录**时才给（kind+id 齐全）：认不出就老老实实让他点进去处理，
      //   绝不猜一条去改——改错一条医疗记录比多点两下严重得多。
      const canDone = !!(due.kind && due.id);
      // days：首页 E7（2026-10-11）按它判「7 天内到日子」→ 整条变紫、排到打卡后面（见 pages/pet _rebuildBench）。
      return { type: 'due', size: 's21', wide: true, title: due.name || due.tag, hint: when, days: due.days,
        level: overdue ? 'overdue' : 'soon', view: 'hdue',
        act: canDone ? 'done' : '', actLabel: canDone ? (due.kind === 'vaccine' ? '已经打了' : '已经做了') : '',
        dueKind: due.kind || '', dueId: due.id || '', dueName: due.name || due.tag || '' };
    }
    const next = _nextUpcoming(petId, serverProfile);
    if (next) {
      return { type: 'due', size: 's21', wide: true, title: next.name, hint: '还有 ' + next.days + ' 天', view: 'hdue' };
    }
    // 🔴（2026-07-30 真机走查发现）「一条都没有」和「记过、但都不在近 14 天内」是两码事，
    //   不能共用同一句「还没有记录」——那样刚记完一针疫苗（下次要 2 个月后才打）的人，
    //   回首页看到的还是「还没有记录」，等于说了句假话，白记一场。
    //   soonestDue 只回答"有没有快到期的"，回答不了"到底记没记过"，这里必须自己另查一遍。
    const d = store.getPetData(petId);
    const h = (d && d.health) || {};
    const sh = (serverProfile && serverProfile.health) || {};
    const any = (a, b) => ((Array.isArray(a) && a.length > 0) || (Array.isArray(b) && b.length > 0));
    const hasAny = any(h.vaccines, sh.vaccines) || any(h.deworming, sh.deworming) || any(h.cares, sh.cares);
    if (hasAny) {
      // 走到这里＝记过东西，但**一条都没设下次日期**（2026-08-09 起：有下次日期的都被上面那两支接走了）。
      //   所以这句话现在是准的：确实没有任何排期，不用操心。顺手邀请他设一个，比干说"不用操心"有用。
      return { type: 'due', size: 's21', wide: true, title: '最近不用操心', hint: '加个提醒', view: 'hdue', add: 'pick' };
    }
    // 真的一条都没有＝这一格的全部价值就是"建第一条"。2026-08-09 起不再直接弹疫苗表单
    //   （"记一笔疫苗"预设了他知道自己要记什么），改成开「加个提醒」半屏：点开是一排常用事项，
    //   新养宠人在那一屏才知道原来有这些事要按时做。add:'pick' 由 petdata onLoad 接住。
    return { type: 'due', size: 's21', wide: true, title: '还没有记录', hint: '加个提醒', view: 'hdue', add: 'pick' };
  };
}

//   这不是嫌它丑，是三条证据指向同一个结论：
//     ① 记完没有任何人用——喂食/换水次数全 App 零下游：不进 AI 读的资料、不进寄养照护卡、
//        不上主页、不触发任何提醒。点一下除了明天变回 0，App 里没有一处会因此不同。
//     ② 外面也没人要——中国区五款同类 App 的评论翻下来，主动说想记喂食的只有一条；
//        被反复点名感谢的永远是「到期提醒」。手动记录类产品约六成人 14 天内停手。
//     ③ 团队自己早就定过同一条规矩——2026-08-09「今天便便 ±」上午做出来当天被推翻：
//        「计次是打卡思维，假设人每天都会记；真实行为是正常的日子没人掏手机，只有看着不对劲才记」。
//        同一条道理，吃饭喝水也该按它走。
//   🔴 数据一条没删：daily.food / daily.water 仍在服务器上（每类留最近 400 天），
//      口径和清洗逻辑（lib/pet-profile.cleanDaily）原样保留，随时能把界面接回来。
//   真正让「喂了没」成立的形态是**多人共养对账**（上一顿是谁、几点喂的，全家能看见），

// 「便便」（2026-08-09 · 用户反馈会记这个）
//   ⏪ 早上做成过「今天便便 ±」计次块，当天推翻：计次是打卡思维，假设人天天记；
//      真实行为是**正常的日子没人掏手机，只有看着不对劲才记**。改成记录制（health.poops）。
//   这一格因此不显示数字，而是显示**状态**：平时安静陈述"上次几天前 · 什么样"；
//   连着 2 天不对劲（中文兽医普遍的 48 小时就医门槛）→ 变信号色，并把"连着几天"说出来，
//   那正是主人自己算不出、而医生第一句就要问的东西。
const POOP_ABNORMAL = ['软便', '糊状', '拉稀'];
function _poopAbnormal(r) {
  if (!r || r.none) return false;
  if (POOP_ABNORMAL.indexOf(String(r.shape || '')) >= 0) return true;
  return Array.isArray(r.flags) && r.flags.length > 0;
}
function _poopBlock() {
  return function (petId, serverProfile) {
    const d = store.getPetData(petId);
    const h = (d && d.health) || {};
    const sh = (serverProfile && serverProfile.health) || {};
    const rows = (Array.isArray(h.poops) && h.poops.length ? h.poops : (Array.isArray(sh.poops) ? sh.poops : []))
      .filter(Boolean).slice().sort((a2, b2) => String(b2.date || '').localeCompare(String(a2.date || '')));
    if (!rows.length) {
      return { type: 'poop', size: 's11', title: '便便', hint: '不对劲时拍一张', view: 'poop' };
    }
    // 连着几天不对劲（今天还没记不算断，跟档案页 poopStats 同口径）
    const byDate = {};
    rows.forEach((r) => { const k = String(r.date || ''); if (k) (byDate[k] = byDate[k] || []).push(r); });
    let streak = 0;
    for (let i = 0; i < 14; i++) {
      const day = daysAgoStr(i);
      const recs = byDate[day];
      if (!recs || !recs.length) { if (i === 0) continue; break; }
      if (recs.some(_poopAbnormal)) streak += 1; else break;
    }
    const last = rows[0];
    const ago = -(_daysUntil(last.date) || 0);
    const when = ago <= 0 ? '今天' : (ago === 1 ? '昨天' : (ago + ' 天前'));
    if (streak >= 2) {
      return { type: 'poop', size: 's11', title: (last.shape || '不太对劲'), hint: '连着 ' + streak + ' 天了', level: 'soon', view: 'poop' };
    }
    return { type: 'poop', size: 's11', title: when + (last.none ? ' · 没拉' : (last.shape ? (' · ' + last.shape) : '')), hint: '点开看看', view: 'poop' };
  };
}

function _latestSorted(list) {
  const arr = (Array.isArray(list) ? list : []).filter((r) => r && (r.value || r.value === 0));
  if (!arr.length) return null;
  return arr.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

// 「体重」：有记录显最新值 + 较上次涨跌；一条都没有时给邀请态（不再整块消失——见文件头「存储演进」）。
function _weightBlock() {
  return function (petId, serverProfile, species) {
    const d = store.getPetData(petId);
    const sp = _speciesOf(petId, species);
    const unit = fieldChips.weightUnitFor(sp);
    const arr = _latestSorted(d.health && d.health.weights) || _latestSorted(serverProfile && serverProfile.health && serverProfile.health.weights);
    //   pick:true → 卡片底部那颗「称一次」是个 <picker>，点了从底部升起系统滚轮，选完即存，
    //   全程不离开首页。这是「顺手记」三个字真正的兑现——原来点一下要跳走一整页才能填一个数。
    //   ⚠️ 用 picker 而不是 input：本页零原生输入控件是硬红线（iOS 18.4+ 整页点不动），
    //   而 picker 不唤起键盘、petdata/boarding 早就在用，安全。
    if (!arr) {
      return { type: 'weight', size: 's11', title: '体重', hint: '还没称过', view: 'weight', add: 'weight',
        pick: true, pickLabel: '称一次', unit: unit, pickRange: weightRangeFor(sp), pickValue: _weightPickValue(0, unit, sp) };
    }
    const latest = arr[arr.length - 1];
    const prev = arr.length > 1 ? arr[arr.length - 2] : null;
    let label = '体重';
    // 比差值前先把两条都换算成克：同一只宠物可能有"改物种之前存的公斤"和"之后存的克"两种记录，
    //   直接相减会得出荒谬的数字（0.045 - 45）。
    if (prev && typeof prev.value === 'number' && typeof latest.value === 'number') {
      const dg = fieldChips.weightGrams(latest) - fieldChips.weightGrams(prev);
      const diff = unit === 'g' ? Math.round(dg) : Math.round(dg / 1000 * 100) / 100;
      // ⚠️ 类目名「体重」必须留着：每张卡的底行都是「类目名 · 补充」，扫一眼就知道这格是什么，
      //   不用靠图标猜（参考图每张卡也都有大标题）。只陈述跟自己比的差值，
      //   绝不加「偏轻/正常/该减肥」这类评价（医疗红线）。
      if (diff !== 0) label = '体重 · 较上次 ' + (diff > 0 ? '+' : '') + diff;
    }
    // 大数字按这条记录**自己**的单位显示（老记录没 unit 就是 kg），不要按当前物种硬换算——
    //   那会把一条真实记录显示成另一个数。
    const lastUnit = fieldChips.weightUnitOf(latest);
    return { type: 'weight', size: 's11', big: String(latest.value), unit: lastUnit, label: label, view: 'weight', add: 'weight',
      pick: true, pickLabel: '更新', pickRange: weightRangeFor(sp),
      pickValue: _weightPickValue(fieldChips.weightUnitOf(latest) === unit ? latest.value : 0, unit, sp) };
  };
}

// ⏪ 「遛宠 · 本周」格同批撤出首页（2026-08-14）：跟食/水同一个毛病——记完零下游，
//   而且手动记遛狗在真实世界几乎没人坚持（海外这类数据全靠项圈硬件自动采集，
//   连自动采集的都因为误报挨骂）。**记录本身没删**：养宠数据页「遛宠」那一行和它的
//   完整记录页原样保留，已经记过的一条不少，只是不再占首页那格位置。

// 「养宠开销」：本月累计（元，四舍五入到整数——首页小卡不需要分）。
function _expenseBlock() {
  return function (petId) {
    const d = store.getPetData(petId);
    const mp = monthPrefix();
    const fen = (Array.isArray(d.expenses) ? d.expenses : [])
      .filter((r) => r && r.date && r.date.slice(0, 7) === mp)
      .reduce((s, r) => s + (Number(r.amountFen) || 0), 0);
    return { type: 'expense', size: 's11', big: String(Math.round(fen / 100)), unit: '元', label: '养宠开销 · 本月', view: 'expense', add: 'expense' };
  };
}

// 「在吃的药」：有记录就说有几种，没有就邀请态；不做"今天喂了没"的每日打勾——那需要按天记状态，
//   本刀数据模型没有，硬做会变成没人维护的假开关，不如老实指去档案。
function _medicationBlock() {
  return function (petId, serverProfile) {
    const d = store.getPetData(petId);
    const local = (d.health && d.health.medications) || [];
    const sh = (serverProfile && serverProfile.health && serverProfile.health.medications) || [];
    const n = local.length || sh.length;
    if (!n) return { type: 'medication', size: 's11', title: '在吃的药', hint: '还没记录 · 去添加', view: 'hcond', add: 'medication' };
    // 有记录＝点开是「看这几种药」，不是「再加一种」，所以只给 view
    return { type: 'medication', size: 's11', title: '在吃的药', hint: '正在吃 ' + n + ' 种 · 点开看看', view: 'hcond' };
  };
}

// 「不舒服」（2026-07-30 新增）：有记录就显最近那次是什么、多久前；一条都没有时说「最近都挺好」。
//   🔴 空态文案刻意是正向陈述，不是「快去记录」——没异常是好事，不该被做成催你打卡的待办。
//   🔴 医疗红线：只显示用户自己选的现象词和时间，绝不加任何推断/建议/严重度判断。
function _symptomBlock() {
  return function (petId, serverProfile) {
    const d = store.getPetData(petId);
    const local = (d.health && d.health.symptoms) || [];
    const sh = (serverProfile && serverProfile.health && serverProfile.health.symptoms) || [];
    const list = (local.length ? local : sh).filter(Boolean);
    if (!list.length) return { type: 'symptom', size: 's11', title: '不舒服', hint: '最近都挺好', view: 'hcond', add: 'symptom' };
    const latest = list.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
    const tags = (Array.isArray(latest.tags) ? latest.tags : []).filter(Boolean);
    return {
      type: 'symptom', size: 's11',
      title: tags.length ? tags[0] : '记过一次',
      hint: _agoText(latest.date) || '看看记录',
      view: 'hcond', add: 'symptom',
    };
  };
}

// ── 从健康档案里"拆"出来的三格（2026-07-31）─────────────────────────────
//   根因：健康档案那一页塞了 8 张卡，却只有 4 张在首页有格子（接下来/在吃的药/不舒服/
//   TA 的医院）——剩下 4 张（驱虫/洗澡护理/过敏忌口/病史）在首页压根没有入口，
//   🔴 补哪几张有讲究，不是把 8 张全搬上来：首页工作台的定位是「顺手记」＝会变、要常看的。
//     · 驱虫 / 洗澡护理 → ✅ 有周期、会反复发生，是"这个月该做了没"这类问题
//     · 过敏 / 忌口 → ✅ 虽是填一次的资料，但寄养前、换粮前会想扫一眼，且它是「别让 TA
//       吃错东西」这条线上最要紧的一格；空着时也是有效提醒（还没填过＝真的没人知道）
//     · 病史 → ❌ 不补。填完就再也不会看，放首页天天占一格却零信息增量
//   与「接下来」不冲突：那一格是"最近要到期的**那一件**"（跨类目聚合、只说一条），
//   这三格是"这个类目本身现在什么状况"，就像「接下来」和「体重」并存不冲突一样。

function _lastOf(list) {
  const arr = (Array.isArray(list) ? list : []).filter((r) => r && r.date);
  if (!arr.length) return null;
  return arr.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))[arr.length - 1];
}

// 🔁 排 bug 4-15 / 4-17（2026-10-13）：驱虫 / 洗澡格（和自己加的那几格）跟「接下来」、档案页同一个口径——
//   同名只认最新那条（fieldChips.latestByName：「不记得了」建的那条按下次日期排）；
//   还算数的里面有下次日期的，挑最近那件说还有几天；都没有下次日期（点过「不再提醒」）才说上次是多久以前。
//   以前只看「做的日子最新的那一条」：「不记得了」建的（没有做的日子）整条看不见，格子说「还没记过」；
//   体内驱虫刚点了「不再提醒」、体外驱虫下周到期，格子跟着最近做过的那条走，说「12 天前」，下周到期的那件看不到。
//   本机 / 服务器取哪份也跟「接下来」同一个口子（assistant-hook.dueLists）。
function _tileState(list) {
  const arr = (Array.isArray(list) ? list : []).filter(Boolean);
  if (!arr.length) return null;
  const cur = fieldChips.latestByName(arr);
  const live = arr.filter((r) => !r.id || cur[r.id]);
  let due = null;
  live.forEach((r) => {
    if (!r.next) return;
    const days = _daysUntil(r.next);
    if (days == null) return;
    if (!due || days < due.days) due = { rec: r, days: days };
  });
  if (due) return { rec: due.rec, hint: due.days < 0 ? '已过期' : (due.days === 0 ? '今天到期' : ('还有 ' + due.days + ' 天')) };
  const last = _lastOf(live);
  if (!last) return null;
  return { rec: last, hint: _agoText(last.date) || '点开看看' };
}

// 驱虫 / 洗澡护理共用一套：都是「上次什么时候做的 · 下次什么时候」。
function _cycleBlock(type, listKey, title, addKind, emptyHint) {
  return function (petId, serverProfile) {
    const st = _tileState(hookUtil.dueLists(petId, serverProfile)[listKey]);
    if (!st) return { type: type, size: 's11', title: title, hint: emptyHint, view: 'hdue', add: addKind };
    // 护理有多种（洗澡/剪指甲/体检…），标题带上具体是哪一样，不然一格只说「洗澡 · 护理」没信息
    const shown = (type === 'care' && st.rec.name) ? st.rec.name : title;
    return { type: type, size: 's11', title: shown, hint: st.hint, view: 'hdue' };
  };
}

// 「用户填的等于没填」的几种写法：这一格的全部价值是「一眼看到别喂什么」，
//   填了「无 / 没有 / 暂无 / 不知道」时它一条信息都没有，还占掉首页一格
//   🔴 判成"等于没填"只影响**首页要不要摆这一格**，绝不回头去改用户填的字：
//   档案页那一栏照样原样显示他写的「无」，那是他的记录，不是我们该替他清掉的东西。
const _BLANKISH = ['无', '没有', '暂无', '没', '不知道', '不清楚', '沒有', '無', '/', '-', '—', 'N/A', 'na', 'none'];
function _isBlankish(s) {
  const t = String(s || '').trim().toLowerCase().replace(/[。.,，、!！~～\s]/g, '');
  if (!t) return true;
  return _BLANKISH.some((b) => t === b.toLowerCase());
}

// 过敏 / 忌口：一段文字，填了就把它显出来（这一格的价值就是"一眼看到别喂什么"）。
function _allergyBlock() {
  return function (petId, serverProfile) {
    const d = store.getPetData(petId);
    const h = (d && d.health) || {};
    const sh = (serverProfile && serverProfile.health) || {};
    const raw = String(h.allergies || sh.allergies || '').trim();
    // 填过「无」等于告诉我们"没有忌口"——那就按没内容处理，但文案要认下他填过这件事，
    //   不能还说「还没填」（他明明填了，说他没填＝这产品没记住他做过的事）。
    if (raw && _isBlankish(raw)) {
      return { type: 'allergy', size: 's11', title: '过敏 / 忌口', hint: '没有忌口', view: 'habout' };
    }
    const txt = _isBlankish(raw) ? '' : raw;
    if (!txt) return { type: 'allergy', size: 's11', title: '过敏 / 忌口', hint: '还没填 · 去添加', view: 'habout', add: 'allergies' };
    // 只截首行/前 12 字当摘要——这一格是提醒不是全文，点开看全部
    const brief = txt.replace(/\s+/g, ' ').slice(0, 12) + (txt.length > 12 ? '…' : '');
    return { type: 'allergy', size: 's11', title: '别喂这些', hint: brief, view: 'habout' };
  };
}

// 「TA 的医院」：常驻的问兽医出口（T-HOME 刀4）——红线要求"问兽医"不做触发式提示，
//   只做一个恒在的一键拨号入口，这就是那个入口。填过电话就是拨号动作(dial 字段，
//   页面侧 onBenchTapBlock 认到就发起 wx.makePhoneCall，不当导航处理)；没填就邀请去填。
function _vetBlock() {
  return function (petId, serverProfile) {
    const d = store.getPetData(petId);
    const h = (d.health && (d.health.vetPhone || d.health.vetName)) ? d.health : ((serverProfile && serverProfile.health) || {});
    const phone = String(h.vetPhone || '').trim();
    const name = String(h.vetName || '').trim();
    if (!phone) return { type: 'vet', size: 's11', title: 'TA 的医院', hint: '还没填 · 去添加', view: 'habout', add: 'vet' };
    return { type: 'vet', size: 's11', title: name || 'TA 的医院', hint: '点一下拨号', dial: phone, view: 'habout' };
  };
}

// ⚠️ food / water / walk 已从这份表里摘掉（2026-08-14，理由见上方两处 ⏪ 注释）。
//   摘掉登记表这一步是**给老用户兜底的关键**：已经把这三格拖进过自己布局的用户，
//   存的还是 ['due','food',…]，_resolveType 认不出类型会返回 null，resolveBench 的
//   .filter(Boolean) 直接把它滤掉——不用迁移存量布局、也不会渲染出半个空格子。
const RESOLVERS = {
  due: _dueBlock(), weight: _weightBlock(), poop: _poopBlock(),
  expense: _expenseBlock(), medication: _medicationBlock(),
  symptom: _symptomBlock(), vet: _vetBlock(),
  // 2026-07-31 从健康档案拆出来的三格（见上方 _cycleBlock/_allergyBlock 抬头）
  deworming: _cycleBlock('deworming', 'deworming', '驱虫', 'deworming', '还没记过 · 记一笔'),
  care: _cycleBlock('care', 'cares', '洗澡 · 护理', 'care', '还没记过 · 记一笔'),
  allergy: _allergyBlock(),
};
// 顺序＝加块候选的排列顺序（2026-08-14 重排）。新的排序依据只有一条：**这一格记完，谁会看**。
//   有明确接收方的排前面 —— due(提醒引擎会主动回来找你) / weight(会长成趋势，掉得快是最早的疾病信号)
//   / symptom(医生第一句就问的东西) / poop(诊室里最值钱的那份记录) / medication(慢病、术后的治疗工具)
//   / deworming / care / allergy(寄养卡和 AI 都会读) → vet 最后(急起来没人翻小程序找电话，
//   它的真实价值在寄养卡里) → expense 台账型垫底(只有自己看)。
//   食/水/遛宠三格已整批下架，不在此列（见上方 ⏪ 注释）。
const ALL_TYPES = ['due', 'weight', 'symptom', 'poop', 'medication', 'deworming', 'care', 'allergy', 'vet', 'expense'];
// 恒显示的两块（新用户零记录时的默认摆法，见 _defaultTypes）。
//   2026-08-14 由 due+food 改成 due+weight：砍掉喂食计数后，第二格必须换成同样"一步能记、
//   但记完真有人看"的东西。体重满足全部三条——全民都能用、点一下滚轮就存（不跳页）、
//   而且有真下游（AI 助手会读最近几次、寄养照护卡会带最新体重、能长成趋势）。
const ALWAYS_DEFAULT = ['due', 'weight'];

//   记下一件按时做的事（比如「刷牙 · 每 3 天」，走档案页现成的「记一次护理」表单，存进 health.cares），
//   首页就多一格 care:<名字>。这一格只看这个名字的记录：上次什么时候、下次还剩几天——
//   和「洗澡 · 护理」那一格同一套口径，只是不跟别的护理混在一格里。名字取前 12 个字当格子的身份。
const OWN_CARE_PREFIX = 'care:';
const ownCareKey = (name) => String(name || '').trim().slice(0, 12);
const isOwnCare = (type) => String(type || '').indexOf(OWN_CARE_PREFIX) === 0 && String(type).length > OWN_CARE_PREFIX.length;
function _ownCareBlock(type) {
  const name = type.slice(OWN_CARE_PREFIX.length);
  return function (petId, serverProfile) {
    const src = hookUtil.dueLists(petId, serverProfile).cares;
    const st = _tileState(src.filter((r) => r && ownCareKey(r.name) === name));
    if (!st) return { type: type, size: 's11', title: name, hint: '还没记过 · 记一笔', view: 'hdue', add: 'care' };
    return { type: type, size: 's11', title: name, hint: st.hint, view: 'hdue' };
  };
}
// 把「自己加的这一件」摆上工作台（幂等：已经在就不重复摆）。用户亲手点的，所以删过同名那格也照样摆回来。
function addOwnCare(petId, name) {
  const key = ownCareKey(name);
  if (!petId || !key) return false;
  const type = OWN_CARE_PREFIX + key;
  const layout = store.getBenchLayout(petId) || _defaultTypes(petId);
  if (layout.indexOf(type) >= 0) return false;
  store.setBenchLayout(petId, layout.concat([type]));
  return true;
}

function _resolveType(type, petId, serverProfile, species) {
  const fn = RESOLVERS[type] || (isOwnCare(type) ? _ownCareBlock(type) : null);
  if (!fn) return null;
  const b = fn(petId, serverProfile, species);
  // id 恒等于 type；tool=true 喂给组件的工具内容分支；icon 统一在这里挂，各 resolver 不重复写
  //   自己加的那几格（care:<名字>）用护理那枚图标。
  if (b) { b.id = b.type; b.tool = true; b.icon = ICONS[b.type] || (isOwnCare(b.type) ? ICONS.care : ''); }
  return b;
}

// 新用户从没进过装修态时的默认摆法：接下来 + 体重（两格恒显示，见 ALWAYS_DEFAULT）。
//   ⚠️ 2026-08-14 起体重进了 ALWAYS_DEFAULT，**不再有"有数据才带上"这一步**——
//   体重的邀请态本身就是有效入口（点一下升起滚轮、选完即存、不离开首页），
//   而砍掉食/水之后如果体重还要等有数据才出现，新用户的顺手记会只剩孤零零一格。
//   便便/用药/开销这些仍然靠"记了第一条就自动上台"出现，那一支逻辑没动。
function _defaultTypes() {
  return ALWAYS_DEFAULT.slice();
}

// 主入口：按用户存过的布局渲染；从没存过布局 → 走默认摆法。
//   petRecords 写入(刀0/刀1 已接好)不影响这里——每次都从 store 现读现算，不存内容快照。
function resolveBench(petId, serverProfile, species) {
  const saved = store.getBenchLayout(petId);
  const types = saved || _defaultTypes(petId, serverProfile);
  return types.map((t) => _resolveType(t, petId, serverProfile, species)).filter(Boolean);
}

// 「加一个工具」候选：全部已知类型 − 已经摆在工作台上的（不看有没有数据——这正是工具块跟主页块
//   过滤逻辑相反的地方，见文件头。删过的类型(mm_bench_removed)也照常出现，用户随时能加回来，
//   只是不会再"自动"回来（自动上台是刀4的事，永久跳过删过的类型）。
function availableToAdd(petId) {
  const cur = {};
  (store.getBenchLayout(petId) || []).forEach((t) => { cur[t] = true; });
  return ALL_TYPES.filter((t) => !cur[t]).map((t) => ({ type: t, label: LABELS[t] || t }));
}

// 全空判定：跟养宠数据页概览卡同一套口径(体重/开销/遛宠/饮食饮水/疫苗驱虫一条都没有)——
//   那边没数据时换成起步邀请卡，这边全空时同理停止建议：这只宠物需要先决定"要不要用这功能"，
//   不该被一条具体建议分心。
function _isAllEmpty(petId) {
  const d = store.getPetData(petId);
  const h = d.health || {};
  const wLast = (h.weights || []).length > 0;
  const hasVaccineOrDeworm = (h.vaccines || []).length > 0 || (h.deworming || []).length > 0;
  const hasDailyEver = Object.keys((d.daily && d.daily.food) || {}).length > 0 || Object.keys((d.daily && d.daily.water) || {}).length > 0;
  return !wLast && !(d.expenses || []).length && !(d.walks || []).length && !hasVaccineOrDeworm && !hasDailyEver;
}

// ── 建议（T-HOME 刀4）：一次只推一条，命中即停 ──────────────────────────
//   🔴 医疗红线：宠物状态只能改变"先建议哪一格"，不能改变"那句话怎么说"——下面这份文案表
//   是固定字面量，绝不按体重/年龄/病史插值拼句；改这份表的人也不能破这条线（不许塞 {{}} 占位符）。
const SUGG_LABEL = {
  weight: '＋ 记一次体重', poop: '＋ 记一次便便',
  expense: '＋ 记一笔开销', medication: '＋ 记一种用药', vet: '＋ 填 TA 的医院',
  deworming: '＋ 记一次驱虫', care: '＋ 记一次洗澡', allergy: '＋ 填过敏 / 忌口',
};
const SUGG_COOLDOWN_MS = 72 * 3600 * 1000; // 72h 最多引入一条新的
const SUGG_MAX_SEEN = 3; // 曝光 3 次未点 → 永久撤下（不算「删过」，跟 mm_bench_removed 分开存）

// 候选池：全部类型 − 已摆上 − 删过的 − 曝光已满 3 次的。
//   不参与建议的三类：
//     · due/weight —— 恒摆的默认块，谈不上"建议加"
//     · 🔴 symptom —— 绝不主动建议。「要不要记一次不舒服？」这句话本身就在暗示"你的宠物
//       可能有问题"，是在制造焦虑；而且没病的时候推它毫无意义。这一格只能用户自己想起来加。
//     · 🔴 poop —— 同上，2026-08-14 一并加入禁推名单：主动问"要不要记一次便便"和主动问
//       "哪儿不舒服"是同一种冒犯。它在货架上随时能加，但我们不开口建议。
//       列出下次驱虫 / 洗澡，再推一格「驱虫 还有 28 天」「洗澡 · 护理」是同一件事说两遍（F 定稿截图 H2 里两行并排）。
//       默认不摆＝不再主动建议；编辑里「＋ 加个常用的」照样能加，已经摆着的（自己加的 / 以前被建议加上的）一概不动。
function _suggCandidates(petId) {
  const cur = {}; (store.getBenchLayout(petId) || []).forEach((t) => { cur[t] = true; });
  const removed = store.getBenchRemoved(petId);
  const state = store.getBenchSuggState(petId);
  return ALL_TYPES.filter((t) => t !== 'due' && t !== 'weight' && t !== 'symptom' && t !== 'poop' && t !== 'deworming' && t !== 'care')
    .filter((t) => !cur[t] && !removed[t])
    .filter((t) => (state.seen[t] || 0) < SUGG_MAX_SEEN);
}

// 选一条要建议的类型：优先接着推"已经在推荐中、还没到 3 次曝光"的那个(不来回跳)；
//   没有正在推荐的 → 只有距上次引入新建议 ≥72h 才引入下一个候选，否则这次先不建议。
function pickSuggestion(petId, pet) {
  const cands = _suggCandidates(petId, pet);
  if (!cands.length) return null;
  const state = store.getBenchSuggState(petId);
  const active = cands.find((t) => state.intro[t]);
  if (active) return active;
  const introTimes = Object.keys(state.intro).map((k) => state.intro[k]);
  const lastIntro = introTimes.length ? Math.max.apply(null, introTimes) : 0;
  if (lastIntro && Date.now() - lastIntro < SUGG_COOLDOWN_MS) return null;
  return cands[0];
}

// 建议要不要出现在这一屏：≥5 块 / 全空(isAllEmpty) 两条短路收在这里，调用方不用重复判断。
//   返回 null 时调用方回落成通用「＋ 加个常用的」（不是"没有建议就不出现这一格"——
//   全不命中就回到加个常用的，这一格本身的存在感是稳定的）。
function suggestionFor(petId, pet, currentCount) {
  if (currentCount >= 5) return null;
  if (_isAllEmpty(petId)) return null;
  return pickSuggestion(petId, pet);
}
function suggestionLabel(type) { return SUGG_LABEL[type] || ''; }
// 建议曝光计数：调用方(pet.js)只在真正的"这次打开页面看到了"时机调用一次，不要在每次
// setData/重渲染都调——那样几次心跳就把 3 次曝光额度用完了。
function noteSuggestionShown(petId, type) { store.bumpBenchSuggSeen(petId, type); }

// 「这一类真的记过东西吗」——自动上台的前置门。
//   🔴 少了这道门就出大问题（2026-07-30 真机自动化实测）：主页 onShow 的补算是**无条件**对
//   weight/walk/expense/medication/vet 五类各调一次 maybeAutoAdd 的，没有数据判断的话
//   任何用户（包括零记录新用户）一进首页就被塞满 7 个块，其中「在吃的药」「TA 的医院」等
//   四五块全是空的「还没记录 · 去添加」占位卡 —— 同时踩三条线：
//     · 执行计划边界表「新用户零记录 → 只有两块」
//     · 缺席即静默（首页只显示真有内容的；完整索引是档案页的职责）
//     · 同款「图标+标题+副标」重复 ≥3 次＝AI 味（UI_DESIGN_PLAYBOOK 铁律 4）
//   而且会让刀4「自动上台」这件事整个失去意义：全都恒摆，就没有什么在"自动出现"了。
//   门放在这个函数里而不是调用方：petdata 两个调用点都在写入**之后**才调（stepDaily 与
//   editor 保存都是先 mutate 再调），所以"记完就上台"的行为一字不变；只有主页那条无脑
//   补算被挡住 —— 它本来的职责就该是"补别处/别的设备记过的"，不是"把所有类目摆满"。
function _hasRecordFor(petId, type, serverProfile) {
  const d = store.getPetData(petId);
  const h = (d && d.health) || {};
  const sh = (serverProfile && serverProfile.health) || {};
  const any = (a, b) => ((Array.isArray(a) && a.length > 0) || (Array.isArray(b) && b.length > 0));
  switch (type) {
    // food / water / walk 三个 case 已随块一起删掉（2026-08-14）。不用担心漏判：
    //   maybeAutoAdd 第一行的 ALL_TYPES 白名单已经先把它们挡在外面了。
    case 'weight': return any(h.weights, sh.weights);
    case 'expense': return Array.isArray(d.expenses) && d.expenses.length > 0;
    case 'medication': return any(h.medications, sh.medications);
    case 'symptom': return any(h.symptoms, sh.symptoms);
    case 'vet': return !!String(h.vetPhone || h.vetName || sh.vetPhone || sh.vetName || '').trim();
    case 'poop': return any(h.poops, sh.poops);
    // 2026-07-31 拆出来的三格：漏在这张表外面 = 自动上台对它们永远返回 false（静默失效）
    case 'deworming': return any(h.deworming, sh.deworming);
    case 'care': return any(h.cares, sh.cares);
    // 填了「无/没有」＝没有忌口要提醒 → 不自动上台（同 _allergyBlock 的判断，见 _isBlankish）
    case 'allergy': return !_isBlankish(h.allergies || sh.allergies);
    // due=疫苗/驱虫/护理三个来源任一有记录。它本来就恒摆（ALWAYS_DEFAULT），
    //   走到这里几乎只有"用户删过又重新记"一种情况，按同一把尺子判。
    case 'due': return any(h.vaccines, sh.vaccines) || any(h.deworming, sh.deworming) || any(h.cares, sh.cares);
    default: return false;
  }
}

// 自动上台：档案页记下第一条 体重/遛宠/开销/用药/医院 → 对应块自动出现在工作台。
//   删过的类型永远跳过；已经在工作台上就什么都不做(幂等)——调用方不用自己判断"是不是第一条"，
//   每次保存都能放心调这个函数。收口在这一处，petdata 保存后调 + 主页 onShow 补算都调它，
//   不用两边各写一套判断逻辑。
function maybeAutoAdd(petId, type, serverProfile) {
  if (!petId || !type || ALL_TYPES.indexOf(type) < 0) return false;
  const removed = store.getBenchRemoved(petId);
  if (removed[type]) return false;
  if (!_hasRecordFor(petId, type, serverProfile)) return false; // 见上：没记过就绝不自动摆
  let layout = store.getBenchLayout(petId);
  if (!layout) layout = _defaultTypes(petId, serverProfile);
  if (layout.indexOf(type) >= 0) return false;
  store.setBenchLayout(petId, layout.concat([type]));
  return true;
}

// 首页「接下来」小列表（首页 F2 · 2026-10-12）：从一件变成最多 N 件，都带日期，不是今年的写年份。
//   取数口径和 soonestDue / 档案页一模一样：疫苗 / 驱虫 / 护理三个来源，同名只认最新那条（fieldChips.currentDueRecords），
//   看它的 next；过期的也算（60 天下界同 soonestDue）。按日子从近到远排。
//   skipId：7 天内那件已经单独一条紫色摆在上面了，列表里不再重复。
function _dateText(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  if (!m) return '';
  const y = Number(m[1]);
  return (y !== new Date().getFullYear() ? y + ' 年 ' : '') + Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日';
}
function _cycleText(days) {
  const d = Number(days) || 0;
  if (!d) return '';
  if (d % 365 === 0) return d === 365 ? '每年' : ('每 ' + d / 365 + ' 年');
  if (d === 30 || d === 31) return '每个月';
  // 排 bug 低（2026-10-13）：半屏里点的是「3 个月」，首页这里写「每 90 天」——同一件事两种说法。整月的按月说（和 field-chips CYCLE_CHIPS 一致）
  if (d === 180) return '每半年';
  if (d % 30 === 0) return '每 ' + d / 30 + ' 个月';
  if (d % 7 === 0 && d <= 28) return d === 7 ? '每周' : ('每 ' + d / 7 + ' 周');
  return '每 ' + d + ' 天';
}
function upcomingDue(petId, serverProfile, opts) {
  const o = opts || {};
  // 🔁 排 bug 4-3（2026-10-13）：本机 / 服务器取哪份，跟头顶那句同一个口子（assistant-hook.dueLists）
  const h = hookUtil.dueLists(petId, serverProfile);
  const out = [];
  [['vaccine', h.vaccines], ['deworming', h.deworming], ['care', h.cares]].forEach(([kind, list]) => {
    fieldChips.currentDueRecords(list).forEach((r) => {
      if (!r || !r.next || (o.skipId && r.id === o.skipId)) return;
      const days = _daysUntil(r.next);
      if (days == null || days < -60) return;
      const cyc = Number(r.cycleDays) || fieldChips.cycleDaysFor(kind, r.name || '', o.ageMonths == null ? null : o.ageMonths, { species: o.species || '', cycle: 0 });
      const last = /^\d{4}-(\d{2})-(\d{2})/.exec(String(r.date || ''));
      const sub = [_cycleText(cyc), last ? ('上次 ' + last[1] + '-' + last[2]) : ''].filter(Boolean).join(' · ');
      out.push({
        id: r.id || '', kind, name: r.name || '', next: r.next, days,
        date: _dateText(r.next), sub,
        when: days < 0 ? ('过期 ' + (-days) + ' 天') : (days === 0 ? '今天' : ('还有 ' + days + ' 天')),
      });
    });
  });
  out.sort((a, b) => a.days - b.days);
  return out.slice(0, o.limit || 3);
}

module.exports = {
  resolveBench, availableToAdd, todayStr, LABELS, ALL_TYPES, upcomingDue, dateText: _dateText,
  suggestionFor, suggestionLabel, noteSuggestionShown, maybeAutoAdd, addOwnCare,
  WEIGHT_RANGE, WEIGHT_RANGE_G, weightRangeFor, weightFromPick,
};
