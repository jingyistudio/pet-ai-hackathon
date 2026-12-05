// 独立写字页 pages/post-text（通用）。
//   主链路任何页面要用户打一段字（名字 / 悄悄话 / 灵魂小传 / 招牌动作 / 自定义标签 / 外链标题网址 /
//   动态正文 / 一次说完…），一律跳这里写完带回去，本页不落任何存储。
//
// ⚠️ 为什么必须独立成页（真机踩过两次，模拟器永远正常）：
//   iOS 18.4+ 微信的 <textarea>/<input> 原生层在同一页里挂载/卸载后会留一层「幽灵命中层」，
//   把它【下方】的一切点击吞掉 → 整页点不动。所以本页守四条：
//   ① 本页是「专门用来打字」的那一页——主链路页面要打字就跳过来，自己别挂输入控件；
//   ② 本页所有可点元素（返回 / 完成）都排在输入控件【上方】；
//   ③ 输入控件全程只挂载一次——等 init 参数到齐再决定单行还是多行，绝不中途换控件；
//   ④ 返回 = 整页卸载，原生层随页销毁。
//   现状说明（别把计划当既成事实）：今天仓库里还有十几个页面带着原生 input/textarea，
//   它们按计划分批搬到这里来；「全 App 只剩这一页有输入控件」是目标，还不是现状。
//
// 调用（主链路页面照抄）：
//   wx.navigateTo({
//     url: '/pages/post-text/post-text',
//     events: { done(res) { /* res.text = 用户写完的文字 */ } },
//     success(r) { r.eventChannel.emit('init', { text, title, placeholder, max, multiline, hints }); },
//   });
//   · text 初始文字（可空）· title 顶栏标题 · placeholder · max 字数上限 · multiline 是否单行/多行（默认多行）
//   · hints 选填：输入区上方的不可输入示例行（字符串或数组，最多 3 条）
//   点「完成」和系统返回/左滑返回都会把当前内容原样带回去（写了一半的字绝不凭空消失）。
//   🔒 契约（init / done 的事件名与字段）已经被调用方按这份写死了，不要改。
//
// 🔮 以后要加的扩展点（还没做，别在别处另起炉灶）：
//   「帮我写一句」这类顶部动作按钮 → 走 init 的可选参数（如 action:{ label, key }），
//   按钮渲染在顶栏下方、输入控件【上方】（铁律②），点击后通过 eventChannel 回抛给调用方去要文案，
//   调用方算完再 emit 一次回填。落点就在下面 _start 挂载那一批 data 里，别塞进输入控件下方。

const BAR_H = 44;      // 顶栏高（与 wxss .pt-bar 同步）
const META_H = 18;     // 字数行高（恒占位，免得字数出现时正文跳一下）
const PAD_B = 20;      // 输入区下方留白
const HINT_H = 20;     // 每条提示行高（与 wxss .pt-hint line-height 同步）
const HINT_PAD = 10;   // 提示行整块的上下 padding（与 wxss .pt-hints 同步）
const TA_MIN = 140;    // 输入区「写着舒服」的高度；低于它就先把示例行收起来让位
const TA_FLOOR = 72;   // 真挤到不行时的地板（约两行半）；比这更矮就没法写字了
const INIT_WAIT = 1200; // 等 init 的兜底时限，见 onLoad

