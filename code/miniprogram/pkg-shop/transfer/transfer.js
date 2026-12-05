// Permanent handoff UI. The server is the authority: this page is only an explicit
// confirmation surface and never assumes that a copied link changed ownership.
// 2026-07-28 改版：状态机 / api 调用 / token 逻辑一个字没动，只加了「让人看懂」的展示层
// （五步竖线时间轴 + 逐项授权勾选保留 + 最不可逆两步改页面内双击确认，确认次数只增不减）。
//
// 2026-07-28 回修（验收打回后）——仍然一行状态机/接口/token 逻辑没动，全在展示层：
//   ① 界面文案逐句对齐 lib/pet-transfer.js completeTransfer 的真实行为（原来那两句是做不到的承诺）；
//   ② 「收回」「发出邀请」也从 wx.showModal 挪到页面内半屏确认（部分 iOS 真机 showModal 不回调，
//      而「收回」是冷静期里唯一的退路，压在不可靠控件上等于没有退路）；
//   ③ 邀请发出后主按钮＝转发给新家人，破坏性的「重新发一张」降成文字链；
//   ④ 冷静期给「现在这一步」卡 + 次级「收回这次交接」，不再是一屏死界面；
//   ⑤ 已经建过邀请后，逐项授权变只读展示（scope 在服务端那一刻就冻结了，点了不算数）；
//   ⑥ 接收方各条失败路径分开说清楚；
//   ⑦ 时间轴第 0 步的「有效期/随时能收回」按阶段收；
//   ⑧ 冷静期/有效期一律不写死数字：能从接口算就用真数据，算不出就不带数字；
//   ⑨ loadOwner 回填 invitationToken → 退出重进后还能把原来那张邀请转发出去。
//
// 2026-07-28 二轮回修（复验又打回）——同样一行机制没动：
//   ⑩ 体重不是无条件清空：它存在 profile.health.weights，勾了「健康资料」就跟着走 →
//      「会清空」那句改成跟着 scope.health 走的两种说法（activeHealth/activeVoice 由接口真值推）；
//   ⑪ 「健康资料」补齐真实范围：还带驱虫、体重记录、常去兽医的姓名和电话（交出去的是个电话号，必须说）；
//   ⑫ 接收方「接受以后就归你照顾了 / 不能撤回」是空头承诺：acceptTransfer 只把 status 写成
//      cooling_off，归属一点没变、原来的家人随时能收回 → 全部改成准确说法；
//   ⑬ leftText 由 Math.floor 改 Math.ceil：少报最多 59 分钟会让人白等（+3h 显示「还要等 2 小时」）；
//   ⑭ 加载失败不再一律说成网络问题，按后端那句说明/HTTP 码分流（401/403/404/429 各说各的）。
//
//   acceptTransfer 现在对所有场景都是 cooling_until=now()，接受完立刻可以做最后确认。
//   「完成交接」「接下 TA」这两个不可逆动作，原来的半屏+勾选换成长按 700ms（onHoldStart/onHoldEnd）：
//   防误触不再靠等一天，靠「三次主动动作都要做到」本身（建邀请+转发 → 长按接下 → 长按最后确认）。
//
//   → 原主人：挑好带什么 → 长按「发出交接」→ 点一下发给对方（微信规定打开转发名单只能靠点，长按调不出来）；
//     对方：长按「接下 TA」→ 当场交完，直接看到「到你这里了」→ 进 TA 的主页。原主人不再做第三下。
//   新发的邀请都带 scope.instant=true（后端据此接下即交完）；在这之前发出的老邀请没有它，
//   照旧走「接下 → 原主人最后确认」，所以 final 那一档和老说法都还留着，别删。
//   原主人开着这一页等对方长按时，每几秒看一眼：交完了就原地弹「到新家了」回执（_watch）。
const api = require('../../utils/api');
const { track } = require('../../utils/track');

const ACTIVE = ['invited', 'accepted', 'cooling_off'];

