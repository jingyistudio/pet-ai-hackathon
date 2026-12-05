// components/nearby-panel · 「附近的毛孩子」发现面板（可复用）。
//   同一套逻辑既用于独立页 pages/nearby(深链兜底)，也内嵌进社交页「附近」栏(方案A 三分栏)。
//   本组件【不含】页面顶栏/自己的 scroll-view —— 由宿主页面提供滚动容器，避免嵌套滚动。
// 🔒 红线：① 位置模糊化(只用 geohash5≈5km、精确坐标不出本机)；② 可关；③ 默认询问授权(不自动定位，
//   attached 只读设置不定位，用户点「开启」才 getFuzzyLocation)；④ 只单次模糊定位、绝不后台连续。
const api = require('../../../utils/api');
const { acquireCoarseLocation, CITIES } = require('../../../utils/location');
const { track } = require('../../../utils/track');
const { OFFICIAL_PETS } = require('../../../utils/official-pets');

// 冷启动种子：附近还没有真实用户/后端未部署时垫官方 3 只，让「附近」无论选哪都不空。
//   诚实标注「官方伙伴」不伪造距离；真实附近宠物就绪后合并(真实排前·按 petId 去重)。
// 懒初始化缓存 · 防「切 tab 回来重新走一遍定位设置 + 列表接口」。
//   宿主社交页用 wx:if 挂载本面板 → 切走即销毁、切回即重建 → attached 又跑一次 bootstrap，
//   面板先回到 loading 再填回来，看起来就是"闪"。实例标记活不过销毁，缓存只能挂模块级。
//   ⚠️ 只缓存已经出好列表的状态；intro/degrade/off 一律重新问服务端（用户可能在别处刚开/刚关附近）。
//   ⚠️ 命中缓存 = 完全不发请求，更不会碰 getFuzzyLocation —— 位置红线不受影响。
let _nearbyCache = null;                  // { items, posts, locLabel, cityPicked, ts }
const NEARBY_CACHE_TTL = 5 * 60 * 1000;

// ── 展示层（2026-07-26 视觉重做）：第一只＝唯一主角，其余最多先露两位 ──────────────
//   派生字段全部从 items 原始数据(name/persona/bio/distanceLabel/cityLabel/seed)拼装，
//   一个字都不写死；官方伙伴保留真实来源文案、绝不给它编距离。
const REST_PREVIEW = 2;
const CN_NUM = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'];
function cnCount(n) { return n >= 1 && n <= 10 ? CN_NUM[n] : String(n); }

// 后端 persona 串里带 persona_emoji（☀️🌙…），界面零 emoji 铁律 → 展示前剥掉，不改数据本身。
//   （用代理对 + BMP 符号区间，不用 /u 标志与 \p{}，兼容老基础库）
const EMOJI_RE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2190-\u21FF\u2300-\u27BF\u2B00-\u2BFF\uFE0F\u20E3]/g;
function plain(s) { return (s || '').replace(EMOJI_RE, '').replace(/\s+/g, ' ').trim(); }

function decorate(list) {
  return (list || []).map((it) => Object.assign({}, it, {
    word: plain(it.persona) || plain(it.bio),
    originLabel: plain(it.distanceLabel),
    placeLabel: it.seed ? '' : (it.cityLabel ? plain(it.cityLabel) + ' · 仅附近可见' : '仅按大致区域推荐'),
  }));
}

const SHOW_OFFICIAL_SEED = true;
function officialSeedCards() {
  if (!SHOW_OFFICIAL_SEED) return [];
  return (OFFICIAL_PETS || []).map((p) => ({
    petId: p.id,
    name: p.name,
    persona: p.tag || '', // 只用纯文字 tag，不拼 emoji（UI_ICON_PLAYBOOK 零 emoji 铁律）
    bio: p.bio || '',
    image: p.mini || p.avatar || '',
    distanceLabel: '官方伙伴 · 陪你先逛逛',
    cityLabel: '',
    seed: true,
  }));
}

