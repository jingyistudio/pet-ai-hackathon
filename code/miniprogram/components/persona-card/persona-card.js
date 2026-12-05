//   只吃一个性格类型（8 型代号 ENFP，或带代号的串「ENFP · 社交小太阳」），其余全在手机上按类型算：
//   名字 / 一句话 / 图标 / 默认标签（utils/personas.js）、四对倾向的数（按类型固定）、「怎么跟 TA 相处」。
//   「怎么跟 TA 相处」2026-09-23 起分三种（见下面 mode）：照护卡还是三段小作文；主人性格页和朋友那边是五行，
//   主人写过的用主人的字——朋友那边的字由公开接口按「朋友也能看到」开关给（lib/pet-along.js），组件不自己去拿。
//   不是 8 型之一 → 整块不渲染，绝不出半张卡。
const { getPersona, getAxes, getEssays } = require('../../utils/personas');
const alongUtil = require('../../utils/persona-along');

//   「这个感觉调得有点奇怪，是不是可以用那种五边形还是六边形的数据图的形式？」「MBTI 的那几个数字可能更明显一些呢。」
//   「可爱一点，不要那么尖锐和蜘蛛网一样，那个 enfp 的标签可以大一点明显一点，排版可以优化一下」
//   方向照旧是 8 个（4 对倾向＝真数；五 / 六边形得另编维度＝不是真数，不做），不画网和辐线。
//   纯 view + clip-path（首页主按钮的星星已在用 clip-path，真机稳）；不用 canvas。尺寸只改 BLOB 这一行。
//
//   原来的插值对图图（ENFP，4 个偏的方向挨在一起）是圆的，可对 INFJ / ESTP / ISFJ / ENTP 这四型会拉出三个尖角、中间凹进去，
//   对位的两个方向（外向 / 内向…）加起来恒等于常数，所以偶数次谐波本来就是 0，这两项已经是全部信息，只是把鼓包压柔。
//   这是画法上的柔化，不是改数。
//
//   大概有一个范围就好了，不用这么详细……这个有点太过于显眼了，没什么用。」→ 那排数整排拿掉（A2「图上写字」）：
//   图四周原来的 8 个字母（E / N / F / P + 另一侧 4 个浅字母）换成偏的那 4 个词「外向 / 直觉 / 情感 / 感知」，
//   摆在各自的方向上——一团往哪边鼓、鼓多少就是大概的程度，不认识字母的人也看得懂。另一侧不写。
//   WX / WY＝词块中心离圆心多远：横着摆得比竖着远（两个字宽 28、高 16），离外晕最鼓的地方都留出 4px 以上；8 型都截图核过。
const BLOB = { S: 200, R: 70, WX: 98, WY: 92, N: 96, GLOW: 7, FLOOR: 0.36, K3: 0.4 };
function buildPersonaChart(axes) {
  if (!Array.isArray(axes) || axes.length !== 4) return null;
  const { S, R, WX, WY, N, GLOW, FLOOR, K3 } = BLOB;
  const c = S / 2;
  // 顺时针：外向 直觉 情感 感知 ｜ 内向 实感 理性 判断——每一对在直径两头，所以每种性格鼓向不同方向
  const poles = [];
  axes.forEach((a, k) => {
    const v = Math.max(0, Math.min(100, Number(a.pctLeft) || 50));
    poles[k] = { name: a.left, v, on: !!a.fillLeft };
    poles[k + 4] = { name: a.right, v: 100 - v, on: !a.fillLeft };
  });
  // 每个方向先留 36% 的底再按数加：弱的一侧不会瘪成细脖子
  const rr = poles.map((p) => R * (FLOOR + (1 - FLOOR) * p.v / 100));
  const ang = (u) => (-90 + 45 * u) * Math.PI / 180; // u＝第几个方向（可带小数），0＝正上方
  const a0 = rr.reduce((sum, r) => sum + r, 0) / 8;
  const harm = (m) => {
    let A = 0, B = 0;
    rr.forEach((r, i) => { A += r * Math.cos(m * ang(i)); B += r * Math.sin(m * ang(i)); });
    return [A / 4, B / 4];
  };
  const [A1, B1] = harm(1);
  const [A3, B3] = harm(3);
  const radiusAt = (t) => Math.min(R + 2, Math.max(6, a0 + A1 * Math.cos(t) + B1 * Math.sin(t) + K3 * (A3 * Math.cos(3 * t) + B3 * Math.sin(3 * t))));
  const xy = (t, r) => [c + r * Math.cos(t), c + r * Math.sin(t)];
  const px = (n) => (Math.round(n * 10) / 10) + 'px';
  const blob = (grow) => {
    const pts = [];
    for (let j = 0; j < N; j++) {
      const t = ang(j * 8 / N); const q = xy(t, radiusAt(t) + grow);
      pts.push((q[0] / S * 100).toFixed(2) + '% ' + (q[1] / S * 100).toFixed(2) + '%');
    }
    const p = 'polygon(' + pts.join(',') + ')';
    return '-webkit-clip-path:' + p + ';clip-path:' + p + ';';
  };
  const circle = (r) => 'left:' + px(c - r) + ';top:' + px(c - r) + ';width:' + px(2 * r) + ';height:' + px(2 * r) + ';';
  const WW = 28, WH = 16; // 两个字的小词块
  // 偏的那 4 个方向，按四对倾向的顺序排（INFJ ＝ 内向 / 直觉 / 情感 / 判断，和字母对得上）；i＝它在图上是第几个方向
  const lean = [0, 1, 2, 3].map((k) => (poles[k].on ? { name: poles[k].name, i: k } : { name: poles[k + 4].name, i: k + 4 }));
  return {
    size: S,
    // 底下只垫一个浅紫圆（＝100% 那一圈）。试过再加一圈「50% 线」：和外晕叠在一起像洋葱一层层的，去掉了（高级＝减法）
    ring: circle(R),
    glow: blob(GLOW),
    area: blob(0),
    words: lean.map((p) => {
      const t = ang(p.i);
      return { key: 'w' + p.i, t: p.name, style: 'left:' + px(c + WX * Math.cos(t) - WW / 2) + ';top:' + px(c + WY * Math.sin(t) - WH / 2) + ';' };
    }),
    // 读屏念这一句（图上的词读屏跳过）：数不念，和眼睛看到的一样只给大概的方向
    label: 'TA 的性格图：' + lean.map((p) => '偏' + p.name).join('、'),
  };
}

