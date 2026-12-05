// components/pet-switcher — 统一「点头像切宠物」组件（§6.4）
// 目的：把散在 各页 的多宠物切换收敛成同一个交互 + 同一处显示「现在是：西西 ▾」。
//   复用全局 store.mm_active_pet_id（切宠即换）；记录/日记/发帖/主页/时光轴 都跟这只走。
//   关注关系(我认识的) 是账号级、不随切宠——本组件只管「当前身份」，不碰关注。
// 用法：<pet-switcher bind:change="onPetChange" />
//   change 事件 detail = { petId, petName, petAvatar, noPet }；宿主据此更新自己的 petId。
const store = require('../../utils/store');
const { request } = require('../../utils/request');

const DEFAULT_AVATAR = '/assets/mimi-avatar.png';

Component({
  properties: {
    // 前缀文案，如「现在是」「记给」「以 TA 的身份发」——各页可自定义。
    label: { type: String, value: '现在是' },
  },
  data: {
    petId: '',
    petName: '宝贝',
    petAvatar: DEFAULT_AVATAR,
    pets: [],
    noPet: false,
  },
  lifetimes: {
    attached() {
      // 先用本地缓存秒显，再拉 /api/me 校正 + 拿多宠物列表。
      // petId 兜底走「切宠记忆(mm_active_pet_id) → 我的宠物(mm_mypet)」两层，任一有值就是「有宠」——
      //   绝不能因为 getMyPet() 一时读空、后面 /api/me 又抖一下，就把有宠用户当无宠。
      const my = (store.getMyPet && store.getMyPet()) || {};
      const localId = (store.getActivePetId && store.getActivePetId()) || (my && my.id) || '';
      if (localId) {
        this.setData({
          petId: localId,
          petName: my.name || this.data.petName,
          petAvatar: my.avatar || my.imageUrl || DEFAULT_AVATAR,
        });
        this._emit();
      }
      this._load();
    },
  },
  methods: {
    // 本地是否有「这人有宠物」的证据：切宠记忆 / 我的宠物缓存 / 加号标记 任一有值即算有宠。
    //   只要有一样，就绝不因 /api/me 一次失败或空返回把人打成「无宠」→ 加号误跳「去新建主页」。
    _hasLocalPet() {
      try {
        if (store.getActivePetId && store.getActivePetId()) return true;
        const my = store.getMyPet && store.getMyPet();
        if (my && my.id) return true;
        if (wx.getStorageSync('mm_pet_id')) return true;
      } catch (e) {}
      return false;
    },
    _load() {
      request('/api/me', {}).then((me) => {
        const list = (me && Array.isArray(me.pets) && me.pets.length) ? me.pets : (me && me.pet ? [me.pet] : []);
        const pets = list.filter((p) => p && p.id).map((p) => ({
          id: p.id, name: p.name || '宝贝', avatar: p.imageUrl || p.avatar || DEFAULT_AVATAR,
        }));
        if (!pets.length) {
          // /api/me 没给出宠物：只有本地也毫无宠物证据时才判「无宠」；本地有宠 → 维持有宠态、用本地资料继续
          //   （一次接口抖动/空返回不该把有宠用户塌成建宠页 → 加号变成「去新建主页」）。有证据就不动、不重发。
          if (!this._hasLocalPet()) { this.setData({ noPet: true }); this._emit(); }
          return;
        }
        const want = this.data.petId || store.getActivePetId() || '';
        const cur = pets.find((p) => p.id === want) || pets[0];
        this.setData({ noPet: false, pets, petId: cur.id, petName: cur.name, petAvatar: cur.avatar });
        this._emit();
      }).catch(() => {
        // 拉不到(网络失败/超时)：本地有宠物证据 → 静默维持有宠态(用 attached 已铺好的本地身份继续)。
        // 🔁 2026-10-14：本地也毫无证据时，以前判成「无宠」→ 写一条页整页换成「去创建我的宝贝」——换了新手机、网又慢的有宝贝的人被带去建档。
        //   没连上不等于没有：不判无宠，只说一句没连上（宿主照旧没选到宝贝、发不出去）。
        if (!this._hasLocalPet()) wx.showToast({ title: '刚才没连上，返回再进一次试试', icon: 'none' });
      });
    },
    onTap() {
      const pets = this.data.pets || [];
      if (pets.length <= 1) return; // 单宠物不弹
      // ⚠️ wx.showActionSheet 的 itemList 上限 6 项，超了面板整个不弹、不报错 —— 养 >6 只（上限 12）就切不了宠。
      //    正解＝自绘半屏列表（pages/petdata 已经这么做了，照它抄），这里先补 fail 回调让失败不再静默。
      wx.showActionSheet({
        itemList: pets.map((p) => p.name || '宝贝'),
        fail: (e) => {
          if (String((e && e.errMsg) || '').indexOf('cancel') >= 0) return;
          wx.showToast({ title: '没能打开，先去「我的」里切换吧～', icon: 'none' });
        },
        success: (r) => {
          const p = pets[r.tapIndex];
          if (p && p.id && p.id !== this.data.petId) {
            try { store.setActivePetId(p.id); } catch (e) {}
            this.setData({ petId: p.id, petName: p.name, petAvatar: p.avatar });
            this._emit();
          }
        },
      });
    },
    _emit() {
      this.triggerEvent('change', {
        petId: this.data.petId, petName: this.data.petName,
        petAvatar: this.data.petAvatar, noPet: this.data.noPet,
      });
    },
  },
});