Component({
  options: { styleIsolation: 'apply-shared' }, // 让宿主页 tokens.wxss 的暖调色变量/字体作用到本组件
  data: {
    phase: 'loading',      // loading | intro | degrade | off | list
    items: [],
    hero: null,            // = items[0] 加了展示字段：整屏唯一主角（大形象 + 主页主按钮）
    rest: [],              // 其余全部
    restShown: [],         // 默认只露 REST_PREVIEW 位，多的收进「查看全部」
    restMore: false,
    restExpanded: false,
    restLabel: '',
    posts: [],             // 预留：执行端 A 公开动态就绪后在此展示附近公开帖
    locLabel: '在你附近',
    showCity: false,
    cities: CITIES,
    degradeTitle: '暂时定位不了',
    degradeDesc: '你可以手动选个城市，看看同城的 TA 们。',
  },

  lifetimes: {
    // 首次真正可见才 track + bootstrap；命中缓存 = 这次不算一次新的「打开附近」，也不重复请求。
    attached() {
      if (this.hydrateFromCache()) return;
      track('nearby_open');
      this.bootstrap();
    },
    detached() { this.saveCache(); },
  },

  methods: {
    // 列表数据的唯一入口：拆成「主角 + 其余」并补展示字段，其它状态字段随 extra 一起 setData。
    applyItems(list, extra) {
      const items = decorate(list);
      const rest = items.slice(1);
      this.setData(Object.assign({
        items,
        hero: items.length ? items[0] : null,
        rest,
        restShown: this.data.restExpanded ? rest : rest.slice(0, REST_PREVIEW),
        restMore: rest.length > REST_PREVIEW,
        restLabel: cnCount(rest.length),
      }, extra || {}));
    },

    onToggleRest() {
      const expanded = !this.data.restExpanded;
      const rest = this.data.rest || [];
      this.setData({ restExpanded: expanded, restShown: expanded ? rest : rest.slice(0, REST_PREVIEW) });
    },

    hydrateFromCache() {
      const c = _nearbyCache;
      if (!c || (Date.now() - c.ts) > NEARBY_CACHE_TTL) return false;
      this._cityPicked = c.cityPicked;
      this.applyItems(c.items, { phase: 'list', posts: c.posts, locLabel: c.locLabel });
      return true;
    },

    saveCache() {
      if (this.data.phase !== 'list' || !this.data.items.length) return;
      _nearbyCache = {
        items: this.data.items, posts: this.data.posts, locLabel: this.data.locLabel,
        cityPicked: !!this._cityPicked, ts: Date.now(),
      };
    },

    // 进面板先读设置：已开启且有位置 → 直接出列表；开启但没位置 → 引导；已关 → 关闭态。失败(未登录/开发预览) → 引导。
    bootstrap() {
      api.getNearbySettings().then((s) => {
        if (s && s.enabled === false) { this.setData({ phase: 'off' }); return; }
        if (s && s.hasLocation) {
          this._cityPicked = !!s.label; // 服务端存过城市名 = 上次是手选城市（GPS 定位存的 label 为空）
          this.setData({ phase: 'list', locLabel: s.label || '在你附近' });
          this.loadList();
        } else {
          this.setData({ phase: 'intro' });
        }
      }).catch(() => {
        this.setData({ phase: 'intro' });
      });
    },

    // 开启附近 = 单次模糊定位 → 本机粗化 geohash → 上报 → 出列表。失败温和降级到手选城市。
    onEnableNearby() {
      wx.showLoading({ title: '定位中…', mask: true });
      acquireCoarseLocation().then((r) => {
        if (r && r.ok && r.geohash) {
          track('nearby_locate_ok');
          this._cityPicked = false;
          this.setData({ phase: 'list', locLabel: '在你附近' });
          return api.saveNearbyLocation(r.geohash, '').catch(() => {}).then(() => this.loadList(r.geohash));
        }
        const reason = (r && r.reason) || 'error';
        track('nearby_locate_fail', { reason });
        this.degrade(reason);
      }).catch(() => {
        this.degrade('error');
      }).then(() => wx.hideLoading());
    },

    degrade(reason) {
      _nearbyCache = null; // 定位失败 = 离开列表态，旧缓存作废，别让它把列表又变回来
      const denied = reason === 'denied';
      this.setData({
        phase: 'degrade',
        degradeTitle: denied ? '还没允许定位' : '暂时定位不了',
        degradeDesc: denied
          ? '没关系～ 你可以手动选个城市，看看同城的 TA 们；也可以稍后在这里重新允许定位。'
          : '暂时没能定位到你 · 先手动选个城市，看看同城的 TA 们吧。',
      });
    },

    // 取附近列表。冷启动：官方 3 只种子始终垫底，真实附近宠物排前(按 petId 去重)→ 无论选哪、后端就绪与否都不空。
    //   返回请求链，调用方可等列表就绪再收 loading（否则 hideLoading 会提前触发）。
    loadList(geohash) {
      const seeds = officialSeedCards();
      return api.getNearby(geohash).then((res) => {
        if (res && res.needLocation && !seeds.length) { this.setData({ phase: 'intro' }); return; }
        const real = (res && res.items) || [];
        const items = real.concat(seeds.filter((s) => !real.some((r) => r.petId === s.petId)));
        this.applyItems(items, { posts: (res && res.posts) || [], phase: 'list' });
        track('nearby_list_shown', { count: real.length, seeds: seeds.length });
      }).catch(() => {
        if (seeds.length) this.applyItems(seeds, { posts: [], phase: 'list' });
        else this.setData({ phase: 'intro' });
      });
    },

    // 「换一下」按当前来源分流：手选城市态 = 重新选城市（别用 GPS 把手选盖掉）；定位态 = 重新定位。
    onRelocate() {
      if (this._cityPicked) { this.onOpenCity(); return; }
      this.onEnableNearby();
    },

    // ── 手选城市兜底 ─────────────────────────────────────────
    onOpenCity() { this.setData({ showCity: true }); },
    onCloseCity() { this.setData({ showCity: false }); },
    noop() {},
    onPickCity(e) {
      const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
      const gh = ds.gh;
      const name = ds.name || '';
      if (!gh) return;
      track('nearby_city_pick', { city: name });
      this._cityPicked = true;
      this.setData({ showCity: false, phase: 'list', locLabel: name || '同城' });
      api.saveNearbyLocation(gh, name).catch(() => {}).then(() => this.loadList(gh));
    },

    // 关闭态的次链接：把「我们怎么推荐、位置怎么用」讲清楚。只读说明，不碰定位/授权。
    onHowItWorks() {
      track('nearby_how_it_works');
      wx.showModal({
        title: '附近是怎么推荐的',
        content: '我们只按你所在的大致区域（约 5 公里的网格）为你推荐同城的 TA 们；不记录、也不上传你的精确位置，更不会把你的行踪展示给任何人。随时可以关闭。',
        showCancel: false,
        confirmText: '知道了',
      });
    },

    // ── 关闭附近（可关红线②） ────────────────────────────────
    onToggleOff() {
      wx.showModal({
        title: '关闭附近功能？',
        content: '关闭后你不会出现在别人的「附近」里，也不看附近推荐；我们会清除已保存的大致位置。',
        confirmText: '关闭', cancelText: '再想想',
        success: (m) => {
          if (!m.confirm) return;
          track('nearby_disable');
          api.setNearbySettings(false).then(() => {
            _nearbyCache = null; // 用户明确关掉了附近：缓存必须当场作废，否则切回来又冒出一屏人
            this.applyItems([], { phase: 'off', restExpanded: false });
          }).catch(() => {
            wx.showToast({ title: '没关成功，再试一下～', icon: 'none' });
          });
        },
      });
    },

    onView(e) {
      const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
      if (!id) return;
      track('nearby_view_pet', { petId: id });
      wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(id) + '&from=nearby' });
    },
  },
});
