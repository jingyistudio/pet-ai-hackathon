// 「单独同意」半屏的共用流程（2026-10-20 从 utils/address-flow.js 拆出来）：
//   收货地址（结算页 / 订单详情，address-flow 包一层）和路人发位置（朋友主页 pages/visitor）两处共用。
//   这里只管弹 / 记 / 不同意怎么说。页面需要：data.consent（给 <consent-sheet> 用）、setData。
//   kind＝{ get(): Promise<{consent}>, accept(version): Promise, declineTitle, declineTip }——调用方传，方便测试。
//
//   正常流程里不再先弹半屏——改成付款 / 发送按钮上方一行勾，跟建档页那个勾一样（默认不勾；同意过当前这一版的直接显示已勾）。
//   点付款 / 发送时勾着、但服务端还没记过这一版 → 这时候调现有的同意接口记一笔（后台不改：照旧没记录不收地址 / 位置）。
//   半屏留着两种用处：① 点《隐私说明》《说明》时只读摆出服务端那几段完整文字（一个「知道了」）；② 订单详情改地址时后台回 428 的少见兜底。
//   一行勾的状态在页面 data[key]＝{ ready, checked, accepted, version, title, paras, link }。
//   kind 多一个 id（'address' / 'sighting'），本机记「这台手机同意过哪一版」用（remembered / remember）。

const EMPTY = { show: false, busy: false, viewOnly: false, version: '', title: '', paras: [], agree: '', decline: '', link: '', declineTip: '' };

function closeSheet(page) {
  page.setData({ consent: Object.assign({}, EMPTY, { paras: [] }) });
}

// 要不要弹同意：已经同意过当前这一版 → 直接 true；否则弹半屏，等用户点。resolve(true)=同意了，resolve(false)=不同意。
//   拉不到文案（网络）→ reject（页面提示稍后再试，不拿旧文案糊弄：同意记录里存的是服务端文案的哈希）。
function ask(page, kind) {
  return kind.get().then((r) => {
    const c = r && r.consent;
    if (!c || !c.text) return Promise.reject(new Error('no consent info'));
    if (c.accepted) return true;
    return new Promise((resolve) => {
      page._consentResolve = resolve;
      page.setData({ consent: {
        show: true, busy: false, version: c.version,
        title: c.text.title, paras: c.text.paras || [], agree: c.text.agree, decline: c.text.decline,
        link: c.text.link, declineTip: c.text.declineTip || kind.declineTip || '',
      } });
    });
  });
}

function settle(page, ok) {
  const resolve = page._consentResolve;
  page._consentResolve = null;
  closeSheet(page);
  if (resolve) resolve(ok);
}

// 点「同意」：记下来再放行。说明在这期间更新了（409）→ 关掉旧的、重新拉最新文案再弹一次，用户看到的永远是最新那版。
function agree(page, kind) {
  const c = page.data.consent || {};
  if (c.viewOnly) { closeSheet(page); return; } // 只读看说明：「知道了」就是关掉，不记任何东西
  if (c.busy || !c.version) return;
  page.setData({ 'consent.busy': true });
  kind.accept(c.version).then(() => settle(page, true)).catch((e) => {
    if (e && e.status === 409) {
      const resolve = page._consentResolve;
      page._consentResolve = null;
      closeSheet(page);
      ask(page, kind).then((v) => { if (resolve) resolve(v); }, () => { if (resolve) resolve(false); });
      return;
    }
    page.setData({ 'consent.busy': false });
    wx.showToast({ title: '没记上，再点一次', icon: 'none' });
  });
}

// 点「不同意」：关掉，说一句人话（不是报错）。
function decline(page, kind) {
  const tip = (page.data.consent && page.data.consent.declineTip) || kind.declineTip || '';
  settle(page, false);
  if (tip) wx.showModal({ title: kind.declineTitle || '先不了', content: tip, showCancel: false, confirmText: '知道了' });
}

// 后端回 428 consent_required（还没同意过当前这一版）。
function isRequired(e) {
  return !!(e && (e.status === 428 || e.code === 'consent_required'));
}

// ══ 一行勾（2026-10-20 晚起正常流程走这个）══════════════════════════════════════════
// 拉当前这一版的文案 + 这个人同意过没有，摆进 data[key]。同意过 → 直接显示已勾；用户已经自己勾上的不给取消掉。
function load(page, kind, key) {
  return kind.get().then((r) => {
    const c = r && r.consent;
    if (!c || !c.text) return Promise.reject(new Error('no consent info'));
    const cur = page.data[key] || {};
    const accepted = !!c.accepted;
    const next = { ready: true, checked: accepted || !!cur.checked, accepted, version: c.version || '',
      title: c.text.title || '', paras: c.text.paras || [], link: c.text.link || '' };
    page.setData({ [key]: next });
    return next;
  });
}