// 进不来这一屏时，把「到底发生了什么、接下来能做什么」说清楚（不暴露内部机制）。
// 只有真认不出原因的那一种才配「再试一次」——把 403/401 也说成网络不稳，等于让人对着
// 一颗永远试不出结果的按钮反复点。
const EMPTY = {
  notOpen: { title: '这个入口还没为你打开', body: '' },
  noPet: { title: '还没有可以交接的 TA', body: '先建一张主页，再把 TA 交给新家人。' },
  gone: { title: '这张邀请不能用了', body: '它可能过了有效期、被原来的家人收回，也可能已经有人接下 TA 了。找 TA 的家人再发一张就好。' },
  mine: { title: '这是你自己发出的邀请', body: '把它转发给要接手的人，让 TA 用自己的微信打开。' },
  notYou: { title: '这张邀请是发给指定的人的', body: '用收到邀请的那个微信打开；不是的话，找 TA 的家人重新发一张。' },
  signIn: { title: '还没认出你', body: '回「我的」那一栏进一次，让微信重新认一下你，再回到这一页。' },
  notOwner: { title: 'TA 现在不在你名下', body: '只有 TA 现在的家人能发起交接。' },
  petGone: { title: '找不到这只 TA 了', body: 'TA 可能已经交接出去，或者这张主页被删掉了。' },
  tooFast: { title: '慢一点点就好', body: '刚才打开得有点急，歇一小会儿再试。', retry: true },
  retry: { title: '暂时打不开这一页', body: '网络好像不太稳，过一会儿再试试。', retry: true },
};
// 到底是哪一种失败：request.js 的 settle 把非 2xx 拒成 new Error(后端那句中文说明 || 'HTTP <码>')，
// 认不出来的才落到「网络好像不太稳」。forbidden＝这一屏对 403 更贴切的说法。
function failOf(e, forbidden) {
  const m = String((e && (e.message || e.errMsg)) || '');
  if (/Unauthorized|HTTP 401/i.test(m)) return EMPTY.signIn;
  if (/请求太频繁|HTTP 429/.test(m)) return EMPTY.tooFast;
  if (/找不到这只|HTTP 404/.test(m)) return EMPTY.petGone;
  if (/当前主人|HTTP 403/.test(m)) return forbidden || EMPTY.notOwner;
  return EMPTY.retry;
}

