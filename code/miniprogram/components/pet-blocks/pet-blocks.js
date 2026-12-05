// 主页装修「积木块」通用组件 —— 纯展示 + 手势引擎，不掺任何宠物领域知识。
//   只认展示块 {id,type,size,icon,title,sub,img}；领域数据组装在页面侧(pet.js/visitor.js)，两页复用本组件。
//   手势：长按拖拽换位（落点提交，不实时重排，避免栅格 dense 回流导致坐标漂）+ 右下角拖拽改大小 + 左上减号删除 + 加块。
//   对父页 triggerEvent：blockschange({blocks:[{id,type,size}]}) / deleteblock({id}) / addblockrequest({}) / dragstate({dragging})。
const { lightTap } = require('../../utils/haptics');

// 栅格度量常量，必须与 pet-blocks.wxss 一致（px；与 boundingClientRect 同坐标系）
const GAP = 10;
const ROW_H = 96;

Component({
  options: { styleIsolation: 'apply-shared', multipleSlots: false },

  properties: {
    // 展示块数组（页面侧已解析好）。手势进行中不接受外部刷新，避免打断拖拽/改大小。
    blocks: {
      type: Array,
      value: [],
      observer(v) {
        if (this._gesturing) return;
        // 按 id 对齐新旧两份：
        //   ① 正在放动画的块(grow/settle)要把标记带过来——否则页面一 _rebuildBlocks 就把动画掐断；
        //   ② 上一份里没见过的 id = 真·新加的块 → 打 grow 标记，走「柔光生长」入场。
        //   ③ 第一次填充(_seen 还没建)整片都算"新"，但那是进房，全部一起长会很吵 → 只记不动画。
        const prev = {};
        (this.data.list || []).forEach((b) => { if (b && b.id) prev[b.id] = b; });
        const next = this._copy(v);
        const seen = {};
        next.forEach((b) => {
          if (!b || !b.id) return;
          seen[b.id] = 1;
          const p = prev[b.id];
          if (p) { if (p.grow) b.grow = true; if (p.settle) b.settle = true; }
          else if (this._seen) b.grow = true;
        });
        this._seen = seen;
        this.setData({ list: next });
        this._clearFlagLater('grow', 620);
      },
    },
    // 是否可编辑（仅主人宠物房「装修」态为 true；访客主页恒 false）
    editable: {
      type: Boolean,
      value: false,
      observer(v) { if (v) this._measure(); else this._resetGesture(); },
    },
    // 是否自带「添加一个块」按钮。默认 true（老用法不变）；
    //   主人宠物房传 false —— 那边有更好看的「还想让朋友认识 TA 的哪一面？」选择器，同一个页面别出现两个加块入口。
    showAdd: { type: Boolean, value: true },
    // 能不能拖右下角改大小。默认 true（主页块零变化）；工作台工具块传 false——
    //   尺寸按类型写死（T-HOME 刀3），不需要这个手柄。
    resizable: { type: Boolean, value: true },
    // 网格末尾的静态尾格（如「全部 ›」「＋加个常用的」）：不可拖、不可删、不吃长按，
    //   跟 list 分开传，组件不用猜"这一格是不是真数据"。{key,label,arrow?,wide?}
    tailTiles: { type: Array, value: [] },
    // 就地滚轮的列数据（如体重的 [整数列, 小数列]）。组件只负责把它渲染成 <picker>，
    //   "体重是 0–99.9kg"这种领域知识留在页面/解析器侧（见 utils/bench-blocks.js WEIGHT_RANGE）。
    pickRange: { type: Array, value: [] },
  },

  data: {
    list: [],
    // 拖拽换位：悬浮克隆 + 落点高亮
    dragging: false, dragId: '', dragType: '', dragIcon: '', dragTitle: '', dragImg: '',
    floatX: 0, floatY: 0, floatW: 0, floatH: 0, overIndex: -1,
    floatOut: false, // 悬浮克隆是否已经被拖出本网格（拖出去给它半透明+缩小，见 pet-blocks.wxss .pb-float-out）
  },

  lifetimes: {
    attached() {
      const list = this._copy(this.data.blocks);
      const seen = {};
      list.forEach((b) => { if (b && b.id) seen[b.id] = 1; });
      this._seen = seen; // 进房那一批不算"新加"，不放生长动画
      this.setData({ list });
    },
    detached() {
      this._resetGesture();
      clearTimeout(this._t_grow); clearTimeout(this._t_settle);
    },
  },

  methods: {
    noop() {}, // 吃掉减号/手柄/加块上的 longpress，别冒泡到格子触发拖拽

    _copy(v) { return (Array.isArray(v) ? v : []).map((b) => Object.assign({}, b)); },

    // 动画标记用完就抹掉（grow 生长 / settle 落位回弹）。只清标记，不碰内容。
    _clearFlagLater(flag, ms) {
      clearTimeout(this['_t_' + flag]);
      this['_t_' + flag] = setTimeout(() => {
        const patch = {};
        (this.data.list || []).forEach((b, i) => { if (b && b[flag]) patch['list[' + i + '].' + flag] = false; });
        if (Object.keys(patch).length) this.setData(patch);
      }, ms);
    },

    // 量一次栅格宽 + 每格位置（拖拽全程锁滚动、不重排 → 起手量的坐标整程有效）。
    //   顺带存整个网格的矩形(_gridRect)：判断悬浮克隆有没有被拖出网格外要用（见 onTouchMove）。
    //   selectAll('.pb-cell') 天然不会选中 .pb-tail（尾格另用一个类名），拖拽命中检测(_hit)
    //   因此永远不会把尾格当成可放置的格子——不需要额外过滤逻辑。
    _measure(cb) {
      const q = this.createSelectorQuery();
      q.select('.pb-grid').boundingClientRect();
      q.selectAll('.pb-cell').boundingClientRect();
      q.exec((res) => {
        if (res && res[0]) { this._gridW = res[0].width; this._gridRect = res[0]; }
        if (res && res[1]) this._cellRects = res[1];
        if (cb) cb();
      });
    },

    onTouchStart(e) {
      const t = e.touches && e.touches[0];
      if (t) this._startTouch = { x: t.clientX, y: t.clientY };
    },

    // 轻点某格，三种去处（2026-07-26 补第三种）：
    //   ① 编辑态(装修中) → 就地编辑该块内容(triggerEvent('editblock')，页面按 type 弹对应面板)。
    //   ② 「链接」块 → triggerEvent('taplink')，微信打不开外部链接，由页面复制账号/网址+提示。
    //   ③ 其余块的浏览态 → triggerEvent('tapblock')，**由页面自己决定去哪**（访客主页：性格块→性格报告、
    //      照片块→那条动态；主人页暂不监听＝行为不变）。以前这里什么都不做，朋友对这只宠物起兴趣的那一秒
    //      没有任何可深入的地方，只能返回或分享——主页成了断头路，这是访客侧最大的一处体验断点。
    //   ⚠️ 空块(ph)不发事件：那是「材质缺口」的邀请语，只对主人有意义，朋友那边压根不渲染。
    //   长按=拖拽、拖角=改大小、减号=删除；这三者是 longpress/touchmove/catch，不会误触发 tap（WeChat 有位移/长按时不发 tap）。
    onCellTap(e) {
      if (this._gesturing) return;
      const idx = +e.currentTarget.dataset.index;
      const item = this.data.list[idx];
      if (!item) return;
      if (this.data.editable) { this.triggerEvent('editblock', { id: item.id, type: item.type, index: idx }); return; }
      if (item.type === 'link') { this.triggerEvent('taplink', { id: item.id, type: item.type, index: idx }); return; }
      if (item.ph) return;
      this.triggerEvent('tapblock', { id: item.id, type: item.type, index: idx, postId: item.postId || '' });
    },

    // 长按某格：
    //   浏览态 → 掀开「装扮工作台」（照 iOS 桌面那套手感：长按就能开始摆，不用先去找一个按钮）。
    //     访客主页不监听 requestedit，所以朋友那边长按永远不会进编辑，只是没反应。
    //   工作台内 → 把这一格拿起来拖（不实时重排，只高亮落点；松手才提交）。
    onLongPress(e) {
      const item0 = this.data.list[+e.currentTarget.dataset.index];
      if (!this.data.editable) {
        // ⚠️ 震动放在页面侧(onBlocksRequestEdit)而不是这里：访客主页不监听这个事件，
        //    在这儿震会让朋友长按时"手机嗡一下、屏幕什么都没发生"。
        this.triggerEvent('requestedit', { id: item0 ? item0.id : '' });
        return;
      }
      const idx = +e.currentTarget.dataset.index;
      const item = this.data.list[idx];
      if (!item) return;
      // 同步先占坑：_measure 是异步的，万一回调前手指已松开(onTouchEnd 清 _dragArmed)，回调里要能中止，别latch成「无手指却在拖」
      this._dragArmed = true;
      this._gesturing = true;
      this._measure(() => {
        if (!this._dragArmed) return; // 回调返回前已松手 → 放弃这次拖
        const r = (this._cellRects || [])[idx];
        const st = this._startTouch || (r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 });
        this._gesturing = true;
        this._dragIndex = idx;
        this._floatW = r ? r.width : 120;
        this._floatH = r ? r.height : 96;
        lightTap();
        this.setData({
          dragging: true, dragId: item.id, dragType: item.type,
          dragIcon: item.icon || '', dragTitle: item.title || '', dragImg: item.img || '',
          floatW: this._floatW, floatH: this._floatH,
          floatX: st.x - this._floatW / 2, floatY: st.y - this._floatH / 2,
          overIndex: idx,
        });
        this.triggerEvent('dragstate', { dragging: true });
      });
    },

    onTouchMove(e) {
      if (!this.data.dragging) return;
      const t = e.touches && e.touches[0];
      if (!t) return;
      const over = this._hit(t.clientX, t.clientY);
      // 拖出网格外：给悬浮克隆一个"拿不过去"的视觉信号(半透明+缩小，见 .pb-float-out)。
      const g = this._gridRect;
      const out = !!(g && (t.clientX < g.left || t.clientX > g.right || t.clientY < g.top || t.clientY > g.bottom));
      this.setData({
        floatX: t.clientX - this._floatW / 2,
        floatY: t.clientY - this._floatH / 2,
        overIndex: over >= 0 ? over : this.data.overIndex,
        floatOut: out,
      });
    },

    onTouchEnd() {
      // 拖拽还没真正起手(_measure 回调未到) → 撤销待起手标记，别让回调 latch 成无手指拖拽
      if (!this.data.dragging) { this._dragArmed = false; this._resetGesture(); return; }
      this._dragArmed = false;
      const from = this._dragIndex;
      const to = this.data.overIndex;
      let list = this.data.list.slice();
      let landed = -1;
      if (to >= 0 && to < list.length && to !== from && from >= 0) {
        const moved = list.splice(from, 1)[0];
        list.splice(to, 0, moved);
        landed = to;
      } else if (from >= 0 && from < list.length) {
        landed = from; // 原地放下也给一下回弹，手感上"落到位了"，不是凭空消失
      }
      // 落位轻回弹：悬浮克隆消失的同一帧，真正那一格弹一下收住（见 .pb-settle）
      if (landed >= 0 && list[landed]) list[landed] = Object.assign({}, list[landed], { settle: true });
      this._resetGesture();
      this.setData({ list });
      this._clearFlagLater('settle', 520);
      this._emitChange(list);
      this.triggerEvent('dragstate', { dragging: false });
    },

    // 手指点落在哪一格（用起手量的坐标；拖拽期间锁滚不重排，坐标有效）
    _hit(x, y) {
      const rects = this._cellRects || [];
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return i;
      }
      return -1;
    },

    _resetGesture() {
      this._gesturing = false;
      this._dragArmed = false;
      this._dragIndex = -1;
      if (this.data.dragging || this.data.overIndex !== -1) {
        this.setData({ dragging: false, dragId: '', overIndex: -1, floatOut: false });
      }
    },

    // ── 右下角拖拽改大小 ──（catch 住手柄事件：不触发换位、原生挡滚动）
    onResizeStart(e) {
      if (!this.data.editable || !this.data.resizable) return;
      const idx = +e.currentTarget.dataset.index;
      const t = e.touches && e.touches[0];
      if (!t) return;
      this._gesturing = true;
      this._resizeIndex = idx;
      this._resizeStart = { x: t.clientX, y: t.clientY };
      this._resizeStartSize = (this.data.list[idx] || {}).size || 's11';
      this._measure();
      this.triggerEvent('dragstate', { dragging: true });
    },

    onResizeMove(e) {
      if (this._resizeIndex == null || this._resizeIndex < 0) return;
      const t = e.touches && e.touches[0];
      if (!t) return;
      const cellW = this._gridW ? (this._gridW - GAP) / 2 : 150;
      const ss = this._resizeStartSize || 's11';
      const startCols = (ss === 's21' || ss === 's22') ? 2 : 1;
      const startRows = (ss === 's12' || ss === 's22') ? 2 : 1;
      const startW = startCols * cellW + (startCols - 1) * GAP;
      const startH = startRows * ROW_H + (startRows - 1) * GAP;
      const w = startW + (t.clientX - this._resizeStart.x);
      const h = startH + (t.clientY - this._resizeStart.y);
      const cols = w > cellW * 1.45 ? 2 : 1;
      const rows = h > ROW_H * 1.55 ? 2 : 1;
      const size = cols === 2 ? (rows === 2 ? 's22' : 's21') : (rows === 2 ? 's12' : 's11');
      const idx = this._resizeIndex;
      if (this.data.list[idx] && this.data.list[idx].size !== size) {
        this.setData({ ['list[' + idx + '].size']: size });
      }
    },

    onResizeEnd() {
      if (this._resizeIndex == null || this._resizeIndex < 0) return;
      const list = this.data.list.slice();
      this._resizeIndex = -1;
      this._gesturing = false;
      this._emitChange(list);
      this.triggerEvent('dragstate', { dragging: false });
    },

    onDelete(e) {
      const id = e.currentTarget.dataset.id;
      if (!id) return;
      lightTap();
      this.triggerEvent('deleteblock', { id });
    },

    onAdd() { this.triggerEvent('addblockrequest', {}); },

    // 尾格点击（「全部 ›」「＋加个常用的」等）：不可拖不可删，直接告诉页面点了哪个 key，页面自己决定去哪。
    onTailTap(e) { this.triggerEvent('tailtap', { key: e.currentTarget.dataset.key }); },

    // 工具块的 ± 步进（item.step）：只回「哪一格、加几」，具体怎么落库是页面的事。
    //   catchtap 已经挡住冒泡，不会连带触发 onCellTap 那条导航。
    onToolStep(e) {
      const d = e.currentTarget.dataset || {};
      this.triggerEvent('toolstep', { type: d.type, delta: Number(d.delta) || 0 });
    },

    // 工具块的就地滚轮（item.pick）：回「哪一格、选中的各列索引」，怎么换算成真实值由页面决定
    //   （组件不知道那两列是体重还是别的什么）。
    onToolPick(e) {
      const d = e.currentTarget.dataset || {};
      this.triggerEvent('toolpick', { type: d.type, value: (e.detail && e.detail.value) || [] });
    },

    // 工具块的就地完成按钮（item.act）：只回「哪一格」，具体办什么事由页面决定——
    //   组件不知道「已经打了」意味着要新增一条疫苗记录并把下次日期往后排。
    //   ⚠️ 这里刻意**不做**二次确认弹窗：一来微信订阅框必须在点击的同步流程里弹，
    //   套一层 showModal 会把攒额度那条路堵死；二来这个动作本身可撤（记录在养宠数据里能改能删）。
    onToolAct(e) {
      const d = e.currentTarget.dataset || {};
      this.triggerEvent('toolact', { type: d.type });
    },

    // 只回布局三元组 {id,type,size}——内容/postId 由页面侧按 id 保留，组件不碰领域数据
    _emitChange(list) {
      this.triggerEvent('blockschange', {
        blocks: (list || []).map((b) => ({ id: b.id, type: b.type, size: b.size || 's11' })),
      });
    },
  },
});
