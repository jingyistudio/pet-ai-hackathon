//   首页 / 日常 / 商店 / 我的 现在是微信原生标签页（app.json tabBar.custom + 根目录 custom-tab-bar）：
//   去这四页一律 wx.switchTab——去过的标签页一直活着，切回去是瞬间的；以前 reLaunch 是整个小程序关掉重开，每次白 1–1.6 秒。
//   ⚠️ 标签页不能 navigateTo / redirectTo（微信直接失败、点了没反应）；switchTab 又不能带参数——
//      要带的话（看哪只 / 打开「TA 的样子」/ 只看这一只的日常）先放进 globalData.tabIntent，目标页 onShow 里 takeIntent 取一次就清。
//   家人视角 / 官方示例房不是「我的首页」，走非标签页 pkg-social/pet-view（和首页同一份逻辑，见那个文件）。
const TABS = { home: '/pages/pet/pet', daily: '/pages/daily/daily', shop: '/pages/shop/shop', me: '/pages/profile/profile' };
const ROUTES = { 'pages/pet/pet': 'home', 'pages/daily/daily': 'daily', 'pages/shop/shop': 'shop', 'pages/profile/profile': 'me' };
const PET_VIEW = '/pkg-social/pet-view/pet-view';
const INTENT_TTL = 60 * 1000; // 放了超过 1 分钟还没被取走的不认（比如切过去失败了）

function gd() {
  try { const a = getApp(); if (!a) return null; a.globalData = a.globalData || {}; return a.globalData; } catch (e) { return null; }
}
function tabOfRoute(route) { return ROUTES[String(route || '').replace(/^\//, '')] || ''; }
function topPage() { try { const ps = getCurrentPages(); return ps[ps.length - 1] || null; } catch (e) { return null; } }

// 去一个标签页；intent（可选）＝到了那页要做的事。
//   petId：交给首页的「当前在玩的是哪只」（首页 onShow 本来就会比对、不同就重新加载）。
//   已经就在这一页（比如首页自己要求重载）：switchTab 不会再触发 onShow，直接让它取。
function goTab(name, intent) {
  const url = TABS[name];
  if (!url) return;
  const g = gd();
  if (g) g.tabIntent = intent ? Object.assign({}, intent, { tab: name, at: Date.now() }) : null;
  if (name === 'home' && intent && intent.petId) { try { require('./store').setActivePetId(String(intent.petId)); } catch (e) {} }
  const top = topPage();
  if (top && tabOfRoute(top.route) === name) {
    if (intent && typeof top._onTabIntent === 'function') top._onTabIntent();
    return;
  }
  wx.switchTab({ url, fail: () => wx.reLaunch({ url }) });
}

// 标签页 onShow 里取一次（取了就清；不是给这一页的、或放太久的不认）
function takeIntent(name) {
  const g = gd();
  const it = g && g.tabIntent;
  if (!it || it.tab !== name) return null;
  g.tabIntent = null;
  return Date.now() - (it.at || 0) > INTENT_TTL ? null : it;
}

// 标签页 onShow 里调：让底栏那一格亮起来（每个标签页各有一份底栏组件，微信的规矩；extra 比如首页的紫钮落点）
function syncTabBar(page, extra) {
  const name = tabOfRoute(page && page.route);
  if (!name || !page || typeof page.getTabBar !== 'function') return;
  const bar = page.getTabBar();
  if (bar) bar.setData(Object.assign({ selected: name }, extra || {}));
}

// 家人视角 / 官方示例房（非标签页）
function petViewUrl(query) { return PET_VIEW + (query ? '?' + query : ''); }

module.exports = { TABS, PET_VIEW, goTab, takeIntent, syncTabBar, tabOfRoute, petViewUrl };
