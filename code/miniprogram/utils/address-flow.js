// 收货地址 · 小程序内购物流程的共用逻辑（2026-10-18）——结算页 pages/order 和订单详情 pkg-shop/order-detail 共用。
//   ① 把微信地址簿（wx.chooseAddress）的结果整理成 { name, phone, detail }，调不起来（接口没开通 / 版本太低）就告诉页面回退手填页
//   ② 存地址前的「单独同意」：文案由服务端下发（lib/consent.js，按版本号固定、哈希留痕），这里只管弹 / 记 / 不同意怎么说
//      第一次读地址微信自己弹官方隐私提示）；付款按钮上方一行勾「我已阅读并同意《购买须知》和《隐私说明》」，点付款时才记同意（agreeLoad / agreeEnsure）。
//   ③ 把后端的地址错误翻成人话
// 页面需要：data.consent（给 <consent-sheet> 用）、setData；api 由调用方传入，方便测试。② 的弹 / 记 / 不同意 2026-10-20 起在 utils/consent-flow.js（和路人发位置共用）。
const DEFAULT_DECLINE = '没有收货地址就寄不出去，这一单先不下了。想好了随时回来，再选就行。';

// 直辖市地址簿里省和市同名（上海市 / 上海市 / 徐汇区）：相邻重复的只留一个。
function fromChooseResult(r) {
  r = r || {};
  const parts = [r.provinceName, r.cityName, r.countyName, r.detailInfo]
    .map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  const out = [];
  parts.forEach((x) => { if (out[out.length - 1] !== x) out.push(x); });
  return { name: String(r.userName || '').trim(), phone: String(r.telNumber || '').trim(), detail: out.join('') };
}

// 调起微信地址簿。resolve 的形状（永远 resolve，不 reject）：
//   { ok:true, addr } 选好了 · { cancel:true } 用户自己关了 · { denied:true } 用户拒绝了授权 · { unavailable:true } 接口调不起来（回退手填页）
function pick() {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || typeof wx.chooseAddress !== 'function') { resolve({ unavailable: true }); return; }
    wx.chooseAddress({
      success: (r) => {
        const addr = fromChooseResult(r);
        if (addr.name && addr.phone && addr.detail) resolve({ ok: true, addr });
        else resolve({ unavailable: true, why: 'incomplete' }); // 地址簿里那条不完整：当没调成，让用户手填补全
      },
      fail: (e) => {
        const m = String((e && e.errMsg) || '');
        if (/cancel/i.test(m)) resolve({ cancel: true });
        else if (/auth (deny|reject)|authorize no response|permission denied/i.test(m)) resolve({ denied: true });
        else resolve({ unavailable: true, why: m });
      },
    });
  });
}

// 「单独同意」的弹 / 记 / 不同意（2026-10-20 起放在 utils/consent-flow.js，和路人发位置共用一套；这里只把收货地址那一份接上去）。
const consentFlow = require('./consent-flow');
function addressKind(api) {
  return {
    id: 'address',
    get: () => api.getAddressConsent(),
    accept: (v) => api.acceptAddressConsent(v),
    declineTitle: '先不下单', declineTip: DEFAULT_DECLINE,
  };
}

function closeSheet(page) { consentFlow.closeSheet(page); }

// 要不要弹同意：已经同意过当前这一版 → 直接 true；否则弹半屏，等用户点。resolve(true)=同意了，resolve(false)=不同意。
//   拉不到文案（网络）→ reject（页面提示稍后再试，不拿旧文案糊弄：同意记录里存的是服务端文案的哈希）。
function askConsent(page, api) { return consentFlow.ask(page, addressKind(api)); }

// 点「同意」：记下来再放行。说明在这期间更新了（409）→ 关掉旧的、重新拉最新文案再弹一次。
function onAgree(page, api) { consentFlow.agree(page, addressKind(api)); }

// 点「不同意」：关掉，说一句人话（不是报错——没有地址确实寄不出去）。
function onDecline(page) { consentFlow.decline(page, { declineTitle: '先不下单', declineTip: DEFAULT_DECLINE }); }

// ── 一行勾（结算页）：key 是页面 data 里放这一行状态的名字 ──
function agreeLoad(page, api, key) { return consentFlow.load(page, addressKind(api), key); }
function agreeEnsure(page, api, key) { return consentFlow.ensure(page, addressKind(api), key); }
function agreeRecheck(page, api, key) { return consentFlow.recheck(page, addressKind(api), key); }
function agreeView(page, api, key) { return consentFlow.viewKind(page, addressKind(api), key); }

function onReadMore() {
  wx.navigateTo({ url: '/pages/policy/policy' });
}

// 后端回 428 consent_required（还没同意过当前这一版）。
function isConsentRequired(e) { return consentFlow.isRequired(e); }

module.exports = { fromChooseResult, pick, askConsent, onAgree, onDecline, onReadMore, isConsentRequired, closeSheet, DEFAULT_DECLINE,
  agreeLoad, agreeEnsure, agreeRecheck, agreeView, view: consentFlow.view, setChecked: consentFlow.setChecked, nudge: consentFlow.nudge };