Page({
  data: {
    safeTop: 20,
    capsuleReserve: 96, // 顶栏右侧给微信胶囊让出的横向空间（onLoad 按真实胶囊位置算）
    ready: false,      // init 到齐前不渲染输入控件（保证控件这辈子只挂载一次）
    focus: false,
    title: '写两句',
    ph: '写点什么',
    hints: [],
    foldHints: false,  // 小屏 + 键盘弹起时收起示例行，把高度让给正在写的那一行
    multiline: true,
    max: 1000,
    initText: '',      // 只在挂载那一刻给一次；之后不再回写 value，避免安卓光标跳到开头
    cursor: 0,
    count: 0,
    showCount: false,
    taH: 300,
  },

  onLoad() {
    this._sent = false;
    this._leaving = false;
    this._gotInit = false;   // 真的收到过调用方的参数（≠ 兜底跑过）
    this._touched = false;   // 用户真的动过笔
    this._text = '';
    this._initLen = 0;       // 调用方塞进来的原文有多长（老数据可能本来就超上限）
    this._maxOut = 0;        // 回传时认的上限
    this._kb = 0;
    this._hintN = 0;

    let info = {};
    try { info = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; } catch (e) {}
    this._safeTop = info.statusBarHeight || 20;
    this._winH = info.windowHeight || 640;
    // 底部安全区（全面屏小黑条）：键盘弹起时被键盘盖住，不再重复扣。
    this._insetB = Math.max(0, (info.screenHeight || 0) - ((info.safeArea && info.safeArea.bottom) || info.screenHeight || 0));
    // 顶栏右侧给微信胶囊「···⊙」让位（2026-08-08 真机实锤）：.pt-bar 是 space-between，
    // 「完成」被顶到最右 = 正好压在胶囊底下，整页点不到完成、写完的字发不出去。
    // ⚠️ 这是通用写字页（名字/悄悄话/自我介绍/招牌动作/动态正文都跳这儿），一处坏＝全站文字都存不上。
    // 算法与 pet.js 同源：胶囊左边界到屏幕右边 + 4px 呼吸位，兜底 84。
    let capsuleReserve = 96;
    try {
      const w = info.windowWidth || 375;
      const r = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (r && r.left != null) capsuleReserve = Math.max(84, (w - r.left) + 4);
    } catch (e) {}
    this.setData({ safeTop: this._safeTop, capsuleReserve });

    // 这页是「上一页把人带进来写字」的中转站，不该被转发出去：
    // 分享出去的链接打开就是一张没有上家的空白写字页，写完谁也收不到，白写。
    try { if (wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] }); } catch (e) {}

    let ec = null;
    try { ec = (this.getOpenerEventChannel && this.getOpenerEventChannel()) || null; } catch (e) {}
    this._ec = ec && ec.on ? ec : null;
    if (this._ec) {
      this._ec.on('init', (d) => { this._gotInit = true; this._start(d); });
    }
    // 兜底：调用方没 emit init（或 emit 失败）时也得能写字，别白页卡死。
    // 时限不是随便定的：init 是在调用方 navigateTo 的 success 里发的，而 success 在本页 onLoad 之后才回调，
    // 所以正常情况下 init 几乎是「onLoad 完立刻到」，根本轮不到兜底。留 1200ms（原来 800ms）纯粹是
    // 把「兜底先跑、init 后到」这个会丢原文的窗口压到更接近零——跳页动画慢的真机上 300-400ms 是常态。
    this._t = setTimeout(() => this._start(null), INIT_WAIT);
  },

  // 参数到齐（或超时兜底）→ 这一刻才决定单行/多行并挂上控件，之后形态不再变。
  _start(d) {
    if (this.data.ready) { this._applyLate(d); return; }
    clearTimeout(this._t);
    d = d || {};
    const multiline = d.multiline === false ? false : true;
    const maxIn = Number(d.max);
    const max = maxIn > 0 ? Math.floor(maxIn) : (multiline ? 1000 : 60);
    const text = typeof d.text === 'string' ? d.text : '';
    const hints = (Array.isArray(d.hints) ? d.hints : (d.hints ? [d.hints] : []))
      .filter((s) => typeof s === 'string' && s.trim()).slice(0, 3);
    this._text = text;
    this._initLen = text.length;
    this._maxOut = max;
    this._hintN = hints.length;
    const L = this._layout(0);
    this.setData({
      ready: true,
      focus: true,
      multiline,
      max,
      hints,
      title: (typeof d.title === 'string' && d.title.trim()) ? d.title.trim() : '写两句',
      ph: (typeof d.placeholder === 'string' && d.placeholder.trim()) ? d.placeholder.trim() : '写点什么',
      initText: text,
      cursor: text.length,
      count: text.length,
      showCount: text.length * 2 > max,
      taH: L.taH,
      foldHints: L.foldHints,
    });
  },

  // 兜底已经把控件挂出来之后，init 才姗姗来迟时怎么办。
  //   选择：只认「不改变契约、不动用户正在写的字」的那部分 —— 标题 / 占位 / 示例行。
  //   · multiline 不改：换控件 = 卸载再挂载 = iOS 幽灵层（整页点不动），比什么都严重。
  //   · max 也不改：只改 maxlength 并不会截断已经躺在框里的字，会出现「框里 40 个字、上限写着 30」
  //     的自相矛盾，用户看着像坏了。既然 multiline 改不了，那就两个都不补，口径统一：
  //     这一趟的形态和上限，以挂载那一刻为准。
  //   · value 更不改：会把安卓光标弹回开头，还可能盖掉用户此刻正在写的字。
  //   ❓「那 init 里带的原文会不会丢？」——**不会**。分两种：
  //     ① 用户还没动过笔 → 把原文同步进内部 _text（**只同步内部值，绝不 setData 回写 value**：
  //        回写会把安卓光标弹回开头，那是另一个已修的坑）。于是他这时点「完成」或直接返回，
  //        回传的是原文，调用方一比对「和现在一样」就直接 return，一次库都不写。
  //        🔴 这一行不能删：删了就变成回传空串 → 调用页把用户的宣言/小传静默清空、还弹「改好啦」。
  //        （2026-07-26 复验实测过这条回归，改回来了。）
  //     ② 用户已经在空框里写了新的 → 按用户这一趟写的算，回传时按调用方真正的上限截断（_maxOut），
  //        不会把 200 个字塞进一个 30 字的名字字段。
  //   另外：完全没收到过 init 且用户也没动笔 → 一个字都不回传（见 _emitBack）。
  _applyLate(d) {
    if (!d || typeof d !== 'object') return;
    // 见上：迟到的原文只补进内部值，不碰 data.initText / value。
    if (!this._touched && typeof d.text === 'string') {
      this._text = d.text;
      this._initLen = d.text.length; // 让「没改过」的判定与 _maxOut 的老数据例外口径保持一致
    }
    const patch = {};
    if (typeof d.title === 'string' && d.title.trim()) patch.title = d.title.trim();
    if (typeof d.placeholder === 'string' && d.placeholder.trim()) patch.ph = d.placeholder.trim();
    if (Array.isArray(d.hints) || typeof d.hints === 'string') {
      patch.hints = (Array.isArray(d.hints) ? d.hints : [d.hints]).filter((s) => typeof s === 'string' && s.trim()).slice(0, 3);
      this._hintN = patch.hints.length;
      const L = this._layout(this._kb);
      patch.taH = L.taH;
      patch.foldHints = L.foldHints;
    }
    // 上限不进 data（不改 maxlength、不改字数行），只记下来在回传那一刻兜住。
    if (Number(d.max) > 0) this._maxOut = Math.min(this._maxOut || Infinity, Math.floor(Number(d.max)));
    if (Object.keys(patch).length) this.setData(patch);
  },

  // 输入区高度自己算：顶栏永远留在屏上（不靠 adjust-position 把整页顶走，否则「完成」会被顶出屏幕）。
  // 铁律：算出来多少就是多少，绝不硬夹一个比可用高度还大的数——夹了 = 输入区伸到键盘底下，
  //       而 adjust-position=false 又不会自动滚，用户看不见自己正在写的那一行。
  _layout(kb) {
    const base = this._winH - this._safeTop - BAR_H - META_H - PAD_B - (kb > 0 ? 0 : this._insetB) - kb;
    const hintH = this._hintN ? this._hintN * HINT_H + HINT_PAD : 0;
    let h = base - hintH;
    let fold = false;
    // 小屏 + 示例行 + 键盘弹起会挤爆（实测 iPhone SE 一档 553pt + 3 条示例 + 键盘 300 = 差 39pt）：
    // 先把示例行收起来。它们说的是「可以怎么写」，此刻人已经在写了，把高度让给正在写的那一行。
    if (kb > 0 && this._hintN && h < TA_MIN) { fold = true; h = base; }
    return { taH: Math.round(Math.max(TA_FLOOR, h)), foldHints: fold };
  },

  onKb(e) {
    const kb = (e && e.detail && e.detail.height) || 0;
    if (kb === this._kb) return;
    this._kb = kb;
    const L = this._layout(kb);
    if (L.taH !== this.data.taH || L.foldHints !== this.data.foldHints) this.setData(L);
  },

  // 正文不回写 value（value 只在挂载时给一次），这里只维护右上角那个安静的字数。
  onInput(e) {
    const v = (e && e.detail && e.detail.value) || '';
    this._text = v;
    this._touched = true;
    const n = v.length;
    const show = n * 2 > this.data.max;         // 过半才露面，平时不杵在那儿
    if (show !== this.data.showCount || (show && n !== this.data.count)) {
      this.setData({ count: n, showCount: show });
    }
  },

  onDone() {
    if (this._leaving) return;                   // 连点两下会退两页
    this._leaving = true;
    this._emitBack();
    // ⚠️ 顺序不能改：先回传 → 再收键盘 → 等一拍再返回。
    //   直接返回会在部分 iOS 真机上丢事件 / 键盘残留（社区实锤）。
    try { if (wx.hideKeyboard) wx.hideKeyboard(); } catch (e) {}
    // 最底层时（2026-09-19 · M-BACK）：原来一律回首页介绍页，有宝贝的人会先看 2.4 秒介绍页；
    //   现在按 utils/home-nav.js 回自己家（有宝贝 → 宠物房，没有 → 首页）。
    setTimeout(() => { require('../../utils/home-nav').backOrHome(); }, 150);
  },

  onBack() { this.onDone(); },                   // 返回也带字回去，不做「丢弃」

  // 系统返回 / 左滑返回也兜一次底（_sent 保证不会和「完成」重复回传）。
  onUnload() { clearTimeout(this._t); this._emitBack(); },

  _emitBack() {
    if (this._sent) return;
    this._sent = true;
    // 什么时候一个字都不回传：从头到尾没收到过调用方的参数（事件丢了 / 不是被 navigateTo 带 events 打开 /
    // 调用方跳完页自己崩了），而且用户也一个字没写过。这时候回传空串 = 把人家原来的悄悄话 / 名字 / 小传
    // 悄悄洗成空白，用户还完全不知道发生了什么。宁可这一趟白跑，也不能动调用页已有的内容。
    // ⚠️ 光看 ready 不够：兜底一跑 ready 就是 true 了，它证明不了参数真的到过。
    // 🔴 而且只要没收到过 init，就**一律**不回传——不管用户有没有动过笔。
    //    理由：没收到 init = 我们根本不知道调用方原来存的是什么。用户在一个空框里
    //    打了两个字又全删光，我们无从判断他是「想清空」还是「压根没看见原文」，
    //    这时回传空串就是拿一个猜测去覆盖真实数据。宁可这一趟白跑。
    if (!this._gotInit) return;
    let text = (this._text || '').trim();
    // 上限兜底：只砍「比调用方允许的还长、而且不是人家自己传进来的」那一截。
    //   正常路径这里是空转（挂载时的上限就是调用方给的上限，maxlength 早就拦住了）；
    //   只有「兜底先挂、init 后到」才可能真砍到，那种情况下不砍就会把一大段塞进 30 字的名字字段。
    //   老数据本身就超长（调用方自己传进来的原文）不动它，免得用户没改动却被悄悄削掉几个字。
    const limit = Math.max(this._maxOut || 0, this._initLen || 0);
    if (limit > 0 && text.length > limit) text = text.slice(0, limit);
    // 接收方（调用页 events.done）是同步执行的：万一它抛错，别连累本页的返回动作。
    try { if (this._ec && this._ec.emit) this._ec.emit('done', { text }); } catch (e) {}
  },
});
