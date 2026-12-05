// 领取落地页。两条**互不混用**的路（2026-07-31 对齐）：
//   ①【电子领取卡】主人在微信收到一个领取码 → 直接输码把宝贝领回家（默认路径，不需要扫码）
//   ②【空白金属牌】扫牌带 token 进来 → 把牌绑到自己已有的宝贝（防丢牌一期，属于后续商品流程）
//
// 🔴 两套凭据结构性隔离，绝不互相顶用：
//   · 领取码 MM-XXXX-XX 存 claim_codes 表，只走 POST /api/pet/claim { code }
//   · 金属牌 tag_id 存 pet_tags 表，只走 GET/POST /api/tag（唯一权威 api/tag/index.js）
//   已由后端测试「三类凭据不可互相越权」覆盖：领取码当不了身份牌，tag_id 也当不了领取码。
//   ⚠️ 2026-08-05 修：本页此前把牌 token 送去 /api/nfc/resolve（那是给「主人自己买的
//      NFC 分享主页卡」用的、查的是完全不同的 nfc_tokens 表），绑定时又把 {token,petId}
//      POST 去 /api/pet/claim（那个端点只认 code，压根不读 token/petId）——牌从出厂起
//      就没有一条走得通的路，扫哪块牌都只会看到「网络有点慢」。三块样品牌批量出码后、
//      印刷前才发现，没有流入线下。
//   ⚠️ 旧的「扫领取卡二维码 → 输 6 位 PIN」模型已废弃：现在所有领取入口共用同一个通用码，
//      宠物的领取码**绝不编码进二维码**（扫到就等于把凭据交出去了）。
//
//   · 验证成功之前【什么都不露】——不显示名字、不显示照片，也不透露有没有这只宠物。
//     把"揭晓"完整留在输码之后（这一下才是整个交宠合作卖给商家的核心体验），
//     顺带让「没拿到码的人能看到什么」这个问题坍缩成「什么都看不到」。
const { request } = require('../../utils/request');
const api = require('../../utils/api');
const store = require('../../utils/store');
const homeNav = require('../../utils/home-nav');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）
function track(name, payload) { try { require('../../utils/track').track(name, payload || {}); } catch (e) {} }

