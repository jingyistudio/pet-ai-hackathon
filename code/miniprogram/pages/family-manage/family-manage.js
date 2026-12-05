// pages/family-manage — ⑥/⑦ 主人这边处理「一起照顾」申请（家人一起养 2d）。
//   谁、想照顾哪只、从哪来、什么时候，一眼看清；只「同意 / 不同意」。不同意＝只拒这次，对方 24h 后还能再申请；
//   真有人乱申请才「不再接收」(拉黑·再确认一次)，页面最下面随时能放开。邀请链接用微信分享发给家人，
//   对方点开进 pages/family-join 带 invite。全走 utils/api.family*（身份隐式）。规格 v3 mockup 屏⑥/⑦。
const api = require('../../utils/api');
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags');
const { backOrHome } = require('../../utils/home-nav');
const subscribeUtil = require('../../utils/subscribe'); // 共养推送：主人处理申请/发邀请时顺手攒「家人通知」的票（以后「有人申请」「家人记了一笔」才推得到主人）

function avChar(label) { return String(label || 'TA').trim().slice(0, 1) || 'TA'; }
// 🔁 排 bug 5-4（2026-10-13）：从邀请来的带上「哪张」——那张是哪天发的（后台多回 inviteAt）。称呼是对方自己写的，谁都能写「妈妈」，
//   对得上「我前天发在家人群里那张」才好点同意。老后台没这个字段就照旧「用邀请链接」。
function viaText(via, inviteAt) {
  if (via === 'tag') return '扫了身份牌';
  const w = inviteAt ? whenText(inviteAt) : '';
  // 数字两边留空格（全站「还有 3 天」的写法）：「用你今天 09:30 发的邀请」「用你 10月12日发的邀请」
  return w ? '用你' + (/^\d/.test(w) ? ' ' : '') + w + (/\d$/.test(w) ? ' ' : '') + '发的邀请' : '用邀请链接';
}

// 时间说法：今天 HH:mm / 昨天 / M月D日。
function whenText(iso) {
  if (!iso) return '';
  const t = new Date(iso); const ms = t.getTime();
  if (!Number.isFinite(ms)) return '';
  const cst = new Date(ms + 8 * 3600 * 1000);
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const d0 = cst.toISOString().slice(0, 10); const n0 = now.toISOString().slice(0, 10);
  const hh = String(cst.getUTCHours()).padStart(2, '0'); const mi = String(cst.getUTCMinutes()).padStart(2, '0');
  if (d0 === n0) return `今天 ${hh}:${mi}`;
  const y = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  if (d0 === y) return `昨天 ${hh}:${mi}`;
  return `${cst.getUTCMonth() + 1}月${cst.getUTCDate()}日`;
}
function daysLeft(iso) {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.ceil((ms - Date.now()) / 86400000));
}

