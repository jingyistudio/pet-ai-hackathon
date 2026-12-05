// pages/petinfo/petinfo — 「再认识 TA 一下」：建好形象之后的一屏轻量确认。
//
//     · 建宠页那一屏已经很干净（照片 + 名字），加字段会直接掉转化；
//     · 用户刚看到还原度不错的形象，是最愿意多给两下的那一刻；
//     · 这三项是品种养护知识库的入口——不问，36 个品种的内容对这只宠物一条都用不上。
//      让用户自己选，但把选项给足（36 个品种，常见的排前面）、给「不确定」一个像样的出口。
const api = require('../../utils/api.js');
const store = require('../../utils/store.js');
const breedList = require('../../utils/breed-list.js');
const subscribeUtil = require('../../utils/subscribe'); // 微信一次性订阅：在「好了」这一下顺手攒推送票（2026-09-13）
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

const SEX_CHIPS = ['男孩子', '女孩子', '还不确定'];

// 2026-09-19 M-AGE：年龄 chips 显示的字不变，存进去的换成算得出天数的具体值。
//   「半岁」里没有数字、「10 岁以上」带「以上」（按区间处理＝年龄不明）——两个都被当成「不知道多大」：
//   成长提醒收不到、品种手册还让填生日、朋友主页不显示年龄。
//   ⚠️ 别反过来去给后台的区间判断开「以上」的口子：那会把 AI 小助手早期写进去的「7 岁以上」这类区间放回来。
//   pkg-social/assistant 那边补档案用的是同一组 chips，要存同样的值（那一页不归这里改）。

