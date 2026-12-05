// 商店 sc-shop · 周边（2026-08-19 v5：宠物防丢牌主推）
// 信息层级：把 TA 带在身边(标题) → 本月主推 防丢牌(唯一实心主按钮·右侧真实黑白猫佩戴图) →
//   把 TA 的日常也顾好(未来入口·纯展示) → 附近服务(筹备中·可点)。
//   主位只剩防丢牌；三件合并成下面 COMING 里一张不可点的「宠物周边 · 上线中」。后端那四个 SKU 已 leadOnly、不收钱。
//   以后要重开：lib/products.js 改回 leadOnly:false ＋ utils/products.js 去掉 salesStopped ＋ 这里把卡加回来（git 历史里有原样）。
// ⚠️ 只做视觉与信息层级：价格 / 图片 / id 仍来自 utils/products.js 单一数据源，展示文案在本层就地策展。
//   主推卡图 = 商品 heroImg（黑白猫佩戴横图）；详情首图 / 购物车用同款 4:5 佩戴图，纸袋包装图留在详情第二张。
const { getProduct } = require('../../utils/products');
const { CLOTHING_DEMO_ENABLED } = require('../../utils/build-flags'); // 衣服那一行：true＝体验版「演示 · 扫吊牌」，false＝正式版「内测中 · 我想要」
const clothing = require('../../utils/clothing');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab）
// 「给 TA 穿上同款」那一行的小图（豆丁丁穿毛衣）+ 图挂了时退成的 4 个色块；图走后台 /media/closet/（不占主包）
const CLOTH = {
  hero: clothing.mediaImg(clothing.SHOP_HERO),
  items: clothing.GARMENTS.map((g) => ({ id: g.id, name: g.name, swatch: g.swatch, thumb: clothing.mediaImg(g.id) })),
};

// 「把 TA 的日常也顾好」一排线性小插画：未来入口，不可点、不给价格购物车。
//   ⚠️ 宠物周边那张图走后端 /media（https），不是 cloud://——图随后端部署先上，这里的引用随提审后到，顺序天然不裂图。
const COMING = [
  { key: 'cat-food', name: '猫粮', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/cat-food-v1-tight.png' },
  { key: 'dog-food', name: '狗粮', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/dog-food-v1-tight.png' },
  { key: 'daily', name: '日用品', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-supplies-v1-tight.png' },
  { key: 'merch', name: '宠物周边', img: 'https://your-service.example.com/media/shop/merch-coming-v1.png', status: '上线中' },
];

// 从商品展示价格串解析「数字 + 是否『起』」，与 products.js 单一数据源保持一致（改价只改一处）。
function priceParts(prod) {
  const s = (prod && prod.price) || '';
  const m = s.match(/([\d.]+)/);
  return { num: m ? m[1] : (prod && prod.priceYuan) || '', unit: /起/.test(s) ? '起' : '' };
}

Page({
  data: {
    safeTop: 20,
    capsuleGap: 96, // 顶部标题行右侧要给微信胶囊(··· ⊙)让出的宽度
    nfc: {},        // 主推：{id,name,sub,note,priceNum,priceUnit,hero,cta}
    coming: COMING,
    clothDemo: CLOTHING_DEMO_ENABLED,
    cloth: CLOTH,
    clothImgFail: false, // 大图没加载出来 → 退成 4 个色块
    clothWanted: false,  // 商店这块点过「我想要」（没挑哪件＝cloth_all）
  },

  onLoad() {
    let top = 20, winW = 375;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
      if (i.windowWidth) winW = i.windowWidth;
    } catch (e) {}
    // 顶部标题行避让微信胶囊(右上角 ··· ⊙)：右侧留出胶囊宽度；标题行固定在顶，内容从其下方滚动，
    // 避免滚动时主推卡被顶部白条 / 胶囊压住（这次修复的根因）。
    let capsuleGap = 96;
    try {
      const cap = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (cap && cap.width) capsuleGap = Math.max(56, winW - cap.left + 8);
    } catch (e) {}
    this.setData({ safeTop: top, capsuleGap });
    this._build();
  },

  onShow() {
    tabNav.syncTabBar(this); // 底栏亮「商店」
    tabNav.takeIntent('shop'); // 商店不用带什么（以前的 focus / from 从来没读过），取掉别留着
    this._build();
    if (!CLOTHING_DEMO_ENABLED) {
      this.setData({ clothWanted: clothing.isWanted('all') });
      clothing.syncWanted().then((m) => this.setData({ clothWanted: !!(m && m.all) }));
    }
  },

  _build() {
    const nfcP = getProduct('nfc_kit') || {};
    const nP = priceParts(nfcP);

    this.setData({
      // 主推：真实黑白猫佩戴金属挂牌；左侧留白给文字/按钮，第一眼说明是宠物项圈挂牌。
      nfc: {
        id: nfcP.id || 'nfc_kit',
        name: nfcP.name || '宠物身份牌',
        sub: nfcP.sub || '扫一扫，就知道 TA 是谁、能直接打给主人',
        note: '扫一下就能联系到主人', note2: '挂上就送 1 段呼吸 + 2 段动作',
        priceNum: nP.num, priceUnit: nP.unit,
        bg: nfcP.heroImg || 'https://your-service.example.com/media/shop/pet-tag-final-04-cat-dog.jpg',
        cta: '看看怎么用',
      },
    });
  },

  // 点主推整卡 / 按钮 → 防丢牌商品详情（详情首图=正反双面图；登记 / 规格都在详情页内，本页不碰）。
  onProduct(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pkg-shop/product/product?id=' + id });
  },

  // 附近服务：入口保留可点，当前筹备中——不编造店名 / 距离 / 地图，轻提示。
  // 给 TA 穿上同款（一行）：点这一行进 4 件列表；正式版右边「我想要」就地记一笔（没挑哪件＝all），
  //   演示版右边「扫吊牌」（扫码进去列表页再开相机，演示码只在分包里认）。10-14 收成一行后不再有 4 张小图，onClothItem 跟着删了。
  onClothList() { wx.navigateTo({ url: '/pkg-closet/list/list' }); },
  onClothScan() { if (CLOTHING_DEMO_ENABLED) wx.navigateTo({ url: '/pkg-closet/list/list?scan=1' }); },
  onClothWant() {
    if (CLOTHING_DEMO_ENABLED || this.data.clothWanted) return;
    clothing.want('all', 'shop');
    this.setData({ clothWanted: true });
    wx.showToast({ title: '记下了，上线了在这里告诉你', icon: 'none' });
  },
  onClothImgErr() { this.setData({ clothImgFail: true }); },
  noop() {},
  onNearby() { wx.showToast({ title: '附近服务还在筹备中，很快来～', icon: 'none' }); },
});
