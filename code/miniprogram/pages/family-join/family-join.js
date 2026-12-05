// pages/family-join — ⑤ 家里人发「一起照顾」申请（家人一起养 2d · 屏⑤）。
//   从身份牌扫进来带 tagId，从邀请链接进来带 invite。主人同意前，这一页**不出现**宠物名字/照片
//   （规格 CARE_SHARING_PLAN + v3 mockup 屏⑤）。点一个称呼就发，不用打字；「自己写」才出输入框。
//   走 utils/api.familyRequest（身份隐式，不传 openid）。错误信封：own（你自己的宝贝）/full（满5人）/
//   held（被拉黑或冷却·故意不可区分，统一说「暂时没办法」）/503（功能暂时关着）。
const api = require('../../utils/api');
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags');
const { backOrHome } = require('../../utils/home-nav');
const subscribeUtil = require('../../utils/subscribe'); // 共养推送：发申请这一下顺手攒一张「家人通知」的票（主人同意后那条通知才推得到）

// 与后端 lib/pet-members.LABEL_PRESETS 逐字一致（预设称呼跳过内容安全；自己写的才过审）。
const LABELS = ['妈妈', '爸爸', '爷爷', '奶奶', '外公', '外婆', '老公', '老婆', '室友', '家里人'];

Page({
  data: {
    safeTop: 20,
    capsuleReserve: 0,
    labels: LABELS,
    picked: '妈妈',     // 当前选中的预设称呼
    custom: false,      // 是否「自己写」
    customText: '',
    sending: false,
    // form=填写 / sent=已发出等同意 / member=已经是家人 / own=你自己的宝贝 /
    //   full=家人满了 / held=暂时没办法 / off=功能暂时关着 / error=入口打不开
    phase: 'form',
    fullSoon: false,  // 满了是不是「即将开放」那种（排 bug 5-7）
    fullNext: 0,
  },

  onLoad(options) {
    // 家人界面关着（utils/build-flags FAMILY_UI_ENABLED · 2026-10-07 提审闸）：从链接 / 推送直接点进来的也回首页。
    if (!FAMILY_UI_ENABLED) { wx.reLaunch({ url: '/pages/home/home' }); return; }
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const tagId = String(options.tagId || options.tag || '').trim();
    const invite = String(options.invite || '').trim();
    this.setData({ safeTop: top, entryTag: tagId, entryInvite: invite });
    if (!tagId && !invite) this.setData({ phase: 'error' });
  },

  onPickLabel(e) {
    this.setData({ picked: e.currentTarget.dataset.v, custom: false });
  },
  onPickCustom() {
    this.setData({ custom: true, picked: '' });
  },
  onCustomInput(e) {
    this.setData({ customText: e.detail.value });
  },

  onSend() {
    if (this.data.sending) return;
    const label = this.data.custom ? String(this.data.customText || '').trim() : this.data.picked;
    if (this.data.custom && !label) {
      wx.showToast({ title: '写一下你是 TA 的谁', icon: 'none' });
      return;
    }
    this.setData({ sending: true });
    // 必须在用户这一下点击的手势里直接调（微信硬规定 requestSubscribeMessage 只能由点击触发）；没弹/拒了都不挡发送。
    try { subscribeUtil.maybeAskFamilySub('family_join'); } catch (e) {} // 家人通知单独一个模板（排 bug 1-4）：主人同意了那条推得到
    api.familyRequest({ tagId: this.data.entryTag, invite: this.data.entryInvite, label })
      .then((r) => {
        if (r && r.state === 'member') { this.setData({ phase: 'member', memberPetId: r.petId || '' }); return; }
        this.setData({ phase: 'sent' });
      })
      .catch((e) => {
        const d = (e && e.data) || {};
        if (d.own) { this.setData({ phase: 'own' }); return; }
        // 满了说哪种满（排 bug 5-7）：开关开着＝第 N 位起即将开放；没开＝请主人先腾个位。不再写死 5。
        if (d.full) { this.setData({ phase: 'full', fullSoon: !!d.soon, fullNext: (Number(d.max) || 0) + 1 }); return; }
        if (d.held) { this.setData({ phase: 'held' }); return; } // 被拉黑/冷却：对外统一「暂时没办法」，不点破
        if (e && e.status === 503) { this.setData({ phase: 'off' }); return; }
        this.setData({ sending: false });
        wx.showToast({ title: (e && e.data && e.data.error) || '没发出去，再试一次', icon: 'none' });
      });
  },

  onBack() { backOrHome(this); },
  onHome() { wx.reLaunch({ url: '/pages/pet/pet' }); },
  // 已经是家人 → 进 TA 的家人主页（pet 页的家人模式）。from=join 让「看不到什么」在第一次进来时说一次。
  onEnterHome() {
    const pid = this.data.memberPetId;
    if (!pid) { this.onHome(); return; }
    wx.reLaunch({ url: '/pkg-social/pet-view/pet-view?role=family&from=join&petId=' + encodeURIComponent(pid) }); // 家人版首页走非标签页（2026-10-19）
  },
});
