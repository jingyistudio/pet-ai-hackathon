//   要解决的真问题：用户脑子里是「提醒我下周给它洗澡」，而我们只有「先记一条记录、再顺带填下次时间」，
//   他根本找不到入口。这个半屏就是那个入口——**全程零打字，两下建好一条提醒**。
//
//     ① 常用 6 件（按物种挑，猫狗看到的不一样）→ 大部分人在这一屏就点完了
//     ② 看全部事项：按组的发丝线列表，一行一件，不再堆格子
//     ③ 确认：这次是哪天 / 下次提醒（已按常见周期算好）/ 给谁 —— 一屏一个主按钮
//
//   🔑 不新建数据结构：选中的事项落进**已有的** vaccine / deworming / care 三类记录，
//      所以这一刀纯前端、后端一行不用改、不用部署。词表在 utils/field-chips.REMINDER_ITEMS。
//   组件只负责「选 + 确认」，写库仍走页面那条唯一写入通道（petdata 的 mutateData），别在这儿自己存。
const fieldChips = require('../../utils/field-chips');

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function todayStr() { return ymd(new Date()); }
// 「下次到期日」怎么算，收口在 field-chips.nextDueFrom（月级周期落日历同一天，见那边注释）——
//   这里绝不自己再写一份日期算法，不然半屏算出来的日子会跟记录表单算的差几天。
const nextDueFrom = fieldChips.nextDueFrom;
// 「今天 · 8月9日」/「11月9日」/「2027年8月9日」：今天单独标出来，用户一眼确认默认值对不对。
//   ⚠️ 跨年必须带年份（2026-08-09 自测抓到）：疫苗是一年一次，算出来的「下次提醒」是明年的
//   同月同日——不写年份就渲染成「8月9日」，跟今天一模一样，用户会以为我们算错了、或者以为
//   今天就要打。**凡是可能跨年的日期，只显示月日就是在说假话。**
function dateLabel(ds) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds || '');
  if (!m) return '选个日子';
  const thisYear = new Date().getFullYear();
  const y = Number(m[1]);
  const s = (y !== thisYear ? (y + '年') : '') + Number(m[2]) + '月' + Number(m[3]) + '日';
  return ds === todayStr() ? ('今天 · ' + s) : s;
}
function decorate(it) { return Object.assign({}, it, { cycleText: fieldChips.cycleLabel(it.days) }); }
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function fullDate(ds) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds || '');
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number(m[1]) + ' 年 ' + Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日（' + WEEK[d.getDay()] + '）';
}
// 「多久一次」常用四档 + 这件事自己的周期（不在四档里就补一颗，比如幼宠联苗 3 周、换水 3 天）
const CYCLES = [[14, '2 周'], [30, '1 个月'], [90, '3 个月'], [365, '1 年']];
function cycleChips(own) {
  const list = CYCLES.map(([d, l]) => ({ days: d, label: l }));
  if (own && !list.some((c) => c.days === own)) list.unshift({ days: own, label: fieldChips.cycleLabel(own).replace(/^约 /, '') });
  return list.map((c) => Object.assign(c, { on: c.days === own }));
}