function statusText(status) {
  return ({ invited: '等着对方长按接下', accepted: '对方接下了，等最后确认', cooling_off: '对方接下了，等最后确认', completed: '已经交接完成', cancelled: '这次交接已取消', expired: '这张邀请过期了' })[status] || '处理中';
}
// 后端认出「这只刚被你交出去了」时回 403 + 这句（api/pet/transfer.js requireOwnedPet）。
function isHandedOff(e) { return String((e && (e.message || e.errMsg)) || '').indexOf('新家人手里') >= 0; }
const HANDED = { title: 'TA 已经到新家了', body: '对方已经长按接下，TA 现在在新家人那里。' };
// 一次交接到底带走什么：和 lib/pet-transfer.js buildTransferSnapshot 一一对应。
// 基础那一项＝主页字段（名字/形象/品种/性格/宣言）永远跟着宠物走 + 快照里的生日性别绝育芯片号。
function scopes(scope) {
  const s = scope || {};
  const out = ['主页 · 形象 · 性格'];
  if (s.health) out.push('健康资料');
  if (s.voiceProfile) out.push('声音与人设');
  if (s.memoryCount) out.push(s.memoryCount + ' 条记忆');
  return out.join(' · ');
}
// 冷静期还剩多久：只用接口给的 coolingUntil 真值算，界面上一个写死的小时数都不留
// （后端 PET_TRANSFER_COOLING_HOURS 可配 1-168，写死就等于对用户撒谎）。
function coolLeft(t) {
  const until = t && t.coolingUntil ? new Date(t.coolingUntil).getTime() : 0;
  return until > 0 ? Math.max(0, until - Date.now()) : null;
}
// 一律往上取整（和下面算天数的口径一致）：宁可多说一点，也不能少报——
// Math.floor 下「还有 3 小时 1 分」会写成「还要等 2 小时」，人两小时后回来发现按钮还没出现。
function leftText(ms) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  if (min >= 60) return Math.ceil(min / 60) + ' 小时';
  return min + ' 分钟';
}
function transferView(transfer) {
  const t = Object.assign({}, transfer || {});
  const until = t.coolingUntil ? new Date(t.coolingUntil).getTime() : 0;
  t.statusText = statusText(t.status);
  t.scopeText = scopes(t.scope);
  t.canComplete = t.status === 'cooling_off' && until > 0 && until <= Date.now();
  return t;
}
// 展示层：这一次交接走到哪一步了（只读推导，不参与任何判定）
function activeOf(list) {
  return (list || []).filter((t) => ACTIVE.indexOf(t.status) >= 0)[0] || null;
}
// 一屏一个主行动：主按钮永远＝时间轴上「当前这一步」该做的事
function ownerStage(list) {
  const t = activeOf(list);
  if (!t) return { stage: 'idle', finalId: '' };
  if (t.status === 'invited') return { stage: 'invited', finalId: '' };
  return t.canComplete ? { stage: 'final', finalId: t.id } : { stage: 'waiting', finalId: '' };
}
function markSteps(defs, idx) {
  return defs.map((d, i) => ({ k: i, t: d.t, s: d.s, on: i === idx, done: i < idx, last: i === defs.length - 1 }));
}
//   卖宠交接（一手交钱一手交狗）原本就没有这一步，现在两种场景统一，这一步整条去掉，
//   而不是把文案改成「等 0 小时」（那样更怪）。防误触/防被骗改成靠「三次主动点」本身
//   （建邀请+转发 → 长按接下 → 长按最后确认），不再靠等一天。
function dropCoolStep(steps) {
  return steps.filter((x) => x.t !== '两边都想一想');
}
function ownerSteps(petName, list, merchantSale) {
  const t = activeOf(list);
  // 2026-09-28 起新发的邀请：发出 → 对方长按接下 → 到新家，三步；原主人没有第三下。
  //   只有 09-28 之前发出、对方已经接下的老邀请（停在 cooling_off）才走下面那套带「你最后确认一次」的。
  if (!(t && t.status !== 'invited')) {
    let at = 0;
    let first = '对方接下之前，你随时能收回';
    if (t) {
      at = 1;
      if (t.expiresAt) {
        const left = Math.ceil((new Date(t.expiresAt).getTime() - Date.now()) / 86400000);
        first = left >= 1 ? ('这张邀请还有 ' + left + ' 天有效，对方接下之前随时能收回') : '这张邀请就快到期了，对方接下之前随时能收回';
      }
    }
    return markSteps([
      { t: '你长按发出交接', s: first },
      { t: merchantSale ? '新主人长按接下' : '对方长按接下', s: '一接下就交完了，这一下不能回头' },
      { t: (petName || 'TA') + (merchantSale ? ' 就到新主人那儿了' : ' 就有了新家人'), s: '' },
    ], at);
  }
  let idx = 0;
  if (t) {
    if (t.status === 'invited') idx = 1;
    else if (t.canComplete) idx = 3;
    else idx = 2;
  } else if ((list || []).some((x) => x.status === 'completed')) idx = 4;
  // 第 0 步副标只在「这张邀请还能被人打开」时说有效期和收回：对方一旦接下，
  // 这条链接谁都再打不开了（acceptTransfer 只认 status='invited'），再说「还有 N 天有效」就是骗人。
  let first = '有效期内随时能收回';
  if (idx >= 2) {
    first = '';
  } else if (t && t.expiresAt) {
    const left = Math.ceil((new Date(t.expiresAt).getTime() - Date.now()) / 86400000);
    first = left >= 1 ? ('这张邀请还有 ' + left + ' 天有效，随时能收回') : '这张邀请就快到期了，随时能收回';
  }
  const all = dropCoolStep([
    { t: '你发出邀请', s: first },
    { t: '对方打开、接受', s: idx <= 1 ? (merchantSale ? '新主人用微信打开，长按接下 TA' : '新家人用微信打开这张邀请，长按接下 TA') : '' },
    { t: '两边都想一想', s: '' },
    { t: merchantSale ? '你确认交出去' : '你最后确认一次', s: '这一下之后就不能回头了' },
    { t: (petName || 'TA') + (merchantSale ? ' 就到新主人那儿了' : ' 就有了新家人'), s: '' },
  ]);
  return markSteps(all, idx >= 2 ? idx - 1 : idx);
}
function recipientSteps(petName, invite, merchantSale) {
  const t = invite || {};
  let idx = 0;
  if (t.status === 'completed') idx = 3;
  else if (t.status === 'accepted' || t.status === 'cooling_off') idx = t.canComplete ? 2 : 1;
  const all = dropCoolStep([
    { t: '你长按接下 TA', s: '' },
    { t: '两边都想一想', s: '' },
    { t: merchantSale ? '卖家确认交出去' : '原来的家人最后确认一次', s: '' },
    { t: (petName || 'TA') + ' 就到你这里了', s: '' },
  ]);
  return markSteps(all, idx >= 2 ? idx - 1 : idx);
}
function recipientWait(petName, invite) {
  const ms = coolLeft(invite);
  const who = petName || 'TA';
  if (ms === null || ms <= 0) return '还要等原来的家人做完最后一次确认，' + who + ' 才正式到你这里。';
  return '还要等 ' + leftText(ms) + '，再等原来的家人做完最后一次确认，' + who + ' 才正式到你这里。';
}
function heroSubOf(stage, merchantSale) {
  if (merchantSale && stage === 'idle') return '长按发出，再发给买家就好';
  return ({ idle: '挑好带走什么，长按发出就好', invited: '发给对方，等 TA 长按接下', waiting: '新家人接下了 TA，再等一等', final: '只差你最后确认一次' })[stage] || '挑好带走什么，长按发出就好';
}
function waitLine(t) {
  const ms = coolLeft(t);
  if (ms === null) return '新家人已经接下 TA。再等一小段时间，你就能做最后确认；这期间你随时能收回。';
  if (ms <= 0) return '等待结束了，往下做最后确认就行。';
  return '新家人已经接下 TA。还要等 ' + leftText(ms) + '，你才能做最后确认；这期间你随时能收回。';
}
// 主人这一屏所有「跟着当前交接走」的展示字段，只在这里算一次（loadOwner / 建完邀请后共用）。
// 其中 shareToken 的回填是关键：退出重进后没有它，转发会退化成一张打不开的空卡。
function ownerDerived(name, transfers, scope, merchantSale) {
  const act = activeOf(transfers);
  const st = ownerStage(transfers);
  const token = (act && act.invitationToken) || '';
  const frozen = (act && act.scope) || null;
  const live = scope || {};
  return {
    transfers: transfers,
    steps: ownerSteps(name, transfers, merchantSale),
    hasActive: !!act,
    stage: st.stage,
    finalId: st.finalId,
    activeId: (act && act.id) || '',
    activeScopeText: (act && act.scopeText) || '',
    // 「交接之后」那几句要按这次交接真带了什么来说：邀请发出后勾选框已冻结，
    // 只能信接口回来的 selected_scope，不能再看本地的 scope。
    activeHealth: !!(frozen && frozen.health),
    activeVoice: !!(frozen && frozen.voiceProfile),
    // WXML 只吃这两个平铺布尔：wx:if 里别写三元/取反嵌套（这仓里一个先例都没有，
    // 小程序又没法 headless 验），有活跃交接就以服务端冻结的范围为准，否则跟着本地勾选走。
    takesHealth: frozen ? !!frozen.health : !!live.health,
    takesVoice: frozen ? !!frozen.voiceProfile : !!live.voiceProfile,
    waitText: waitLine(act),
    heroSub: heroSubOf(st.stage, merchantSale),
    shareToken: token,
    invitePath: token ? ('/pkg-shop/transfer/transfer?token=' + encodeURIComponent(token)) : '',
  };
}

