// 微信原生底部标签的样子（2026-10-19 · 1.4.1 · app.json tabBar.custom）。
//   直接套用 components/tabbar 那条浮着的底栏（左边白胶囊 首页 · 日常 · 商店 · 我的 + 右边紫钮「和 TA 说」），样子一点不变；
//   变的只是去法：点一格＝switchTab（见 utils/tab-nav.js），不再整个小程序关掉重开。
//   每个标签页各有一份这个组件（微信的规矩）：哪一格亮、紫钮去哪，由标签页 onShow 里 tabNav.syncTabBar 设。
Component({
  data: {
    selected: '', // home | daily | shop | me
    talkUrl: '',  // 紫钮落点（空＝主人自己的聊天页）
  },
  methods: {
    // 紫钮点了：首页要顺手记一笔（onTalkTap 打点），交给当前那一页
    onTalk(e) {
      try {
        const ps = getCurrentPages();
        const p = ps[ps.length - 1];
        if (p && typeof p.onTalkTap === 'function') p.onTalkTap(e);
      } catch (err) {}
    },
  },
});