// 「怎么跟 TA 相处」：从性格报告四段小作文里，挑寄养人最需要的三段（初次见面 / 在家 / 情绪）。
//   每条配一个线性图标当「一眼能扫到」的锚点（图标含义照 UI_ICON_PLAYBOOK：心情＝mood-happy，心形留给点赞）。
const ALONG_KEYS = [
  { key: 'meet', label: '初次见面', icon: '/assets/icons/paw.svg' },
  { key: 'home', label: '在家', icon: '/assets/icons/home.svg' },
  { key: 'emotion', label: '情绪', icon: '/assets/icons/mood-happy.svg' },
];
// 没给 mode 的（照护卡）：还是三段小作文，和以前一样。照护卡「照顾」那栏已经有主人点的小习惯 / 怕什么 / 怎么安抚，这里不重复。
function buildAlong(type) {
  const es = getEssays(type);
  if (!es.length) return [];
  const map = {};
  es.forEach((e) => { map[e.key] = e.text; });
  return ALONG_KEYS.map((a) => ({ key: a.key, label: a.label, icon: a.icon, text: map[a.key] || '' })).filter((x) => x.text);
}

// 从「ENFP · 社交小太阳」这类串里抠出 8 型代号；不是 8 型之一就返回空
function codeOf(s) {
  const m = String(s || '').match(/[A-Za-z]{4}/);
  const t = m ? m[0].toUpperCase() : '';
  return getPersona(t) ? t : '';
}

Component({
  properties: {
    type: { type: String, value: '' },     // 8 型代号或带代号的串
    tags: { type: Array, value: [] },      // 主人自己的小标签（有就用、最多 3 个）；没有就用这个性格默认的
    along: { type: Boolean, value: true }, // 要不要带「怎么跟 TA 相处」那一块
    // 「怎么跟 TA 相处」五行（2026-09-23 · utils/persona-along.js）：
    //   mode 'owner'＝主人自己的性格页（五行都摆，写过深色、没写浅色 +「改成 TA 自己的」、关掉的有小锁，点一行发 edit）；
    //   mode 'friend'＝朋友主页 / 分享出去的性格页（只摆没关的；关掉的行后台根本不给）；
    //   不给 mode＝照护卡，还是三段小作文。
    //   rows＝{ texts: {meet/habit/fears/love/signature: 主人写的字}, hidden: [关掉的行] }
    mode: { type: String, value: '' },
    rows: { type: Object, value: null },
  },
  data: { visible: false, card: null, chart: null, alongRows: [], owner: false },
  observers: {
    'type, tags, along, mode, rows': function (type, tags, along, mode, rows) {
      const code = codeOf(type);
      const p = code ? getPersona(code) : null;
      if (!p) { this.setData({ visible: false, card: null, chart: null, alongRows: [], owner: false }); return; }
      const ownTags = (Array.isArray(tags) ? tags : []).filter(Boolean).slice(0, 3);
      const five = mode === 'owner' || mode === 'friend';
      this.setData({
        visible: true,
        card: { type: code, name: p.name || '', tagline: p.tagline || '', icon: p.icon || '', tags: ownTags.length ? ownTags : (p.tags || []) },
        chart: buildPersonaChart(getAxes(code)),
        alongRows: !along ? [] : (five ? alongUtil.buildRows(code, rows, mode) : buildAlong(code)),
        owner: mode === 'owner',
      });
    },
  },
  methods: {
    // 主人点某一行 → 交给页面弹半屏去改（朋友那边这一行不可点）
    onRowTap(e) {
      if (!this.data.owner) return;
      const key = e.currentTarget.dataset.key;
      if (key) this.triggerEvent('edit', { key: key });
    },
  },
});