Page({
  data: {
    safeTop: 20, loading: true, unavailable: false, busy: false,
    empty: { title: '', body: '', retry: false },
    mode: 'owner', petId: '', pet: { id: '', name: 'TA', avatar: '' },
    scope: { health: false, voiceProfile: false }, memories: [], transfers: [],
    merchantSale: false,   // 卖宠交接：不给勾选、没有等待期（后端 GET 下发）
    memoryOpen: false, memoryCount: 0, steps: [], rsteps: [], hasActive: false, stage: 'idle', finalId: '',
    activeId: '', activeScopeText: '', activeHealth: false, activeVoice: false,
    // 交接完成回执（2026-08-09 新增，替掉原来的 toast + reLaunch）。
    //   一生可能只做一次的事，做完只闪一句"交接完成了"就把人踢走，太轻了；
    //   而且"到底交过去了什么、我失去了什么"这两件事，此刻才是用户最想确认的。
    receipt: { show: false, name: '', scopeText: '' },
    // 新主人长按接下、当场交完后的那一屏（2026-09-28）
    rreceipt: { show: false, name: '', scopeText: '', voice: false },
    takesHealth: false, takesVoice: false,
    waitText: '', heroSub: '先挑好交出什么，再一步步来', rwaitText: '',
    confirm: { show: false, kind: '', id: '', ack: false, needAck: false, title: '', body: '', note: '', ackText: '', cta: '' },
    // 2026-09-23：完成交接 / 接下 TA 这两步改长按，不再弹半屏确认——hold.kind 只在按住期间非空。
    hold: { active: false, kind: '' },
    shareToken: '', invitePath: '', invite: null, invitePet: null,
  },

  onShow() {
    // 从微信聊天里转发完回来：马上看一眼，然后开着这一页时每几秒看一眼（对方可能就站在旁边长按）
    if (this._loadedOnce && this.data.mode === 'owner' && this.data.stage === 'invited') this._peek();
    this._watch();
  },
  onHide() { this._unwatch(); },
  onUnload() { this._unwatch(); if (this._holdTimer) { clearTimeout(this._holdTimer); this._holdTimer = null; } },
  // 只在「邀请发出去了、等对方长按」这一档看；别的档一概不看，不白发请求。10 分钟后停，回到这页会重新开始。
  _watch() {
    this._unwatch();
    if (this.data.mode !== 'owner' || this.data.stage !== 'invited' || this.data.receipt.show) return;
    const started = Date.now();
    this._watchTimer = setInterval(() => {
      if (this.data.stage !== 'invited' || this.data.receipt.show || Date.now() - started > 600000) { this._unwatch(); return; }
      this._peek();
    }, 4000);
  },
  _unwatch() { if (this._watchTimer) { clearInterval(this._watchTimer); this._watchTimer = null; } },
  // 悄悄看一眼这次交接走到哪了：交完了→原地弹回执；还在等→不动界面；看不到（网络等）→下次再看。
  _peek() {
    const id = this.data.petId;
    if (!id || this._peeking) return;
    this._peeking = true;
    api.getPetTransfers(id).then((out) => {
      this._peeking = false;
      if (!out || !out.available) return;
      const transfers = (out.transfers || []).map(transferView);
      const act = activeOf(transfers);
      if (act && act.status === 'invited') return;
      this.setData(ownerDerived(this.data.pet.name, transfers, this.data.scope, this.data.merchantSale));
      this._watch();
    }).catch((e) => {
      this._peeking = false;
      if (isHandedOff(e)) this._showHandedOff();
    });
  },
  _showHandedOff() {
    this._unwatch();
    if (this.data.receipt.show) return;
    this.setData({ receipt: { show: true, name: (this.data.pet && this.data.pet.name) || 'TA', scopeText: this.data.activeScopeText || '主页 · 形象 · 性格' } });
    track('pet_transfer_owner_view', { source: 'transfer_done', petId: this.data.petId });
  },

  onLoad(options) {
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync(); top = i.statusBarHeight || top; } catch (e) {}
    const token = String((options && options.token) || '').trim();
    const petId = String((options && options.petId) || '').trim();
    this.setData({ safeTop: top, mode: token ? 'recipient' : 'owner', petId: petId, shareToken: token });
    if (token) this.loadInvite(token); else this.loadOwner(petId);
  },

  // 这一页在最底层（从聊天里的邀请卡直接打开）时，‹ 回自己家：有宝贝回宠物房、没有去首页（M-BACK，2026-09-19）。
  //   以前兜底去的是资料页——接收方还没有宝贝，落进一张空资料页。
  //   ⚠️ 用到时才 require（这两处都是离开这一页的那一下）：scripts/test-transfer-invite-front.mjs 只给了 api / track 两个依赖。
  onBack() { require('../../utils/home-nav').backOrHome(); },
  noop() {},
  showEmpty(e) {
    this.setData({ loading: false, unavailable: true, empty: { title: e.title, body: e.body || '', retry: !!e.retry } });
  },
  onRetry() {
    if (this.data.mode === 'recipient') this.loadInvite(this.data.shareToken);
    else this.loadOwner(this.data.petId);
  },
  loadOwner(petId) {
    this.setData({ loading: true });
    const getPetId = petId ? Promise.resolve(petId) : api.getMe().then((me) => (me && me.pet && me.pet.id) || '');
    getPetId.then((id) => {
      if (!id) { this.showEmpty(EMPTY.noPet); return null; }
      return Promise.all([api.getMe(), api.getPetTransfers(id)]).then(([me, out]) => {
        if (!out) { this.showEmpty(EMPTY.retry); return; }
        if (!out.available) { this.showEmpty(EMPTY.notOpen); return; }
        const pet = ((me && me.pets) || []).find((p) => p.id === id) || (me && me.pet) || {};
        // 这个账号现在名下有哪几只：交接完成后判断「交出去的是不是最后一只」用（nav-8，见 onReceiptDone）
        if (me && Array.isArray(me.pets)) this._myPetIds = me.pets.map((p) => p && p.id).filter(Boolean);
        const memories = (out.memories || []).map((m) => Object.assign({}, m, { selected: false }));
        const transfers = (out.transfers || []).map(transferView);
        const name = pet.name || 'TA';
        this.setData(Object.assign({
          loading: false, unavailable: false, petId: id,
          pet: { id: id, name: name, avatar: pet.avatar || pet.imageUrl || '' },
          memories: memories, memoryCount: 0,
          merchantSale: out.merchantSale === true,
        }, ownerDerived(name, transfers, this.data.scope, out.merchantSale === true)));
        this._loadedOnce = true;
        this._watch();
        track('pet_transfer_owner_view', { source: 'transfer', petId: id });
      });
    }).catch((e) => this.showEmpty(isHandedOff(e) ? HANDED : failOf(e)));
  },
  loadInvite(token) {
    if (!token) { this.showEmpty(EMPTY.gone); return; }
    this.setData({ loading: true });
    api.getPetTransferInvite(token).then((out) => {
      if (!out) { this.showEmpty(EMPTY.retry); return; }
      if (!out.available) { this.showEmpty(EMPTY.notOpen); return; }
      // ready:false 是后端把「过期 / 被收回 / 已被别人接走 / 已完成」合并成的一种回复，
      // 分不出是哪一种，所以这里也只说得出这几种可能，不假装知道。
      if (!out.ready) { this.showEmpty(EMPTY.gone); return; }
      const invite = transferView(out.transfer);
      const pet = out.pet || null;
      const name = pet && pet.name;
      // 2026-09-15 修：原来这里写成没定义的 r.merchantSale（这一段的变量叫 out）——一抛错就进 catch，
      //   能打开邀请的人全落到「暂时打不开这一页」；rwaitText 也不能读 this.data.merchantSale（那是 setData 之前的旧值）。
      //   用例：scripts/test-transfer-invite-front.mjs
      const merchantSale = out.merchantSale === true;
      this.setData({ loading: false, unavailable: false, merchantSale: merchantSale, invite: invite, invitePet: pet, rsteps: recipientSteps(name, invite, merchantSale), rwaitText: merchantSale ? '' : recipientWait(name, invite) });
      track('pet_transfer_invite_view', { source: 'transfer', petId: out.pet && out.pet.id });
    }).catch((e) => {
      // 后端这两种情况回 403，且只带一句中文说明（没有错误码），只能按关键词分流；
      // 其余交给 failOf（这一屏的 403 兜底＝「这张邀请不能用了」，不是「不在你名下」）。
      const m = String((e && e.message) || '');
      if (m.indexOf('自己') >= 0) { this.showEmpty(EMPTY.mine); return; }
      if (m.indexOf('指定') >= 0) { this.showEmpty(EMPTY.notYou); return; }
      this.showEmpty(failOf(e, EMPTY.gone));
    });
  },

  // 逐项授权只在「还没发出邀请」时可点：邀请一旦建出来，selected_scope 就在服务端定死了，
  // 再让人点＝给一个点了不算数的控件（发出后这一段会换成只读展示）。
  onScope(e) {
    if (this.data.hasActive) return;
    const key = e.currentTarget.dataset.key;
    if (key !== 'health' && key !== 'voiceProfile') return;
    // 勾选一变，「交接之后」那几句跟着变（体重勾了健康就跟着走、没勾才清空）。
    const scope = Object.assign({}, this.data.scope, { [key]: !this.data.scope[key] });
    this.setData({ scope: scope, takesHealth: !!scope.health, takesVoice: !!scope.voiceProfile });
  },
  onToggleMemories() { if (this.data.hasActive) return; this.setData({ memoryOpen: !this.data.memoryOpen }); },
  onMemory(e) {
    if (this.data.hasActive) return;
    const id = String(e.currentTarget.dataset.id || '');
    const memories = (this.data.memories || []).map((m) => m.id === id ? Object.assign({}, m, { selected: !m.selected }) : m);
    this.setData({ memories: memories, memoryCount: memories.filter((m) => m.selected).length });
  },

  onCopyInvite() {
    const path = this.data.invitePath;
    if (!path) return;
    wx.setClipboardData({ data: path, success: () => wx.showToast({ title: '已复制，自己留个底', icon: 'none' }) });
  },

  // ── 页面内半屏确认：全页零 wx.showModal ───────────────────────────────────────
  // ⚠️ 不许改回 wx.showModal：部分 iOS 真机上它不显示/不回调，等于确认根本没发生。
  //    「收回」「发出邀请」可逆，走这个半屏确认；「完成交接」「接下 TA」这两步不可逆，
  //    2026-09-23 起改长按（见 onHoldStart），不再用半屏+勾选。
  onCreate() {
    if (this.data.busy || !this.data.petId) return;
    const again = this.data.hasActive;
    this.setData({ confirm: {
      show: true, kind: 'create', id: '', ack: false, needAck: false,
      title: again ? '重新发一张邀请？' : ('把' + ((this.data.pet && this.data.pet.name) || 'TA') + '交给新家人？'),
      body: (again ? '之前那张邀请会作废。' : '') + '对方长按接下，TA 就过去了；对方接下之前，你随时能收回。',
      note: '',
      ackText: '',
      cta: again ? '重新发一张' : '发出邀请',
    } });
  },
  onCancel(e) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id || this.data.busy) return;
    this.setData({ confirm: {
      show: true, kind: 'cancel', id: id, ack: false, needAck: false,
      title: '收回这次交接？',
      body: '收回以后，那张邀请就打不开了，新家人也不能再接下 TA。想再交接，重新发一张就行。',
      note: '',
      ackText: '',
      cta: '收回这次交接',
    } });
  },
  // ── 长按确认（2026-09-23 起替代「完成交接 / 接下 TA」原来的半屏+勾选）─────────────
  //   本身就是够用的误触防线，不需要再叠一层"勾选我明白"。按住 700ms 松手才生效，
  //   中途松开/挪出按钮（触发 touchcancel）就作废，不会误触发。
  //   ⚠️ 这两步仍然是唯一真正不可逆的两步，长按门槛不能去掉；可逆的「收回」不用长按。
  onHoldStart(e) {
    if (this.data.busy) return;
    const kind = (e.currentTarget.dataset && e.currentTarget.dataset.kind) || '';
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (kind !== 'complete' && kind !== 'accept' && kind !== 'create') return;
    if (this._holdTimer) clearTimeout(this._holdTimer);
    this.setData({ hold: { active: true, kind: kind } });
    this._holdTimer = setTimeout(() => {
      this._holdTimer = null;
      this.setData({ hold: { active: false, kind: '' } });
      if (kind === 'complete') this.doComplete(id);
      else if (kind === 'create') this.doCreate();
      else this.doAccept();
    }, 700);
  },
  onHoldEnd() {
    if (this._holdTimer) { clearTimeout(this._holdTimer); this._holdTimer = null; }
    if (this.data.hold.active) this.setData({ hold: { active: false, kind: '' } });
  },
  onConfirmClose() {
    if (this.data.busy) return;
    this.setData({ 'confirm.show': false, 'confirm.ack': false });
  },
  onConfirmGo() {
    const c = this.data.confirm || {};
    if (!c.show || this.data.busy) return;
    if (c.kind === 'cancel') this.doCancel(c.id);
    else if (c.kind === 'create') this.doCreate();
    else if (c.kind === 'info') this.setData({ 'confirm.show': false });
  },
  doCreate() {
    if (!this.data.petId) return;
    const selected = (this.data.memories || []).filter((m) => m.selected).map((m) => m.id);
    this.setData({ busy: true });
    // instant:true＝对方长按接下就当场交完（2026-09-28 起新发的邀请都是这样，见文件头）
    api.createPetTransfer(this.data.petId, { instant: true, health: !!this.data.scope.health, voiceProfile: !!this.data.scope.voiceProfile, memoryIds: selected })
      .then((out) => {
        if (!out || !out.ok || !out.transfer) throw new Error('empty');
        const t = transferView(out.transfer);
        // 服务端在建新邀请时会把旧的置为 superseded/cancelled，本地记录跟着对齐，别让旧行继续显示成「等着新家人打开」
        const prior = (this.data.transfers || []).map((x) => ACTIVE.indexOf(x.status) >= 0 ? transferView(Object.assign({}, x, { status: 'cancelled' })) : x);
        const transfers = [t].concat(prior);
        const derived = ownerDerived(this.data.pet.name, transfers, this.data.scope, this.data.merchantSale);
        if (out.invitePath) derived.invitePath = out.invitePath;
        this.setData(Object.assign({ busy: false, 'confirm.show': false, 'confirm.ack': false }, derived));
        this._watch();
        track('pet_transfer_created', { source: 'transfer', petId: this.data.petId, health: this.data.scope.health ? 1 : 0, voice: this.data.scope.voiceProfile ? 1 : 0, memories: selected.length });
        wx.showToast({ title: '发出去了，还差转给对方', icon: 'none' });
      }).catch((e) => {
        this.setData({ busy: false });
        const m = String((e && e.message) || '');
        if (m.indexOf('订单') >= 0) { this.setData({ confirm: { show: true, kind: 'info', id: '', ack: false, needAck: false, title: '这会儿还交不出去', body: m + '。', note: '', ackText: '', cta: '知道了' } }); return; }
        wx.showToast({ title: '暂时没能发出，再试一次', icon: 'none' });
      });
  },
  doCancel(id) {
    if (!id) return;
    this.setData({ busy: true });
    api.cancelPetTransfer(id, 'owner_cancelled').then(() => {
      this.setData({ busy: false, 'confirm.show': false, 'confirm.ack': false });
      wx.showToast({ title: '已经收回了', icon: 'none' });
      this.loadOwner(this.data.petId);
    }).catch(() => { this.setData({ busy: false }); wx.showToast({ title: '暂时没能收回', icon: 'none' }); });
  },
  doComplete(id) {
    if (!id) return;
    this.setData({ busy: true });
    api.completePetTransfer(id).then((out) => {
      if (!out || !out.ok) throw new Error('failed');
      // 回执替掉 toast：交过去了什么、失去了什么，白纸黑字摆一次。
      //   ⚠️ 名字和 scopeText 必须在这一刻取：reLaunch 之后 this.data 就没了，
      //      而回执正是要说"刚刚这一下具体发生了什么"。
      this.setData({
        busy: false, 'confirm.show': false, 'confirm.ack': false,
        receipt: { show: true, name: (this.data.pet && this.data.pet.name) || 'TA', scopeText: this.data.activeScopeText || '主页 · 形象 · 性格' },
      });
    }).catch(() => { this.setData({ busy: false }); wx.showToast({ title: '暂时没能确认，等 TA 的订单都送到再试试', icon: 'none' }); });
  },
  // 回执上的「好」：这才是这条路真正的终点，此时才离开
  //   nav-8（2026-09-19）：离开前把交出去这只在本机的痕迹擦掉——照「我的」页删除时（profile._reallyDeletePet）同一套。
  //   以前一个都没清：点底栏「首页」或重启小程序，进的还是这只已经送走的主页（改名、记录全存不上），
  //   首页还天天说「马上带你进 TA 的主页」。交出去的是最后一只时，两个「已建宠」标记也一起擦。
  //   不知道还剩几只（没拿到名单）就只擦这一只的；宠物房拿到服务器回包后会自己把剩下的对齐。
  onReceiptDone() {
    const id = this.data.petId;
    if (id) {
      try {
        const store = require('../../utils/store');
        if (store.getActivePetId() === id) store.setActivePetId('');
        const lp = store.getMyPet(); if (lp && lp.id === id) store.setMyPet(null);
        if (wx.getStorageSync('mm_pet_id') === id) wx.removeStorageSync('mm_pet_id');
        const ids = this._myPetIds;
        if (Array.isArray(ids) && !ids.filter((x) => x !== id).length) {
          wx.removeStorageSync('mm_pet_id');
          wx.removeStorageSync('mm_pet_created');
        }
      } catch (e) {}
    }
    wx.reLaunch({ url: '/pages/profile/profile' });
  },
  doAccept() {
    const token = this.data.shareToken;
    if (!token) return;
    this.setData({ busy: true });
    api.acceptPetTransfer(token).then((out) => {
      if (!out || !out.ok) throw new Error('failed');
      const invite = transferView(out.transfer);
      const name = this.data.invitePet && this.data.invitePet.name;
      track('pet_transfer_accepted', { source: out.completed ? 'transfer_instant' : 'transfer', petId: this.data.invitePet && this.data.invitePet.id });
      if (out.completed) {
        // 新版邀请：这一下就交完了——直接告诉 TA「到你这里了」，一个按钮进 TA 的主页
        const sc = invite.scope || {};
        this.setData({ busy: false, invite: invite, rreceipt: { show: true, name: name || 'TA', scopeText: invite.scopeText, voice: !!sc.voiceProfile } });
        return;
      }
      this.setData({ busy: false, 'confirm.show': false, 'confirm.ack': false, invite: invite, rsteps: recipientSteps(name, invite, this.data.merchantSale), rwaitText: this.data.merchantSale ? '' : recipientWait(name, invite) });
    }).catch((e) => {
      this.setData({ busy: false });
      const m = String((e && e.message) || '');
      if (m.indexOf('订单') >= 0) { this.setData({ confirm: { show: true, kind: 'info', id: '', ack: false, needAck: false, title: '这会儿还交不过来', body: m + '。', note: '', ackText: '', cta: '知道了' } }); return; }
      wx.showToast({ title: '这张邀请已失效或不属于你', icon: 'none' });
    });
  },
  // 新主人回执上的「去看看 TA」：先把当前宝贝切到刚接下的这只，再进宠物房（同 claim.js onSeePet）
  onSeeNewPet() {
    const id = this.data.invitePet && this.data.invitePet.id;
    try {
      const store = require('../../utils/store');
      if (id) store.setActivePetId(id);
      wx.setStorageSync('mm_pet_created', 1);
      // 本来一只都没有的新主人：这只就是 TA 的第一只（有别的宝贝的不动，免得把原来那只挤掉）
      if (id && !wx.getStorageSync('mm_pet_id')) wx.setStorageSync('mm_pet_id', id);
    } catch (e) {}
    wx.reLaunch({ url: '/pages/pet/pet' });
  },

  onShareAppMessage() {
    const token = this.data.shareToken;
    if (!token) return { title: 'Moodmold' };
    const name = (this.data.pet && this.data.pet.name) || (this.data.invitePet && this.data.invitePet.name) || 'TA';
    const card = {
      title: '想把 ' + name + ' 交给你照顾',
      path: '/pkg-shop/transfer/transfer?token=' + encodeURIComponent(token),
    };
    // 不给 imageUrl 会拿当前页 UI 当缩略图（可能连半屏确认一起截进去）；只认 https 静图。
    const img = String((this.data.pet && this.data.pet.avatar) || (this.data.invitePet && this.data.invitePet.avatar) || '');
    if (/^https:\/\//i.test(img) && !/\.(webp|gif)(\?|$)/i.test(img)) card.imageUrl = img;
    return card;
  },
});
