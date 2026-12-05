//   首页卡片（pages/pet）、明细半屏、最近 7 天页（pkg-social/checkin-week）共用；纯函数，scripts/test-checkin-front.mjs 吃真文件。
//   后台 lib/pet-checkins.js：每格 count / entries（最新在前）；老后台（v118 及以前）只有 done / who / at / mine，这里兜成一条。
// 🔴 只列事实：今天几次、谁、几点。不算连续天数、不打分、不排谁做得多（「别把产品做成打卡」）。

// kind 是后台存库的值（lib/pet-checkins.js CHECKIN_KINDS），别改。
const UI = {
  feed:   { label: '喂饭', icon: '/assets/icons/bowl.svg',   todo: '今天还没喂', none: '还没人喂', past: '没记', done: '喂了饭', ask: '喂过' },
  walk:   { label: '遛弯', icon: '/assets/icons/paw.svg',    todo: '今天还没去', none: '还没人去', past: '没记', done: '遛了弯' },
  litter: { label: '铲屎', icon: '/assets/icons/litter.svg', todo: '今天还没铲', none: '还没人铲', past: '没记', done: '铲了屎', note: '猫才默认有' },
  med:    { label: '喂药', icon: '/assets/icons/pill.svg',   todo: '今天还没喂', none: '还没人喂', past: '没记', done: '喂了药', ask: '喂过药', note: '有在吃的药才出现' },
};
const ASK_WINDOW_MIN = 60; // 喂饭、喂药：一小时内有人记过，再点先问一句（防两个人都以为对方没喂 / 都喂了）

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function hhmm(iso) { const d = new Date(iso); return isNaN(d.getTime()) ? '' : pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
function ui(kind) { return UI[kind] || { label: '', icon: '/assets/icons/check.svg', todo: '今天还没做', none: '还没人做', past: '没记', done: '做了' }; }

/** 一格的记录（最新在前）。老后台没有 entries：做过就兜成一条（没有 id，删的时候走老的 op:'undo'）。 */
function entriesOf(it) {
  if (it && Array.isArray(it.entries)) return it.entries;
  return it && it.done ? [{ id: '', who: it.who || '有人', at: it.at || '', mine: !!it.mine }] : [];
}

/** 后台一格 → 卡片要的样子。done / who / time / doneWord 留着给头顶气泡用（utils/pet-bubble.js）。 */
function card(it) {
  const k = ui(it.kind);
  const entries = entriesOf(it);
  const last = entries[0] || null;
  return {
    kind: it.kind, label: it.label || k.label, icon: k.icon, entries: entries, count: entries.length,
    done: !!last, mine: !!(last && last.mine), who: last ? last.who : '', time: last ? hhmm(last.at) : '', doneWord: k.done,
    sub: last ? entries.slice(0, 2).map((e) => e.who + ' ' + hhmm(e.at)).join(' · ') : k.todo + ' · 点一下',
  };
}

/** 喂饭、喂药再点之前：一小时内最新那条是谁、几分钟前。遛弯、铲屎不问 → null。 */
function recentAsk(c, now) {
  if (!ui(c.kind).ask) return null;
  const last = (c.entries || [])[0];
  if (!last) return null;
  const mins = Math.floor(((now || Date.now()) - new Date(last.at).getTime()) / 60000);
  return mins >= 0 && mins < ASK_WINDOW_MIN ? { who: last.who, mins: mins } : null;
}
/** 「妈妈 20 分钟前刚喂过豆豆」/「你刚刚给豆豆喂过药」 */
function askLine(kind, who, mins, petName) {
  const name = petName || 'TA';
  const when = mins < 1 ? '刚刚' : ' ' + mins + ' 分钟前刚';
  return kind === 'med' ? who + when + '给' + name + '喂过药' : who + when + ui(kind).ask + name;
}
/** 底部 5 秒那条：「记好了：你 18:30 喂了饭」 */
function doneLine(kind, iso) { return '记好了：你 ' + hhmm(iso) + ' ' + ui(kind).done; }

/** 明细半屏：这件今天每一条（自己的能删，别人的写「妈妈记的」）+ 其他几件今天的情况。 */
function detail(cards, kind) {
  const list = cards || [];
  const c = list.find((x) => x.kind === kind);
  if (!c) return null;
  return {
    kind: kind, title: '今天的' + c.label,
    rows: c.entries.map((e, i) => ({ key: e.id || 'r' + i, id: e.id || '', time: hhmm(e.at), who: e.who, mine: !!e.mine, note: e.mine ? '' : e.who + '记的' })),
    others: list.filter((x) => x.kind !== kind).map((x) => ({
      kind: x.kind, label: x.label,
      line: x.count ? x.entries.slice().reverse().map((e) => e.who + ' ' + hhmm(e.at)).join(' · ') : '今天' + ui(x.kind).none,
    })),
  };
}

/** 最近 7 天页：后台 weekBoard { today, days:[{ day, items:[{ kind, label, entries:[{who, at}] }] }] }（每天里按时间先后）。 */
function weekRows(r) {
  const today = (r && r.today) || '';
  const y = today ? new Date(new Date(today + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10) : '';
  return ((r && r.days) || []).map((d) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.day) || [];
    const md = Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日';
    const isToday = d.day === today;
    return {
      key: d.day, label: (isToday ? '今天 ' : d.day === y ? '昨天 ' : '') + md,
      items: (d.items || []).map((it) => {
        const n = (it.entries || []).length;
        return {
          kind: it.kind, has: n > 0, left: it.label + (n ? ' ' + n + ' 次' : ''),
          right: n ? it.entries.map((e) => e.who + ' ' + hhmm(e.at)).join(' · ') : (isToday ? ui(it.kind).todo.replace('今天', '') : ui(it.kind).past),
        };
      }),
    };
  });
}

module.exports = { UI, ASK_WINDOW_MIN, hhmm, entriesOf, card, recentAsk, askLine, doneLine, detail, weekRows };
