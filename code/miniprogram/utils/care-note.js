//   主人在做卡页（pkg-shop/boarding）看全部、隐藏某一条；「我的」页那一行显示今天记了几笔。
//   ⚠️ 下面 7 个常量跟后端 lib/care-notes.js 逐字相同（scripts/test-care-note.mjs ⑪ 会对一遍，只改一边当场红）。
//   ⚠️ 这个文件顶层不能碰 wx（测试用 vm 直接跑它），用到 wx 的只放在函数里。
const ITEM_CHOICES = {
  ate: ['all', 'some', 'none'],
  poop: ['normal', 'soft', 'none'],
  mood: ['good', 'meh', 'low'],
};
const ITEM_FLAGS = ['walked', 'med'];
const ITEM_ORDER = ['ate', 'poop', 'walked', 'med', 'mood'];
const ITEM_LABELS = {
  ate: { all: '吃完了', some: '吃了一些', none: '没怎么吃' },
  poop: { normal: '便便正常', soft: '便便偏软', none: '还没便便' },
  walked: '遛过了',
  med: '喂过药了',
  mood: { good: '精神很好', meh: '精神一般', low: '没什么精神' },
};
const LABEL_PRESETS = ['朋友', '家人', '邻居', '寄养店'];
const MAX_TEXT = 60;
const MAX_LABEL = 6;

function itemsText(items) {
  const it = (items && typeof items === 'object') ? items : {};
  return ITEM_ORDER.map((k) => {
    const lab = ITEM_LABELS[k];
    if (typeof lab === 'string') return it[k] === true ? lab : '';
    return lab[it[k]] || '';
  }).filter(Boolean).join(' · ');
}

//   · 遛了只给狗：猫、兔、鱼没有「遛」这件事（同 pages/care 按物种换「厕所 / 遛弯」的说法）；
//   · 喂药只在 TA 有在吃的药时出现：没在吃药的，这一格只会让人以为漏了什么。
//   每个选项自带 on（wx:for 项的样式只看自己的属性——外部数组变了不会重渲染，见 memory wechat-wxfor…）。
function sheetGroups(opts) {
  const o = opts || {};
  const p = o.picked || {};
  const dog = /dog|狗|犬/i.test(String(o.species || ''));
  const pick = (key, title) => ({
    key, title, flag: false,
    opts: ITEM_CHOICES[key].map((v) => ({ v, t: ITEM_LABELS[key][v], on: p[key] === v })),
  });
  const flag = (key, title) => ({ key, title, flag: true, opts: [{ v: 'yes', t: ITEM_LABELS[key], on: p[key] === true }] });
  const out = [pick('ate', '吃饭'), pick('poop', '便便')];
  if (dog) out.push(flag('walked', '遛弯'));
  if (o.hasMeds) out.push(flag('med', '喂药'));
  out.push(pick('mood', '精神'));
  return out;
}

// 点了某个选项 → 新的 picked（单选再点取消；开关点一下亮、再点一下灭）。
function togglePick(picked, key, v) {
  const p = Object.assign({}, picked || {});
  if (ITEM_FLAGS.indexOf(key) >= 0) {
    if (p[key] === true) delete p[key]; else p[key] = true;
  } else if (ITEM_CHOICES[key]) {
    if (p[key] === v) delete p[key]; else p[key] = v;
  }
  return p;
}

// 记录的时间：按手机本地时间说「今天 18:20 / 昨天 09:10 / 9月12日 08:00」。
function fmtNoteTime(at) {
  const t = new Date(at);
  if (isNaN(t.getTime())) return '';
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  const hm = pad(t.getHours()) + ':' + pad(t.getMinutes());
  const now = new Date();
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(t)) / 86400000);
  if (diff === 0) return '今天 ' + hm;
  if (diff === 1) return '昨天 ' + hm;
  return (t.getMonth() + 1) + '月' + t.getDate() + '日 ' + hm;
}

// 后端的一条 → 列表里的一行。
function noteView(n) {
  const x = n || {};
  const body = [x.itemsText || itemsText(x.items), x.text ? '「' + x.text + '」' : ''].filter(Boolean).join(' · ');
  return { id: x.id || '', when: fmtNoteTime(x.at), who: x.label || '朋友', body: body, hidden: !!x.hidden };
}

// 称呼记在这台手机上，下次打开不用再选（不上传，也不跟任何身份挂钩）。
const LABEL_KEY = 'mm_care_note_label';
function savedLabel() {
  try { const v = wx.getStorageSync(LABEL_KEY); return LABEL_PRESETS.indexOf(v) >= 0 ? v : ''; } catch (e) { return ''; }
}
function saveLabel(label) {
  try { wx.setStorageSync(LABEL_KEY, LABEL_PRESETS.indexOf(label) >= 0 ? label : ''); } catch (e) {}
}

module.exports = {
  ITEM_CHOICES, ITEM_FLAGS, ITEM_ORDER, ITEM_LABELS, LABEL_PRESETS, MAX_TEXT, MAX_LABEL,
  itemsText, sheetGroups, togglePick, fmtNoteTime, noteView, savedLabel, saveLabel,
};
