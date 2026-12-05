// 主人信息 sc-owner-info（owner 级，填一次到处带）：电话/微信/备用联系人/24h 急诊医院/可先送医。
//   本地 mm_owner 秒显 + 服务端 /api/owner 同步（2026-07-04 上云：换设备不丢；寄养交接卡后端
//   直接读服务端最新联系方式，主人改了号码旧交接卡也跟新）。改即存：本地立即 + 服务端防抖 800ms。
//   无登录态（开发预览）服务端 401 → 静默降级为仅本地，行为同旧版不打扰。
const store = require('../../utils/store');
const api = require('../../utils/api');

const FIELDS = ['phone', 'wechat', 'backup', 'emergencyVet'];
// 云端同步失败的补救标记：失败时记下（本地显示的本来就是新值，不打扰用户），下次进本页补推一次，
// 免得同步一直失败时寄养交接卡上给店家看的还是旧电话。成功即清。
const DIRTY_KEY = 'mm_owner_dirty';
const DIRTY_CLEARED = 'cleared';

Page({
  data: { safeTop: 20, owner: { phone: '', wechat: '', backup: '', emergencyVet: '', canTreat: false } },

  onLoad() {
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    this.setData({ safeTop: top, owner: store.getOwner() });
    // 上次同步失败留了标记 → 本地这份才是最新，先静默补推给云端（成功才清标记），跳过云端旧值回填。
    // 🔴 2026-09-19（petdata-11）：本地四个联系方式全空时不补推——云端是整份覆盖写，推一份空的＝
    //   把云端的电话、微信、备用联系人、急诊医院全清掉，身份牌扫码拨号、照护卡上的主人电话一起没了，还毫无提示。
    //   只有标记里写明「上次就是在这页亲手清空的」（DIRTY_CLEARED，见 _push）才照推。
    //   不推的时候把标记清掉，往下走从云端回填。
    let dirty = '';
    try { dirty = wx.getStorageSync(DIRTY_KEY) || ''; } catch (e) {}
    if (dirty) {
      const hasAny = FIELDS.some((k) => String((this.data.owner || {})[k] || '').trim());
      if (hasAny || dirty === DIRTY_CLEARED) { this._push(this.data.owner); return; }
      try { wx.removeStorageSync(DIRTY_KEY); } catch (e) {}
    }
    // 服务端补齐：本地空的字段用云端值填（换设备找回）；本地有值以本地为准（就是刚在这台填的）。
    api.getOwnerContact().then((r) => {
      const c = r && r.contact;
      if (!c) return;
      const cur = this.data.owner || {};
      const merged = Object.assign({}, cur);
      let changed = false;
      FIELDS.forEach((k) => { if (!merged[k] && c[k]) { merged[k] = c[k]; changed = true; } });
      if (!FIELDS.some((k) => cur[k]) && typeof c.canTreat === 'boolean' && c.canTreat !== !!cur.canTreat) { merged.canTreat = c.canTreat; changed = true; }
      if (changed) { this.setData({ owner: merged }); store.setOwner(merged); }
    }).catch(() => {});
  },

  _save(owner) {
    this.setData({ owner });
    store.setOwner(owner); // 本地立即（寄养/走失预填读这份）
    clearTimeout(this._syncT); // 服务端防抖整份 upsert（空串=显式清空，号码删得干净）
    this._syncT = setTimeout(() => { this._push(owner); }, 800);
  },
  // 推给云端：成功清失败标记；失败记标记（全程静默），下次进本页 onLoad 补推。
  _push(owner) {
    api.saveOwnerContact(owner).then(() => {
      try { wx.removeStorageSync(DIRTY_KEY); } catch (e) {}
    }).catch(() => {
      const cleared = !FIELDS.some((k) => String((owner || {})[k] || '').trim());
      try { wx.setStorageSync(DIRTY_KEY, cleared ? DIRTY_CLEARED : 1); } catch (e) {}
    });
  },
  onInput(e) {
    const k = e.currentTarget.dataset.k;
    this._save(Object.assign({}, this.data.owner, { [k]: e.detail.value }));
  },
  onToggle(e) {
    this._save(Object.assign({}, this.data.owner, { canTreat: !!e.detail.value }));
  },
  // 离开页面把防抖中的那次立即上传（800ms 内退出也不丢云端同步）
  onUnload() { if (this._syncT) { clearTimeout(this._syncT); this._push(this.data.owner); } },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }); },
});
