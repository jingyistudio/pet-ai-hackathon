// utils/pet-check.js —— 「真的一只宝贝都没有吗」：把人带去建档之前先问一句服务器（2026-10-14）
//
// 同一类毛病：页面拿本机记号（mm_pet_id / mm_pet_created）或者还没回来的 /api/me 当「有没有宝贝」，
//   换了新手机、清过缓存、网慢的时候，记号是空的 → 有宝贝的人也被带去建档页。
// 规矩：只有服务器明确说「一只都没有」才去建档；没连上就说没连上，不猜。
//   check() → Promise<'has' | 'none' | 'offline'>，用首页 / 别的页刚拉过的 /api/me（60 秒内）就不再拉。
const api = require('./api');

function check() {
  const get = typeof api.getMeCached === 'function' ? api.getMeCached : api.getMe;
  return get().then((me) => {
    if (!me) return 'offline';
    const pets = (Array.isArray(me.pets) ? me.pets : (me.pet ? [me.pet] : [])).filter((p) => p && p.id);
    return pets.length ? 'has' : 'none';
  }).catch(() => 'offline');
}

// 想带人去建档的那一下：'none' 才去；'has' 交给调用方（通常是换成「有宝贝」那套）；'offline' 说一句
function goCreateIfNone(createUrl, onHas) {
  wx.showLoading({ title: '稍等', mask: true });
  return check().then((r) => {
    wx.hideLoading();
    if (r === 'none') { wx.navigateTo({ url: createUrl || '/pages/create/create', fail: () => wx.redirectTo({ url: createUrl || '/pages/create/create', fail() {} }) }); }
    else if (r === 'has') { if (typeof onHas === 'function') onHas(); }
    else wx.showToast({ title: '刚才没连上，再点一次试试', icon: 'none' });
    return r;
  });
}

module.exports = { check, goCreateIfNone };