Page({
  data: {
    safeTop: 20,
    token: '',
    stage: 'loading', // loading | code(输领取码) | pick(选宝贝绑牌) | empty | reveal | done | orphan(废牌·主人) | error
    pets: [],
    picking: false,
    releasing: false,   // orphan 屏「解开这块牌」进行中（防重复点）
    boundPetName: '',
    doneSub: '',        // 绑好那一屏的副文案：留了号码才敢说「联系上你」，见 _afterBound
    errMsg: '',

    // ── 电子领取卡 · 输领取码 ──
    code: '',           // 用户正在输入的领取码（MM-XXXX-XX，大小写/连字符都能省）
    codeHint: '',       // 「还可以试 4 次」这类
    codeLocked: false,
    lockedMsg: '',
    submitting: false,
    revealPet: null,    // 验证成功后才拿到的宠物 —— 在此之前 data 里没有任何宠物资料
    renaming: false,
    newName: '',
  },

  onLoad(options) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const token = this._extractToken(options);
    // 身份牌页「还没挂牌」那一行点「扫牌绑上」进来会带 pick=那只的编号（2026-10-14）：挑宝贝那一步直接问「绑给 TA？」，不用再挑一遍
    try { this._pick = options.pick ? decodeURIComponent(options.pick) : ''; } catch (e) { this._pick = options.pick || ''; }
    this.setData({ safeTop: top, token });
    // 带 token = 扫了金属牌进来 → 走绑牌那条线；
    // 不带 = 主人从微信收到领取码后自己打开 → 直接输码（默认路径）。
    if (token) { this._resolve(); return; }
    this.setData({ stage: 'code' });
  },

  // 从多种扫码形态里取出 token：直接 token / 普通链接二维码 q(整段URL·/t/=金属牌方形码短链、/n/=NFC 短链) / 小程序码 scene。
  //   ⚠️ scene==='claim' 是【领取卡通用码】的固定哨兵值（api/pet/qrcode.js purpose=claim 那条
  //   路写死的 scene，全国所有领取卡共用同一个码、码里不含任何信息）——不是一块真实的牌，
  //   必须在这里剔除，否则会被当成 tag_id 去查、查不到，白白报一句「网络有点慢」
  //   （tag_id 是 nanoid(24) 随机串，长度和字符集上都不会撞到这个字面量）。
  _extractToken(options) {
    options = options || {};
    if (options.token) { try { return decodeURIComponent(options.token); } catch (e) { return options.token; } }
    if (options.q) { try { const m = decodeURIComponent(options.q).match(/\/[nt]\/([^/?#]+)/); if (m) return m[1]; } catch (e) {} }
    if (options.scene && options.scene !== 'claim') { try { return decodeURIComponent(options.scene); } catch (e) { return options.scene; } }
    return '';
  },

  // 扫牌解析：走 GET /api/tag?tag=<tagId>（唯一权威端点，见文件头注释）。
  _resolve() {
    const self = this;
    request('/api/tag?tag=' + encodeURIComponent(this.data.token))
      .then((r) => {
        // 同 visitor_load：带上 petId 才能变成主人的「有人扫了 TA 的身份牌」（T-ECHO）。空白牌没有 petId＝正常，后端会跳过。
        //   （匡匡 / 俊鹏那两批「被扫过几块」就答不出来）。tag_id 本来就印在牌上的二维码里，不是个人信息。
        track('tag_scan', { state: r && r.state, petId: (r && (r.petId || (r.pet && r.pet.id))) || '', tagId: String(self.data.token || '').slice(0, 64) });
        const state = r && r.state;
        if (state === 'unbound') {
          // canBind=false：这块牌曾被别人解绑过、只有原主人能再绑（见 lib/pet-tag.js resolveTag）。
          if (r.canBind === false) { self.setData({ stage: 'error', errMsg: '这块牌只能由原主人重新绑定' }); return; }
          self._loadPets(); // 空白牌（或本就是你解绑过的）→ 绑到自己已有的宝贝
          return;
        }
        // 🔴 2026-09-19 visitor-1：「绑着」却没有 petId ＝ 之前绑的那只已经被删掉了（线上 v98 删宠物时没解绑牌）。
        //   以前照样跳访客页，拼出 visitor?petId=null → 「这张主页没能打开」，主人连绑定页都进不去。
        //   主人 → 就地给「解开这块牌」再选一只重绑；别人 → 说清楚现在联系不上，不假装还能打开主页。
        //   新后端会在扫牌时把这种牌自愈成「未绑定」，走不到这里；这是对老后端的兜底。
        if (state === 'bound' && !r.petId) {
          if (r.isOwner) { self.setData({ stage: 'orphan' }); return; }
          self.setData({ stage: 'error', errMsg: '这块牌暂时联系不上主人' });
          return;
        }
        if (state === 'bound') { self._goBound(r.petId); return; } // 已绑 → 我的宠物 / 找回（访客页判归属）
        // state === 'inactive'：不存在 / 已挂失，两者统一成一句话，不泄露牌是否真的存在过。
        self.setData({ stage: 'error', errMsg: '这张牌没找到，换一张再试' });
      })
      // 走到这里才是真的网络/接口异常（上面的分支已经覆盖了「牌不存在」这种正常业务结果，
      //   不会误落进这里——不然又会重演"任何原因都显示网络慢"的老问题）。
      .catch(() => self.setData({ stage: 'error', errMsg: '网络有点慢，稍后再试一下' }));
  },

  // ── 输领取码 ──
  // 归一交给后端（normalizeClaimCode 大小写不敏感、连字符/空格可省），前端只做轻量净化 +
  // 显示态补连字符，绝不自己判对错——判定权只在服务端一处，前端多判一次就多一个口径。
  // 🔴 2026-09-19 visitor-3：主人多半是在微信里长按商家那条消息「复制」——拿到的是整条消息
  //   （录入台「复制发送文案」开头是宝贝名字、第三行才是「领取码：MM-…」）。以前输入框 maxlength=11
  //   只留前 11 个字、再净化截 8 位：中文名时框里是空的，英文名（Mochi）时变成 MM-MOCH-I。
  //   现在先在整段原文里把码找出来（先找「领取码」后面那串，再退到任意位置），找不到才走原来的净化。
  //   字符集照 lib/claim-code.js 的 ALPHABET（去掉了 0/O/1/I/L）。判断码对不对仍然只在后端。
  onCodeInput(e) {
    const text = String(e.detail.value || '');
    const found = this._findCode(text);
    const raw = found || text.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 8);
    this.setData({ code: this._pretty(raw), codeHint: '' });
  },
  _findCode(text) {
    const RE = /MM[\s-]*([2-9A-HJKMNP-Z]{4})[\s-]*([2-9A-HJKMNP-Z]{2})(?![0-9A-Z])/;
    const up = String(text || '').toUpperCase();
    const at = up.indexOf('领取码');
    const m = (at >= 0 && up.slice(at).match(RE)) || up.match(RE);
    return m ? 'MM' + m[1] + m[2] : '';
  },
  // MM7K9Q2F → MM-7K9Q-2F（只影响显示，提交的是用户看到的这串，后端会自己归一）
  _pretty(raw) {
    if (!raw) return '';
    // 2026-09-19 visitor-3 复核：只敲了一个 M ＝ 前缀还没打完，原样显示。以前补成「MM-M」，
    //   照着消息一个字一个字敲「MM-7K9Q-2F」会变成「MM-MM7K-9Q」（格式合法的错码，提交就白扣一次机会），
    //   退格也永远删不干净（删到 M 又被补回 MM-M）。
    if (raw === 'M') return 'M';
    const body = raw.startsWith('MM') ? raw.slice(2) : raw;
    let s = 'MM';
    if (body.length) s += '-' + body.slice(0, 4);
    if (body.length > 4) s += '-' + body.slice(4, 6);
    return s;
  },

  onSubmitCode() {
    const code = String(this.data.code || '').trim();
    if (!code || this.data.submitting || this.data.codeLocked) return;
    const self = this;
    this.setData({ submitting: true, codeHint: '' });
    // 🔴 只提交 { code }：不带 token、不带 petId —— 验证成功之前，服务端不会回任何宠物资料，
    //    所以「领取前泄露宠物信息」在结构上不可能发生。
    request('/api/pet/claim', { method: 'POST', data: { code } })
      .then((r) => {
        self.setData({ submitting: false });
        if (r && r.ok) {
          track('claim_code_ok', { petId: r.petId });
          self.setData({ stage: 'reveal', revealPet: r.pet || null, newName: (r.pet && r.pet.name) || '' });
          return;
        }
        self._codeFail(r || {});
      })
      .catch((err) => {
        self.setData({ submitting: false });
        // request 层把非 2xx 抛成 Error(message=后端 error 文案)，这里按文案分档兜底。
        const msg = (err && err.message) || '';
        if (/歇一会儿|稍后再试/.test(msg)) { self._lock(msg); return; }
        if (/店家/.test(msg)) { self._lock(msg); return; }
        if (/已经被领取|已被领取/.test(msg)) { self.setData({ stage: 'error', errMsg: '这张领取卡已经被领取了' }); return; }
        // 401 带回来的剩余次数（2026-09-19 visitor-2 顺手）：以前读不到，只能说一句笼统的「对不上」。
        const d = (err && err.data) || {};
        if (d.wrongCode && typeof d.attemptsLeft === 'number' && d.attemptsLeft > 0) {
          self.setData({ code: '', codeHint: '领取码对不上，还可以试 ' + d.attemptsLeft + ' 次' });
          return;
        }
        self.setData({ code: '', codeHint: msg || '领取码对不上，再看看消息里那串' });
      });
  },

  _codeFail(r) {
    if (r.hardLocked) { this._lock('这张领取卡需要店家帮你重新开一下'); return; }
    if (r.locked) { this._lock('先歇一会儿，稍后再试'); return; }
    if (r.alreadyClaimed) { this.setData({ stage: 'error', errMsg: '这张领取卡已经被领取了' }); return; }
    if (r.malformedCode) { this.setData({ codeHint: '这个码看起来不完整，再看看消息里那串' }); return; }
    const left = typeof r.attemptsLeft === 'number' ? r.attemptsLeft : null;
    this.setData({
      code: '',
      codeHint: r.error || (left !== null ? `领取码对不上，还可以试 ${left} 次` : '领取码对不上，再看看消息里那串'),
    });
  },

  _lock(msg) {
    this.setData({ code: '', codeLocked: true, lockedMsg: msg, codeHint: '' });
  },

  // ── 揭晓后就地改名（商家写的名字常和买家叫的不一样）──
  onStartRename() { this.setData({ renaming: true }); },
  onNewName(e) { this.setData({ newName: e.detail.value }); },
  onSaveName() {
    const pet = this.data.revealPet;
    const name = (this.data.newName || '').trim();
    if (!pet || !name || name === pet.name) { this.setData({ renaming: false }); return; }
    const self = this;
    request('/api/pets/' + encodeURIComponent(pet.id), { method: 'PATCH', data: { name } })
      .then(() => self.setData({ renaming: false, 'revealPet.name': name }))
      .catch(() => { self.setData({ renaming: false }); wx.showToast({ title: '改名没成功，进去再改也行', icon: 'none' }); });
  },

  onEnterPet() {
    const pet = this.data.revealPet;
    if (pet && pet.id) { try { wx.setStorageSync('mm_active_pet_id', pet.id); } catch (e) {} }
    // 首页是底栏标签页（2026-10-20）：switchTab + 重新加载（「当前在看的」上面已经换好，首页 onShow 比对、不同就换；
    //   同一只也重拉一次——刚领完牌 / 刚换完样子，回去要看到新的）。reLaunch 会把别的标签页全清掉、下次切每格又要等约 1 秒。
    tabNav.goTab('home', { reload: 1 });
  },

  // 已绑定的牌：交给访客主页判断是「我的」还是「捡到找回」（那页已有归属逻辑）。
  // 🔴 必须带 from=nfc：访客页靠它认出「这人手里拿着实体牌」(fromTag)，才会显示联系主人那一块。
  // 🔴 更要带 tag=<tagId>：2026-09-02 起「打给主人」是后端门控的 —— 后端必须拿到这块牌的 id
  //    去核对它确实绑着这一只，核过了才把号码给出来（见 lib/pet-contact.js）。
  //    只传 from=nfc 是不够的：那只是个 URL 参数，谁都能在链接后面加一个，
  //    所以后端一个字都不信它，认的只有这个真凭据。漏了它，路人捡到宠物扫牌进来
  //    看到的还是一张连联系方式都没有的主页 —— 而这正是这块牌存在的全部意义。
  _goBound(petId) {
    const tag = this.data.token ? '&tag=' + encodeURIComponent(this.data.token) : '';
    wx.redirectTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(petId) + '&from=nfc' + tag, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) });
  },

  // 绑成之后必须当场把【这块牌现在能做什么】说清楚（2026-09-02 重写）。
  //   〔旧版说的是〕「想让捡到 TA 的人联系上你，去打开走失模式。平时你的联系方式完全不公开。」
  //   —— 这句在两级联系能力上线后**已经不对了**：现在绑上牌，捡到 TA 的人扫牌就能直接打给你。
  //   这是主人电话对外可达状态的**起点**，所以告知必须在这一刻、且说清三件事：
  //     ① 会发生什么（扫牌的人能打给你）② 边界在哪（页面上只显示部分号码、分享链接拿不到）③ 怎么关。
  //   🔴 2026-09-11 改：原来写「你的号码不会显示出来」——不实。makePhoneCall 会在对方手机的拨号界面
  //      显示完整号码，用户拿朋友手机一试就知道。只能说「页面上不显示」，并如实说拨出时对方会看到。
  //   ⚠️ 这段话属于「隐私范围」，按对外文案铁律的例外条款——**保持直白，不许为了温柔而说模糊**。
  //   没留号码的人则完全是另一回事：对他来说这块牌现在还联系不上任何人，得先去留一个。
  _afterBound(petId) {
    const self = this;
    const ask = function (phone) {
      const who = self.data.boundPetName || 'TA';
      self.setData({
        doneSub: phone
          ? ('这张牌现在是 ' + who + ' 的了。以后别人捡到，扫一扫就能看到 TA 的主页、一键打给你。')
          : ('这张牌现在是 ' + who + ' 的了。以后别人捡到，扫一扫就能看到 TA 的主页。'),
      });
      if (phone) {
        wx.showModal({
          title: '牌子已经能用了',
          content: '以后捡到 TA 的人扫这块牌，就能一键打给你。页面上不显示你的号码，从分享链接进来的朋友也看不到；但对方拨出时，手机上会显示号码。不想这样，可以在「整理 TA 的资料 → TA 的牌子」里关掉。',
          showCancel: false, confirmText: '知道了',
        });
        return;
      }
      wx.showModal({
        title: '还差一个电话',
        content: '你还没留联系方式，现在别人捡到 TA 也联系不上你。留一个手机号，扫牌的人就能一键打给你（页面上只显示部分号码）。',
        cancelText: '以后再说', confirmText: '去留一个', confirmColor: '#6E5AAE',
        success: function (m) { if (m.confirm) wx.navigateTo({ url: '/pages/owner-info/owner-info' }); },
      });
    };
    // 拿不到就按「没留」处理：宁可多提醒一次去填，也不要告诉他"已经能用了"其实打不通。
    if (typeof api.getOwnerContact !== 'function') { ask(''); return; }
    api.getOwnerContact()
      .then(function (r) { ask(String((r && r.contact && r.contact.phone) || '').trim()); })
      .catch(function () { ask(''); });
  },

  _loadPets() {
    const self = this;
    request('/api/me')
      .then((me) => {
        const pets = (me && me.pets) || [];
        if (!pets.length) { self.setData({ stage: 'empty' }); return; }
        let list = pets.map((p) => ({ id: p.id, name: p.name || 'TA', avatar: p.imageUrl || '' }));
        // 带 pick 进来（身份牌页「扫牌绑上」）：那只排第一，并且直接问「把这块牌绑给 TA？」——确认那一步照旧要点（09-22 防店员误绑）
        const hit = self._pick ? list.find((p) => p.id === self._pick) : null;
        if (hit) list = [hit].concat(list.filter((p) => p !== hit));
        self.setData({ stage: 'pick', pets: list });
        if (hit && !self._pickAsked) {
          self._pickAsked = true;
          self.onPick({ currentTarget: { dataset: { id: hit.id, name: hit.name } } });
        }
      })
      // 🔴 2026-09-19 nav-13：以前不分原因一律进「先给宝贝做一张主页」——网络抖一下，已经有宝贝的人
      //   也被引去再建一只（照做就多一只重复的）。现在只有 /api/me 真回来了且一只都没有才进 empty；
      //   请求失败给「网络有点慢」，「再试一下」会从查牌开始重跑一遍。
      .catch(() => self.setData({ stage: 'error', errMsg: '网络有点慢，稍后再试一下' }));
  },

  // 废牌（之前绑的那只已经删掉了）→ 主人就地解开，再选一只重绑（2026-09-19 visitor-1）。
  //   后端 unbindTag 的条件是 status=bound 且 owner_id=本人，这种牌本来就解得开，只是以前没有按钮。
  onReleaseOrphan() {
    if (this.data.releasing) return;
    const self = this;
    this.setData({ releasing: true });
    request('/api/tag', { method: 'POST', data: { op: 'unbind', tagId: this.data.token } })
      .then(() => {
        self.setData({ releasing: false, stage: 'loading' });
        self._loadPets();
      })
      .catch((err) => {
        self.setData({ releasing: false });
        wx.showToast({ title: (err && err.message) || '没解开，再试一下', icon: 'none' });
      });
  },

  //   以前这里点一下宝贝就直接绑上——店员拿自己的微信试扫一下、顺手一点，牌就归了他家宝贝。
  //   现在先问一句，说清绑上以后会发生什么；点「再想想」什么都不动。
  onPick(e) {
    if (this.data.picking) return;
    const petId = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name || 'TA';
    const self = this;
    wx.showModal({
      title: '把这块牌绑给 ' + name + '？',
      content: '绑上以后，这块牌就是 ' + name + ' 的了：捡到 TA 的人扫一扫，就能看到 TA 的主页、联系到你。不是你家宝贝的牌，先别绑。',
      cancelText: '再想想',
      confirmText: '绑给 TA',
      confirmColor: '#6E5AAE',
      success: (m) => { if (m.confirm) self._bindTo(petId, name); },
    });
  },

  _bindTo(petId, name) {
    if (this.data.picking) return;
    const self = this;
    this.setData({ picking: true });
    wx.showLoading({ title: '绑定中…', mask: true });
    // 走 POST /api/tag { op:'bind' }（唯一权威端点）；此前误调 /api/pet/claim，
    //   那个端点只读 body.code，压根不认 token/petId，绑定必然失败。
    request('/api/tag', { method: 'POST', data: { op: 'bind', tagId: this.data.token, petId: petId } })
      .then((r) => {
        wx.hideLoading(); self.setData({ picking: false });
        if (r && r.ok) {
          track('tag_bound', { petId: petId });
          self._boundPetId = petId; // 「看看 TA」要打开的就是刚绑的这只（nav-13）
          // 先给一句必然成立的副文案再去查号码：_afterBound 是异步的，
          //   不先垫一句的话这一屏会先闪一行空白。查到有号码再升级成「一键打给你」。
          self.setData({
            stage: 'done', boundPetName: name,
            doneSub: '这张牌现在是 ' + name + ' 的了。以后别人捡到，扫一扫就能看到 TA 的主页。',
          });
          self._afterBound(petId);
          return;
        }
        wx.showToast({ title: (r && r.error) || '绑定没成功', icon: 'none' });
      })
      .catch((err) => {
        wx.hideLoading(); self.setData({ picking: false });
        // /api/tag 已经给了具体原因（这块牌已经绑过了 / 只能由原主人重新绑定 / 已停用），
        //   原样转达比自己再猜一遍关键词准（此前用一堆正则猜"是不是已绑定"，猜漏了会显示
        //   笼统的"绑定没成功，再试一下"，和上面 _resolve 同一类问题）。
        const msg = (err && err.message) || '';
        if (/已经绑过|已经有主人|只能由原主人/.test(msg)) {
          // 🔁 排 bug 3-8（2026-10-13）：多半是上一次其实绑上了、只是回包丢了（弱网 / 超时），再点就撞上「已经绑过」。
          //   问一下这块牌现在是谁的：是自己的就当绑好了，说「已经绑在你家 XX 身上了」；真是别人的才说有主人了。
          const taken = () => wx.showModal({ title: '这张牌已经有主人了', content: '每张牌只能绑一只宝贝。如果本来就是你自己的，去 TA 的主页看看吧。', showCancel: false, confirmText: '知道了' });
          request('/api/tag?tag=' + encodeURIComponent(self.data.token)).then((r) => {
            if (!(r && r.state === 'bound' && r.isOwner)) { taken(); return; }
            const pid = r.petId || petId;
            const hit = (self.data.pets || []).find((p) => p && p.id === pid);
            const nm = (hit && hit.name) || (pid === petId ? name : '') || 'TA';
            track('tag_bound_already_mine', { petId: pid });
            self._boundPetId = pid;
            self.setData({ stage: 'done', boundPetName: nm, doneSub: '这张牌已经绑在你家 ' + nm + ' 身上了。以后别人捡到，扫一扫就能看到 TA 的主页。' });
            self._afterBound(pid);
          }).catch(() => taken());
          return;
        }
        wx.showToast({ title: msg || '绑定没成功，再试一下', icon: 'none' });
      });
  },

  onCreate() {
    // 扫了一块空白牌 → 给 TA 新建一个档（入场券批 B · 2026-10-11 接上）：把牌号记下来，
    //   候选页点「就是 TA」时带上 entryTagId，后台一步建档 + 绑这块牌（api/pets POST 单条 CTE）；
    //   绑好了首页顶上说一句「这块身份牌已经是 TA 的了」。以前这里写的 mm_pending_tag 没人读（死写），这次读它的是 pages/candidate。
    //   带时间：一小时内建档才算「从这块牌进来的」，别让很久以前扫过的一块牌莫名其妙绑到后来建的宠物上。
    try { wx.setStorageSync('mm_pending_tag', { tag: this.data.token, at: Date.now() }); } catch (e) {}
    wx.navigateTo({ url: '/pages/create/create', fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  },

  // 🔴 2026-09-19 nav-13：先把当前宝贝切到刚绑的那只，再进宠物房。以前直接 reLaunch，
  //   两只的主人把牌绑给团子、点「看看 TA」打开的却是豆豆（onEnterPet 一直是先切再进的）。
  onSeePet() {
    if (this._boundPetId) { try { store.setActivePetId(this._boundPetId); } catch (e) {} }
    tabNav.goTab('home', { reload: 1 }); // 同上（onEnterPet）
  },
  // 🔴 2026-09-19 visitor-2：输码那条路没有牌号（token 为空），以前「再试一下」一律去查牌 →
  //   /api/tag?tag= 回 400 →「网络有点慢」，点多少次都一样。没有牌号就回到输码那一屏。
  onRetry() {
    if (!this.data.token) { this.setData({ stage: 'code', code: '', codeHint: '', errMsg: '' }); return; }
    this.setData({ stage: 'loading', errMsg: '' });
    this._resolve();
  },
  // ‹：能返回就返回；这一页在最底层（扫牌 / 从消息直接打开）时回自己家——有宝贝回宠物房，
  //   没有去首页（2026-09-19 M-BACK：以前一律回首页，有宝贝的人先看 2.4 秒介绍页）。
  onBack() { homeNav.backOrHome(); },
});