Component({
  properties: {
    show: { type: Boolean, value: false },
    species: { type: String, value: '' },   // 猫/狗看到的常用 6 件不一样；也用来藏掉换猫砂这类不相干的
    petName: { type: String, value: 'TA' },
    // 几个月大：幼宠（≤4 月龄）的联苗是 2-4 周一针，跟成年一年一次完全不同（见 field-chips.cycleDaysFor）
    petAgeMonths: { type: null, value: null },
  },
  data: {
    step: 1, commons: [], groups: [], sel: null,
    date: '', dateText: '', next: '', nextText: '', puppyNote: false,
    // 〔首页 F2〕上次是哪天：'' 还没选 / today / date（选了日期）/ unknown（不记得了）——不再默认今天做过
    lastMode: '', today: '', cycles: [], cycleDays: 0, canSave: false,
  },
  observers: {
    show(v) { if (v) this.reset(); },
    species() { if (this.data.show) this.reset(); },
  },
  methods: {
    reset() {
      const sp = this.data.species;
      this.setData({
        step: 1, sel: null, date: '', dateText: '', next: '', nextText: '', puppyNote: false,
        lastMode: '', today: todayStr(), cycles: [], cycleDays: 0, canSave: false,
        commons: fieldChips.commonRemindersFor(sp).map(decorate),
        groups: fieldChips.reminderGroupsFor(sp).map((g) => ({ group: g.group, items: g.items.map(decorate) })),
      });
      this._autoNext = '';
    },
    onMask() { this.triggerEvent('close'); },
    noop() {},
    onAll() { this.setData({ step: 2 }); },
    onBackStep() { this.setData({ step: this.data.step === 3 ? 1 : 1 }); },
    // 选中一件事 → 进确认：周期按常见的选好，「上次是哪天」等他自己点（首页 F2：不再默认今天刚做过、不多记一条没做过的）。
    onPick(e) {
      // ⚠️ 查表必须带物种：补异宠后名字会撞车（「换水」龟 3 天 / 鱼 7 天；「室温看一眼」
      //    龙猫怕热、仓鼠怕冷，两句「为什么」完全相反）。不带物种会取到别的物种那条。
      const sp = this.data.species;
      const item = fieldChips.reminderItem(e.currentTarget.dataset.name, sp);
      if (!item) return;
      const t = todayStr();
      // 幼宠联苗按 3 周估（不是一年）——最需要提醒的就是刚接回幼崽的新手，估错等于白提醒
      const days = fieldChips.cycleDaysFor(item.kind, item.name, this.data.petAgeMonths, { species: sp });
      const puppy = fieldChips.isPuppyVaccine(item.kind, item.name, this.data.petAgeMonths);
      this.setData({
        step: 3, sel: Object.assign(decorate(item), { days: days, cycleText: fieldChips.cycleLabel(days) }),
        puppyNote: puppy, today: t,
        lastMode: '', date: '', dateText: '', next: '', nextText: '', canSave: false, late: false,
        cycles: cycleChips(days), cycleDays: days,
      });
    },
    // 上次是哪天：今天 / 不记得了（「选日期」走 onLastDate）。不记得了＝从今天往后排一个周期，但不记一条「做过了」。
    onLast(e) {
      const m = e.currentTarget.dataset.m;
      if (m === 'today') this._recalc({ lastMode: 'today', date: this.data.today, dateText: dateLabel(this.data.today) });
      else if (m === 'unknown') this._recalc({ lastMode: 'unknown', date: '', dateText: '' });
    },
    onLastDate(e) { const v = e.detail.value; this._recalc({ lastMode: 'date', date: v, dateText: dateLabel(v) }); },
    onCycle(e) {
      const days = Number(e.currentTarget.dataset.days) || 0;
      this._recalc({ cycleDays: days, cycles: this.data.cycles.map((c) => Object.assign({}, c, { on: c.days === days })) });
    },
    _recalc(patch) {
      const p = Object.assign({}, this.data, patch);
      const from = p.lastMode === 'unknown' ? p.today : p.date;
      const raw = (p.lastMode && from && p.cycleDays) ? nextDueFrom(from, p.cycleDays) : '';
      // 🔁 排 bug 4-5：上次那天选得很早、按周期算出来的下次已经过了 → 就从今天提醒，并且说一句「已经到日子了」
      const next = raw ? fieldChips.nextDueOrToday(from, p.cycleDays) : '';
      this.setData(Object.assign(patch, { next, nextText: fullDate(next), canSave: !!next, late: !!raw && raw !== next }));
    },
    // 算出来的下次日子点一下还能自己改（按医生说的那天）
    onNext(e) { const v = e.detail.value; this.setData({ next: v, nextText: fullDate(v), canSave: !!v, late: false }); },
    onSave() {
      const sel = this.data.sel;
      if (!sel) return;
      if (!this.data.canSave) { wx.showToast({ title: '先选一下上次是哪天', icon: 'none' }); return; }
      // cycleDays 一起带出去：存进记录里，下次点「已经做了」才算得出再下一次的日子
      //   （否则又回到"办完一次就再也不来找他"，见 field-chips.cycleDaysFor 的注释）。
      // 「不记得了」：date 空着＝只排下次，不记一条做过（后台 cleanDated 收只有 next 的一条；同名比新旧见 field-chips.latestByName）。
      // 🔁 排 bug 4-4：ownCycle＝用户自己点的、跟这件事常见周期不一样的那档（没改过＝0）。疫苗 / 驱虫只存这个——
      //   写死常见周期会压过「幼宠联苗 3 周一针、长大后一年一针」那条按月龄的规则（field-chips.nextForDone 同一个顾虑）。
      const own = (this.data.cycleDays && this.data.cycleDays !== sel.days) ? this.data.cycleDays : 0;
      this.triggerEvent('save', { kind: sel.kind, name: sel.name, date: this.data.lastMode === 'unknown' ? '' : this.data.date, next: this.data.next, cycleDays: this.data.cycleDays || sel.days || 0, ownCycle: own, nextText: this.data.nextText });
    },
    // 词表里没有的事：交回页面走原来那张护理表单（能自己写名字），别在这儿再造一个输入框。
    onCustom() { this.triggerEvent('custom'); },
  },
});
