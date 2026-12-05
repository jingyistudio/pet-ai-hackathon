// pages/breed/breed — 「TA 的品种手册」。
//   数据全部来自后端 /api/pet/breed-care（36 品种 × 四阶段 + 权威出处，纯查表）。
//   🔴 内容边界：只讲这个品种普遍要注意的事，不对这一只做诊断；每条都能点开出处。
//      未经执业兽医审核 —— 页面上绝不写「兽医审核过」。
const api = require('../../utils/api.js');

Page({
  data: {
    cards: [],        // 日常照顾（每项自带 open，见 _shape/onCard）
    petId: '', petName: 'TA', loading: true, data: {},
    statusBarHeight: 20,
  },

  onLoad(options) {
    const petId = String((options && options.petId) || '');
    const petName = String((options && options.name) || 'TA');
    let sh = 20;
    try { sh = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).statusBarHeight || 20; } catch (e) {}
    this.setData({ petId, petName, statusBarHeight: sh });
    this.load();
  },

  load() {
    if (!this.data.petId) { this.setData({ loading: false, data: { known: false } }); return; }
    api.getBreedCare(this.data.petId)
      .then((r) => { this.setData({ loading: false, data: this._shape(r || { known: false }) }); })
      .catch(() => {
        // 拿不到就如实说，别显示一个像是「这只没有品种」的空页
        this.setData({ loading: false, data: { known: false, hint: '这会儿没读到，等下再看看' } });
      });
  },

  // 「常听人说：X → 其实：Y」拆成上下两行——一整段读完才知道结论，拆开一眼就看得出对比。
  //   ⚠️ 拆不出来（没有 →、或哪半边是空的）就原样放回整句，绝不能因为格式不合预期就吞掉一条内容。
  _shape(d) {
    if (!d || !d.known) return d;
    // 日常照顾折起来：open 挂在每个 item 上（不是存一个 openIdx 再去比），
    //   因为 wx:for 里的 class 依赖外部变量时 setData 后不重渲染——本仓踩过。
    this.setData({ cards: (d.cards || []).map((c) => ({ ...c, open: false })) });
    d.mythPairs = (d.myths || []).map((m) => {
      const i = String(m).indexOf('→');
      if (i < 0) return { say: '', fact: m };
      const say = m.slice(0, i).replace(/^常听人说：\s*/, '').trim();
      const fact = m.slice(i + 1).replace(/^\s*其实：\s*/, '').trim();
      return (say && fact) ? { say, fact } : { say: '', fact: m };
    });
    return d;
  },

  // 点一行展开/收起。每次重建整个数组（改一项的属性 WXML 不认），一次只开一条——
  //   全展开就退回成原来那面墙了。
  onCard(e) {
    const i = Number(e.currentTarget.dataset.i);
    this.setData({ cards: this.data.cards.map((c, k) => ({ ...c, open: k === i ? !c.open : false })) });
  },

  // 左上角 ‹（2026-09-19 · M-BACK / nav-14）：兜底原来是 switchTab——本项目没有原生底栏（app.json 没有 tabBar，
  //   底栏是自定义组件），switchTab 一定失败＝在最底层点 ‹ 没反应。改成回这只的养宠数据页（手册就是从那里进来的），
  //   不知道是哪只时按 utils/home-nav.js 回自己家。
  onBack() {
    const petId = this.data.petId;
    wx.navigateBack({
      delta: 1,
      fail: () => {
        if (petId) { wx.reLaunch({ url: '/pages/petdata/petdata?petId=' + encodeURIComponent(petId) }); return; }
        require('../../utils/home-nav').goMyHome();
      },
    });
  },

  // 去补品种/生日 —— 直接落到养宠数据的档案表单，别让用户自己找
  onGoFill() {
    wx.navigateTo({ url: '/pages/petdata/petdata?petId=' + encodeURIComponent(this.data.petId) + '&open=profile' });
  },

  // 出处：小程序里打不开外部网页，复制链接是唯一可靠的做法（用户可以自己去浏览器看）
  onSource(e) {
    const url = String(e.currentTarget.dataset.url || '');
    if (!url) return;
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '链接已复制，去浏览器打开', icon: 'none', duration: 2200 }),
    });
  },

  onShareAppMessage() {
    return { title: (this.data.petName || 'TA') + '的品种手册', path: '/pages/home/home' };
  },
});