function setChecked(page, key, on) { page.setData({ [key + '.checked']: !!on }); }

// 这台手机上同意过哪一版（只是让这一行下次直接显示已勾；真正算数的是服务端的同意记录，点按钮时 ensure 会再核一遍）。
//   路人扫牌那一页靠它：那一页刻意不为一颗按钮去请求后台（不给每个只看一眼的路人建账号），进页面时只能看本机。
function storeKey(kind) { return 'mm_consent_' + (kind.id || 'x'); }
function remembered(kind) { try { return String(wx.getStorageSync(storeKey(kind)) || ''); } catch (e) { return ''; } }
function remember(kind, version) { try { wx.setStorageSync(storeKey(kind), version); } catch (e) {} }

// 点付款 / 发送时问一句「能放行吗」：没勾 → false（页面去提示）；勾着且服务端记过这一版 → true；
//   勾着没记过 → 先向服务端拉一次当前这一版：版本跟这一行摆着的不一样（说明更新了）→ 取消勾、请用户再看一眼；
//   一样 → 这时候记一笔（409＝刚好更新了，同样处理）。网络不通 → 提示再点一次。不放行的都 false——同意记录没落地就绝不往下走。
function ensure(page, kind, key) {
  const c = page.data[key] || {};
  if (!c.checked) return Promise.resolve(false);
  if (c.accepted && c.version) return Promise.resolve(true);
  const before = c.version || '';
  return load(page, kind, key).then((cc) => {
    if (before && cc.version !== before) return stale(page, key);
    if (cc.accepted) { remember(kind, cc.version); return true; }
    return kind.accept(cc.version).then(() => {
      page.setData({ [key + '.accepted']: true });
      remember(kind, cc.version);
      return true;
    });
  }).catch((e) => {
    if (e && e.status === 409) return load(page, kind, key).then(() => stale(page, key), () => stale(page, key));
    wx.showToast({ title: '网络不太顺，再点一次', icon: 'none' });
    return false;
  });
}

function stale(page, key) {
  page.setData({ [key + '.checked']: false, [key + '.accepted']: false });
  wx.showToast({ title: '说明刚更新了，再看一眼再勾', icon: 'none' });
  return false;
}

// 后台回 428（服务端没有这个人这一版的同意记录）：当作没记过，走一遍 ensure（重新拉、版本变了就请用户再看、没变就照勾着的记一笔）。
function recheck(page, kind, key) {
  page.setData({ [key + '.accepted']: false });
  return ensure(page, kind, key);
}

// 点《隐私说明》《说明》：同一个半屏只读摆出服务端那几段完整文字（一个「知道了」，没有同意 / 不同意，也不会替用户打勾）。
//   info＝{ title, paras, link }；也给《购买须知》这种本地文字用。
function view(page, info) {
  page._consentResolve = null;
  page.setData({ consent: Object.assign({}, EMPTY, { show: true, viewOnly: true, title: info.title || '', paras: info.paras || [],
    agree: '知道了', decline: '', link: info.link || '' }) });
}
function viewKind(page, kind, key) {
  const c = page.data[key] || {};
  if (c.ready && c.title) { view(page, c); return Promise.resolve(); }
  return load(page, kind, key).then((cc) => view(page, cc), () => wx.showToast({ title: '网络不太顺，稍后再试', icon: 'none' }));
}

// 没勾就点：这一行闪一下 + 按钮轻轻抖一下 + 一句话（跟建档页那个勾一样：闪 1.6 秒；抖只抖一次）。
function nudge(page, msg, flashKey, shakeKey) {
  wx.showToast({ title: msg, icon: 'none' });
  const on = { [flashKey]: true };
  if (shakeKey) on[shakeKey] = true;
  page.setData(on);
  if (shakeKey) setTimeout(() => { try { page.setData({ [shakeKey]: false }); } catch (e) {} }, 400);
  setTimeout(() => { try { page.setData({ [flashKey]: false }); } catch (e) {} }, 1600);
}

module.exports = { closeSheet, ask, agree, decline, isRequired, load, setChecked, ensure, recheck, view, viewKind, nudge, remembered, remember };