function todayStr() {
  const d = new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

Page({
  data: {
    // ⚠️ 初值【绝不能是 'cat'】：拿不到物种时宁可先不渲染品种 chips，也不能给狗看一屏猫品种
    petId: '', petName: 'TA', species: '', avatar: '',
    breedList: [], breedAll: false, moreCount: 0, unsureBreed: '',
    // 猫/狗二选一。狗在前：从建宠流程过来的多数是狗（也避免「猫」总排第一强化默认成猫那个老 bug）
    speciesChips: [{ key: 'dog', label: '狗狗' }, { key: 'cat', label: '猫猫' }],
    breed: '', birthday: '', age: '', sex: '',
    ageMode: false, ageChips: breedList.AGE_CHIPS, sexChips: SEX_CHIPS,
    today: todayStr(), saving: false, leftCount: 3, statusBarHeight: 20,
  },

  onLoad(options) {
    const petId = String((options && options.petId) || '');
    let pet = {};
    try { pet = store.getMyPet() || {}; } catch (e) {}
    // 物种三级取值，【绝不默认成猫】：
    //   ① 上一页带过来的（候选页/宠物房都知道是什么物种）——最可靠
    //   ② 本机缓存那只，但【必须 id 对得上】：getMyPet() 只返回一只，多宠时很可能不是当前这只
    //   ③ 都没有 → 留空，先不渲染品种 chips，等下面 api.getMe() 回来再补
    const spFromQuery = String((options && options.species) || '').trim();
    const spFromStore = (pet && pet.id && petId && String(pet.id) === petId) ? (pet.species || '') : '';
    const species = spFromQuery || spFromStore || '';
    let sh = 20;
    try { sh = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).statusBarHeight || 20; } catch (e) {}
    const all = species ? breedList.breedsFor(species) : []; // 物种未知 → 不给任何品种，绝不瞎猜
    // 2026-09-19 create-1：本机那条记录只存一只，对不上这只的 id 就不拿它的名字和图（多宠时会顶着别家的名字问问题）。
    const same = !!(pet && pet.id && petId && String(pet.id) === petId);
    this.setData({
      petId, species,
      petName: (same && pet.name) || 'TA',
      avatar: same ? (pet.imageUrl || pet.image || '') : '',
      breedList: all.slice(0, 8),
      moreCount: Math.max(0, all.length - 8),
      unsureBreed: species ? breedList.unsureBreed(species) : '',
      statusBarHeight: sh,
    });
    // ③ 物种还是没有 → 查一次接口按 petId 找到这一只（别再猜）。
    if (!species && petId) {
      api.getMe().then((r) => {
        const list = (r && r.pets) || [];
        const mine = list.find((x) => String(x.id) === petId);
        const sp = (mine && mine.species) || '';
        if (!sp) return; // 真拿不到就保持空态，不填错的
        this.setData({ species: sp, breedList: breedList.breedsFor(sp).slice(0, 8),
          unsureBreed: breedList.unsureBreed(sp) });
      }).catch(() => {});
    }
  },

  onMoreBreeds() {
    this.setData({ breedList: breedList.breedsFor(this.data.species), breedAll: true });
  },
  onBreed(e) { this.setData({ breed: String(e.currentTarget.dataset.v || '') }); this._left(); },
  onUnsure() { this.setData({ breed: this.data.unsureBreed }); this._left(); },
  // 选了精确生日就把「大概多大」清掉——两个都留着，后端不知道该信哪个
  onBirthday(e) { this.setData({ birthday: String(e.detail.value || ''), age: '', ageMode: false }); this._left(); },
  onNoBirthday() { this.setData({ ageMode: true, birthday: '' }); },
  onAge(e) { this.setData({ age: String(e.currentTarget.dataset.v || ''), birthday: '' }); this._left(); },
  onSex(e) { this.setData({ sex: String(e.currentTarget.dataset.v || '') }); this._left(); },

  _left() {
    const d = this.data;
    const n = (d.breed ? 0 : 1) + ((d.birthday || d.age) ? 0 : 1) + (d.sex ? 0 : 1);
    this.setData({ leftCount: n });
  },

  // 选猫/狗：立刻换成对应的品种 chips。已经选过的品种要清掉——
  //   从猫切到狗还留着「布偶猫」，那比不填更糟（会当成用户确认过的品种存进去）。
  onSpecies(e) {
    const k = e.currentTarget.dataset.k;
    if (!k || k === this.data.species) return;
    this._speciesTouched = true; // create-1：只有主人亲手改过，保存时才把物种写回去
    const all = breedList.breedsFor(k);
    this.setData({
      species: k, breed: '',
      breedList: all.slice(0, 8), breedAll: false,
      moreCount: Math.max(0, all.length - 8),
      unsureBreed: breedList.unsureBreed(k),
    });
  },

  onSave() {
    if (this.data.saving) return;
    // 顺手攒一张推送票（2026-09-13 · 本轮第 02 项）：刚建完档、把资料补好，是「以后到点了喊我一声」最自然的一下。
    //   在候选页起名字的人那一下没问（同一下只弹一个框），他们的票就在这里攒。
    //   ⚠️ 必须在点击的同步流程里调；有节流，一天最多问一次。等弹窗有了结果再跳页，免得订阅框被跳页冲掉。
    try { this._afterAsk = subscribeUtil.maybeAskReminderSub('petinfo_save'); } catch (e) { this._afterAsk = null; }
    const d = this.data;
    const payload = {};
    // species：只在主人【亲手改过】时写回去（2026-09-19 create-1）。
    //   以前只要有物种就写——从候选页带过来的物种本来就是建档时存进去的那个，写回去是空转；
    //   可一旦这一页的 petId 指错了一只（重画第二只宝贝时就指到了第一只），什么都不点直接「好了」，
    //   第一只的物种就被改成这一只的（猫变狗）。亲手改过的照旧存：「看得见、改得动」那条不变。
    if (d.species && this._speciesTouched) payload.species = d.species;
    if (d.breed) payload.breed = d.breed;
    if (d.age) payload.age = breedList.ageValueOf(d.age); // 和资料页 / AI 小助手同一张表（utils/breed-list）； 具体值（「4 个月」「2 岁」），绝不写区间（M-AGE：半岁 / 10 岁以上换成算得出的值）
    const profile = {};
    if (d.birthday) profile.birthday = d.birthday;
    if (d.sex) profile.sex = d.sex === '还不确定' ? '未知' : (d.sex === '男孩子' ? '男生' : '女生');
    if (Object.keys(profile).length) payload.profile = profile;
    // 一个都没填就当跳过，别为了存一份空档案去打一次网络
    if (!Object.keys(payload).length) { this._goAfterAsk(); return; }

    this.setData({ saving: true });
    api.updatePet(d.petId, payload)
      .then(() => {
        // 本地镜像一起更新，宠物房/主页马上就对得上，不用等下次拉取
        try {
          const p = store.getMyPet();
          // 只改同一只（本机记录只存一只，多宠时可能是别家那只）
          if (p && String(p.id || '') === String(d.petId)) { if (d.breed) p.breed = d.breed; store.setMyPet(p); }
          const pd = store.getPetData(d.petId) || { basic: {} };
          pd.basic = pd.basic || {};
          if (d.breed) pd.basic.breed = d.breed;
          if (d.birthday) pd.basic.birthday = d.birthday;
          if (profile.sex) pd.basic.sex = profile.sex;
          store.setPetData(d.petId, pd);
        } catch (e) {}
        this._goAfterAsk();
      })
      .catch(() => {
        // 存不上不要把用户堵在这儿——资料随时能在养宠数据里补，形象已经存住了
        this.setData({ saving: false });
        wx.showToast({ title: '这会儿没存上，稍后在「照顾 TA」里补也行', icon: 'none', duration: 2400 });
        setTimeout(() => this._goAfterAsk(), 1600);
      });
  },

  onSkip() { this._go(); },
  // 等订阅弹窗有了结果再跳（没弹 / 被节流 = 立刻往下走）。
  _goAfterAsk() {
    const a = this._afterAsk || Promise.resolve(false);
    this._afterAsk = null;
    a.then(() => this._go(), () => this._go());
  },
  _go() { tabNav.goTab('home', { reload: 1 }); }, // 首页是底栏标签页（2026-10-20）：switchTab + 重新加载（刚建好的这只），别的标签页留着

  onShareAppMessage() { return { title: '宠小传', path: '/pages/home/home' }; },
});