Page({
  data: {
    safeTop: 20,
    capsuleReserve: 0,
    petId: '',
    petName: 'TA',
    loading: true,
    loadError: false,
    off: false,        // 功能暂时关着（503）
    notOwner: false,   // 不是主人（不该发生，兜底）
    // 名额都照后台给的（排 bug 5-7 · 2026-10-13）：max 这只现在能有几位、full 满了没、soon 满了是不是「即将开放」
    //   （FAMILY_FREE_LIMIT 开着＝2 位、第 3 位起即将开放；没开＝5 位、满了只能先移出一位）。以前写死 5。
    max: 0,
    full: false,
    soon: false,
    requests: [],
    rejected: [],      // 本次会话里刚点过「不同意」的，显示⑦那条「没有同意…」+ 可升级为拉黑
    members: [],
    invites: [],
    blocked: [],
    blockSheet: null,  // {requestId,label} 显示「不再接收」确认时
  },

  onLoad(options) {
    // 家人界面关着（utils/build-flags FAMILY_UI_ENABLED · 2026-10-07 提审闸）：从链接 / 推送直接点进来的也回首页。
    if (!FAMILY_UI_ENABLED) { wx.reLaunch({ url: '/pages/home/home' }); return; }
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const petId = String(options.petId || '').trim();
    let name = String(options.name || '');
    try { name = decodeURIComponent(name); } catch (e) {}
    this.setData({ safeTop: top, petId, petName: name.trim() || 'TA' });
    if (!petId) { this.setData({ loading: false, loadError: true }); return; }
    this.load();
  },

  load() {
    api.familyForPet(this.data.petId)
      .then((r) => {
        if (!r || r.role !== 'owner') { this.setData({ loading: false, notOwner: true }); return; }
        this.setData({
          loading: false, loadError: false, off: false,
          max: Number(r.max) || 0,
          full: r.left != null ? Number(r.left) <= 0 : (Number(r.max) > 0 && (r.members || []).length >= Number(r.max)),
          soon: !!r.soon,
          requests: (r.requests || []).map((q) => ({
            id: q.id, label: q.label || '家里人', avChar: avChar(q.label),
            viaText: viaText(q.via, q.inviteAt), timeText: whenText(q.createdAt),
          })),
          members: (r.members || []).map((m) => ({
            id: m.id, label: m.label || '家里人', avChar: avChar(m.label),
            viaText: m.via === 'tag' ? '扫身份牌加入' : '用你发的邀请加入', sinceText: whenText(m.since),
          })),
          invites: (r.invites || []).map((v) => ({ id: v.id, token: v.token, daysLeft: daysLeft(v.expiresAt), used: v.used || 0 })),
          blocked: (r.blocked || []).map((b) => ({ id: b.id, label: b.label || '对方', sinceText: whenText(b.since) })),
        });
      })
      .catch((e) => {
        if (e && e.status === 503) { this.setData({ loading: false, off: true }); return; }
        this.setData({ loading: false, loadError: true });
      });
  },

  onApprove(e) {
    const id = e.currentTarget.dataset.id;
    // 在这一下「同意」的手势里顺手攒一张票——以后「有人申请」「家人记了一笔」那两条才推得到主人。没弹/拒了都不挡同意。
    try { subscribeUtil.maybeAskFamilySub('family_approve'); } catch (e2) {} // 家人通知单独一个模板（排 bug 1-4）
    api.familyApprove(id, '')
      .then(() => { wx.showToast({ title: '同意啦', icon: 'success' }); this.load(); })
      .catch((err) => wx.showToast({ title: (err && err.data && err.data.error) || '没成功，再试一次', icon: 'none' }));
  },

  // 不同意：只拒这一次（对方 24h 后还能再申请）。拒完把它挪进⑦那条「没有同意…」，留一个升级拉黑的入口。
  onReject(e) {
    const id = e.currentTarget.dataset.id;
    const label = e.currentTarget.dataset.label || '对方';
    api.familyReject(id, false)
      .then(() => {
        const rejected = this.data.rejected.concat([{ id, label, avChar: avChar(label) }]);
        this.setData({ rejected });
        this.load();
      })
      .catch((err) => wx.showToast({ title: (err && err.data && err.data.error) || '没成功，再试一次', icon: 'none' }));
  },

  onAskBlock(e) {
    this.setData({ blockSheet: { requestId: e.currentTarget.dataset.id, label: e.currentTarget.dataset.label || '对方' } });
  },
  onCancelBlock() { this.setData({ blockSheet: null }); },
  onConfirmBlock() {
    const s = this.data.blockSheet; if (!s) return;
    api.familyReject(s.requestId, true)
      .then(() => {
        wx.showToast({ title: '已不再接收', icon: 'none' });
        this.setData({ blockSheet: null, rejected: this.data.rejected.filter((x) => x.id !== s.requestId) });
        this.load();
      })
      .catch((err) => { this.setData({ blockSheet: null }); wx.showToast({ title: (err && err.data && err.data.error) || '没成功', icon: 'none' }); });
  },

  onRemove(e) {
    const id = e.currentTarget.dataset.id;
    const label = e.currentTarget.dataset.label || '这位家里人';
    wx.showModal({
      title: '移出 ' + label + '？',
      content: '移出后 TA 就看不到、也记不了了。想重新一起照顾，让 TA 再申请一次就好。',
      confirmText: '移出', confirmColor: '#D9694F',
      success: (r) => {
        if (!r.confirm) return;
        api.familyRemoveMember(id, false)
          .then(() => { wx.showToast({ title: '已移出', icon: 'none' }); this.load(); })
          .catch((err) => wx.showToast({ title: (err && err.data && err.data.error) || '没成功', icon: 'none' }));
      },
    });
  },

  onNewInvite() {
    // 发邀请也是主人在管家人、顺手多攒一张票（同 onApprove）。
    try { subscribeUtil.maybeAskFamilySub('family_invite'); } catch (e2) {}
    api.familyInvite(this.data.petId)
      .then(() => { wx.showToast({ title: '邀请建好啦，点「发给家人」发出去', icon: 'none' }); this.load(); })
      .catch((err) => wx.showToast({ title: (err && err.data && err.data.error) || '没成功，再试一次', icon: 'none' }));
  },
  onRevokeInvite(e) {
    const id = e.currentTarget.dataset.id;
    api.familyRevokeInvite(this.data.petId, id)
      .then(() => { wx.showToast({ title: '已收回', icon: 'none' }); this.load(); })
      .catch((err) => wx.showToast({ title: (err && err.data && err.data.error) || '没成功', icon: 'none' }));
  },
  onUnblock(e) {
    const id = e.currentTarget.dataset.id;
    api.familyUnblock(id)
      .then(() => { wx.showToast({ title: '已放开', icon: 'none' }); this.load(); })
      .catch((err) => wx.showToast({ title: (err && err.data && err.data.error) || '没成功', icon: 'none' }));
  },

  // 「发给家人」走微信分享：对方点开进申请页、带上这张邀请的 token（open-type=share 的 button 触发）。
  onShareAppMessage(e) {
    const token = (e && e.target && e.target.dataset && e.target.dataset.token) || '';
    if (token) {
      return {
        title: '来和我一起照顾 ' + (this.data.petName || 'TA') + ' 吧',
        path: '/pages/family-join/family-join?invite=' + encodeURIComponent(token),
      };
    }
    return { title: '宠小传', path: '/pages/pet/pet' };
  },

  noop() {}, // 吃掉半屏内部点击，别冒泡到遮罩把它关掉

  onBack() { backOrHome(this); },
  onHome() { wx.reLaunch({ url: '/pages/pet/pet' }); },
});
