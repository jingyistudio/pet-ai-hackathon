// utils/products.js · 周边商品「单一数据源」
// 商店目录(shop) / 商品详情(product) / 统一结算(order) 三处共用同一份商品定义。
// 对齐 H5 SHOP_CATALOG：规格(specGroups)按组，每个选项可带 自己的产品图(img) / 缩略图(thumb) /
// 价格(priceFen) / 副标(sub)；详情页选规格时主图随之切换、价格随之更新。
// 金额一律「分」整数(priceFen)；price/priceYuan 仅用于展示。
const { ASSET_BASE } = require('./tokens');
const A = ASSET_BASE;
// 周边产品大图原本 1.8MB×2 + 色卡 0.5MB×2，撑爆小程序 2MB 主包 → 已压成小 JPEG（各 20~47KB）留本地，
// 立即生效、不依赖云端部署。全分辨率原图保留在仓库 media/sku-*.png（备份 / 可重印 / 将来迁云用）。
// 将来迁云（更轻量）：把这几张 img/thumb 改回 'https://your-service-…/media/sku-*.png'，并让 express 云托管重新部署
//   （/media 读容器磁盘里的 media/ 文件夹；未部署前会 404，故现在先走本地压缩版最稳）。

// 把「分」转成展示用「元」字符串（去掉无意义的 .0）
function yuan(fen) { return String(Math.round(fen) / 100).replace(/\.0+$/, ''); }
// 给选项补上展示用 priceYuan（有 priceFen 才补）
function withYuan(opts) {
  return (opts || []).map((o) => (typeof o.priceFen === 'number' ? Object.assign({}, o, { priceYuan: yuan(o.priceFen) }) : o));
}

const PRODUCTS = {
  nfc_kit: {
    id: 'nfc_kit',
    name: '宠物身份牌',
    microTag: '出门安心',            // 详情页微标签副文（品牌名 MOODMOLD 在 wxml 里作前缀）
    sub: '扫一扫，就知道 TA 是谁、该找谁',
    // 〔首页 F 六.1〕原句后半「开启走失模式后，捡到 TA 的人扫一下就能看到联系入口；平时朋友扫一下，也能认识 TA」删掉：
    //   ② 下面「挂上以后，TA 就有」第一样就讲这件事，留着就说两遍。这里只留牌本身是什么。
    detailLead: '镜面不锈钢牌，正面是 Moodmold 的小标，背面是 TA 的专属二维码。',
    badge: '本月主推', badgeType: 'hot',
    desc: '一枚可扫的小牌，平时是 TA 的主页入口；开启走失模式后，也给捡到 TA 的人留下一条联系入口。',
    //    改价必须同步改 lib/products.js 的 priceCents，对账脚本会逐分比对。
    price: '¥29 起', priceSub: '1 只 ¥29 · 2 只 ¥39 · 3 只 ¥49', priceFen: 2900, priceYuan: '29',
    // 🧾 名片牌是标准品、全款直购，**没有**预约金字段（牌面对所有人一样、二维码系统生成，
    //    没有款式要跟用户确认）。其余三样是定制品仍然有。商品页据此决定按钮文案。
    cartable: false, type: 'nfc',
    delivery: '现货 · 付款后 1–2 天内发出', deliveryIcon: '/assets/icons/package.svg',
    cta: '带一枚回家',                // 详情页底栏主按钮文案（不填则用默认「找客服定制」）
    // ⚠️ 原文案是「选 TA，去定制」——牌是标准品、不按宠物定制，那句会让人以为下单时要选宠物。
    // 详情首图 / 购物车 / 规格弹层缩略，以及商店主推卡，都统一使用最终素材。
    img: 'https://your-service.example.com/media/shop/pet-tag-final-01-hero-v2.jpg',
    heroImg: 'https://your-service.example.com/media/shop/pet-tag-final-04-cat-dog.jpg',
    // 轮播只留最能帮助下单判断的三张：佩戴效果、猫狗适用、扫码原理。
    gallery: [
      'https://your-service.example.com/media/shop/pet-tag-final-01-hero-v2.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-04-cat-dog.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-06-scan-principle-v2.jpg',
    ],
    // 正文按「产品 →（扫开是什么）→ 防丢原理 → 适用对象 → 使用方法 → 开箱 → 佩戴提醒」推进。
    // 2026-09-27 这一轮换了三张（都用 -v2 新文件名，不覆盖旧文件——图是缓存大户，同名换内容会有人看到旧图）：
    //   · how-to-use-v2  第 1 步原来写「下单时选一只 TA」，是错的：牌出厂不绑任何一只，收到后扫背面才绑
    //   · package-v2     图上原来印着「黑色挂绳」，但套装不含挂绳（照片里那根黑绳是包装的一部分，照片本身没动）
    //   · wear-notes-v2  图底原来印着「¥29.9」，和现在的价格对不上，整段去掉（以后改价不用重做图）
    //   · product-v2 / scan-protection-v4  只重画了标题字体（八张里只有这两张是宋体，统一成黑体）；
    //                  第 1 张顺带把「一枚 Moodmold 镜面不锈钢牌」改成「一枚 moodmold 宠小传 镜面不锈钢牌」
    //                   「走失时，再打开联系入口 / 平时不公开联系方式…」→「捡到 TA 的人，能直接打给你 / 扫一下背面的码，
    //                   页面上就有拨号键；不想公开，设置里能关掉」（lib/pet-contact.js 默认 tagCall 就能拨）；页脚同改。v2 留着
    //                  图上原写「正面是名字，背面是 TA 的专属二维码。」，而同一张图下半部分的产品实拍，
    //                  牌子正面刻的就是 moodmold —— **图自己跟自己打架**。已改成「正面是 moodmold 的标，…」。
    //                  ✅ 换图只要部署就生效（图在后端 media/），**不用重传包**；
    //                     但「显示哪几张图」这个清单在包里，改清单必须重传体验版。两件事别混。
    //   · scan-home     新增的第 2 张「扫开这枚码，TA 的主页在等你」
    //                  `specs` 字段和 product.wxml 那一块已撤，两个都留会让同样九行在页面上出现两遍。
    // 🔁 这张有过一次波折，记着别重蹈：第一版交回来时手机屏幕里是 **AI 画的假界面**，放大逐字看全是乱码
    //    （「社交小太阳」印成「社交小攴厠」、「坐下握手击掌」印成「兔下摆手屺敩」、自我介绍整段不成词），
    //    每一行都念得通（已逐字核过）。**以后凡是图里出现"我们自己的界面"，一律按真截图核，别信"看起来像"。**
    detailImages: [
      'https://your-service.example.com/media/shop/pet-tag-final-00-product-v3.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-03-scan-home.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-02-scan-protection-v4.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-04-all-pets.jpg',
      //   换新名不覆盖 v2：旧版小程序继续看 v2 老图，新版看 v3。⚠️ v3 在后端 media/ 里，要随后端部署先上，这里的引用随提审后到。
      'https://your-service.example.com/media/shop/pet-tag-final-04-how-to-use-v3.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-05-package-v2.jpg',
      'https://your-service.example.com/media/shop/pet-tag-final-07-wear-notes-v3.jpg',
      //   只改那一行，其余像素不动。新名字不覆盖旧图——旧版小程序继续看旧图；⚠️ v2 在后端 media/ 里，要随后端部署先上，这里的引用随新版小程序到。
      'https://your-service.example.com/media/shop/pet-tag-final-08-specs-v2.jpg',
    ],
    // 🐾 多宠套装（2026-08-21）。**牌是空白量产件、收到后主人自己扫码绑**（api/admin/tag-mint.js 权威），
    //    所以下单时**不问做给哪一只**、也不填名字——寄几枚空白牌，各绑各的即可。
    //       （在这之前：上面让买家选一只、下面第 5 张详情图写「收到后扫一下背面」，两句话互相打架）。
    // ⚠️ 规格串里的「2 只 / 3 只」是 backendSkuId 的匹配依据（同帽子的「名字款」做法），改文案要同步改那两处。
    specGroups: [
      { key: 'count', label: '做给几只', priced: true, compact: true, opts: withYuan([
        { label: '1 只', priceFen: 2900, sub: '一枚' },
        { label: '2 只', priceFen: 3900, sub: '省 19 元' },
        { label: '3 只', priceFen: 4900, sub: '省 38 元' },
      ]) },
    ],
    // 这一套里有什么（缩略图也只取最终素材）。
    //    **不含挂绳、不含项圈**。开箱照片里那根黑绳是包装的一部分，不是给买家用的挂绳——照片不用改，
    //    但文案一个字都不能再把它写成套装内容物（原来 includes / wearCard / detailSteps / includesNote / notice 五处都写了）。
    includes: [
      { thumb: 'https://your-service.example.com/media/shop/pet-tag-final-01-hero-v2.jpg', name: '镜面不锈钢宠物身份牌', qty: '× 1' },
      { thumb: 'https://your-service.example.com/media/shop/pet-tag-final-05-package.jpg', name: '银色连接件', qty: '× 1' },
    ],
    includesNote: '含猫咪展示卡与白色透明窗纸袋；挂绳和佩戴场景中的项圈都不包含',
    // 包装说明卡（左图 + 三条要点，一句一行）
    wearCard: {
      photo: 'https://your-service.example.com/media/shop/pet-tag-final-05-package.jpg',
      title: '打开纸袋，就是一份给 TA 的小礼物',
      rows: [
        { ic: '/assets/icons/id.svg',     t: '正面是 Moodmold 的小标识' },
        { ic: '/assets/icons/qrcode.svg',    t: '背面绑定 TA 的专属主页二维码' },
        { ic: '/assets/icons/package.svg', t: '展示卡和纸袋包装一起装好' },
      ],
    },
    //   gift＝标题下那条淡紫小条（10-08 定的买牌送动画）。只有猫狗能做动作，别的宝贝只送呼吸——写清楚，不许诺做不到的。
    //   perks＝「挂上以后，TA 就有」五样，只写已经上线 / 这一批就上的：
    //     · 不写「不露号码」（claim.js:233 注释，09-11 核过这句不实：拨号界面会显示号码）
    //     · 扫牌微信通知是真的（api/events maybeTagScanPush，10-07 修好推送）；要先点过一次「允许」，写明
    //     · 最后一样「一块牌，一个家」只在入场券开关开着时出现（entryOnly，pkg-shop/product 按 utils/entry-gate 判）
    //   原来的三条卖点：「扫一下就能联系到主人」并进第一样；「平时也是 TA 的名片」并进第一样的小字；
    //   「不用充电，不用连手机」是牌本身的参数，第 8 张详情图里有，这里删掉不重复。
    gift: { t: '挂上就送 1 段呼吸 + 2 段动作', d: '绑给哪只就送哪只，照 TA 现在的样子做。动作只有猫和狗能做，其他宝贝送 1 段呼吸。' },
    perksTitle: '挂上以后，TA 就有',
    highlights: [
      { ic: '/assets/icons/phone.svg', t: '走丢了，别人扫一下就能打给你', d: '不用下载什么，微信一扫就能看到 TA 的主页和你的联系方式' },
      // 🔁 排 bug 6-8（2026-10-13）：通知故意不说是谁扫的（只有 TA 的名字和时间，见 lib/reminder-push pushTagScan），这里不能写「谁在什么时候」
      { ic: '/assets/icons/bell.svg', t: '有人扫牌，微信告诉你', d: '有人扫了 TA 的牌，微信会提醒你（要先点过「允许」）' },
      { ic: '/assets/icons/sparkle.svg', t: 'TA 会动了', d: '挂了牌的宝贝，主页上的样子会呼吸、会眨眼' },
      { ic: '/assets/icons/paw.svg', t: '送 1 段呼吸 + 2 段动作', d: '握手、击掌、转圈这类挑两样，照 TA 的样子做' },
      { ic: '/assets/icons/home.svg', t: '一块牌，一个家', d: '用这块牌给 TA 建档，TA 的一切都记在这一张上', entryOnly: true },
    ],
    detailSteps: [
      { no: '01', title: '收到后扫一下背面', desc: '扫开就能绑给家里的那一只；家里有几只就买几枚，各绑各的。' },
      { no: '02', title: '系在项圈上', desc: '连接件已经配好，装上就能带 TA 出门。' },
      { no: '03', title: '朋友扫一下二维码', desc: '打开 TA 的主页，认识它的名字和小小日常。' },
    ],
    // ⚠️ 2026-08-21 修正：原文写「制作前会绑定 TA 的主页二维码」是错的，和结算页文案也打架。
    //    真实机制＝牌提前量产、背面是空白码，收到后主人自己扫一下绑给哪只（未绑定的牌被扫到只进绑定页、
    //    不泄露任何信息，且绑定必须登录、只能绑自己的宠物）。多只装正是靠这个机制才不用在下单时选宠物。
    notice: '收到后扫一下背面的码，就能绑给家里的那一只；多买几枚就各绑各的。本套装不含挂绳，佩戴场景中的项圈也不包含。',
  },
  keychain: {
    id: 'keychain',
    //   底栏走「找客服定制」（记意向）而不是下单——后端 lib/products.js 这几个 SKU 也已 leadOnly、下单会被拒。
    salesStopped: true,
    name: '宠物肖像钥匙扣',
    badge: '日常随身', badgeType: 'presale',
    desc: '把 TA 的样子做成小小的亚克力肖像挂件，挂在钥匙、包上，走到哪都带着 TA。',
    price: '¥29.9', priceSub: '', priceFen: 2990, priceYuan: '29.9',
    depositFen: 990, depositYuan: '9.9',   // 预约金：用户在小程序里实付这个数，尾款由客服在微信收
    cartable: false, type: 'physical',
    delivery: '预计 7–15 天发货 · 定制品', deliveryIcon: '/assets/icons/package.svg',
    img: 'https://your-service.example.com/media/shop/sku-keychain-detail-square-v3.jpg',
    // 商品详情首屏：单品 → 日常随身 → 不同宠物款，自动循环，避免首页卡片承载太多信息。
    heroImages: [
      'https://your-service.example.com/media/shop/sku-keychain-detail-square-v3.jpg',
      'https://your-service.example.com/media/shop/sku-keychain-detail-lifestyle-v3.jpg',
      'https://your-service.example.com/media/shop/sku-keychain-detail-multi-v3.jpg',
    ],
    mockupSku: 'keychain',       // 支持「看我的版本」个性化：宠物→白色包边亚克力挂片 mockup
    specGroups: [],
    // ⚠️ 实物工艺＝白色实心包边 + 白色背板（v3 定稿：不承诺透明边）。文案与出图口令都不能说「通透 / 透明」，
    //    否则效果图承诺了做不出来的东西。改这里同时对齐 lib/prompts/product-mockup-v1.md 的 keychain 段。
    highlights: [
      { ic: '/assets/icons/pencil.svg', t: '定格 TA 的样子', d: '沿 TA 的轮廓切一枚亚克力挂片，白色包边，干净利落。' },
      // 别再写「点一下就能看到」：那是「看我的版本」自动出图时代的话术，功能已按 MERCH_MOCKUP_ENABLED
      //    关掉，效果图改由客服人工做好发给用户。写「点一下」＝承诺一个页面上根本不存在的按钮。
      { ic: '/assets/icons/clipboard.svg', t: '先看效果图再制作', d: '我们按 TA 的照片做好挂件效果图发给你，确认满意再开工。' },
      { ic: '/assets/icons/paw.svg', t: '小巧随身', d: '配一枚金属快挂，挂钥匙、书包、宠物包都合适。' },
    ],
    notice: '付预约金后客服会加你微信，先把肖像效果图发给你确认，满意再进入制作。预约金可抵总价，开始制作前可全额退。',
  },
  cap: {
    id: 'cap',
    salesStopped: true, // 2026-10-04 停售（同 keychain 那条说明）
    name: '宠物刺绣鸭舌帽',
    badge: '日常佩戴', badgeType: 'presale',
    desc: '把 TA 的小头像绣在帽子上，低调、好戴，也很特别。',
    // ⚠️ ¥199 只有一个含义＝下面「名字款」的价格。原副标写「限量体验价 · 正式价 ¥199」，
    //    让同一个数字又当"以后要涨到的价"又当"名字款的价"，用户选完款式看到 ¥199 会以为被涨价了；
    //    而且我们并没有一个说得准的涨价时间表，不该拿它催单。
    price: '¥169 起', priceSub: '头像款 ¥169 · 名字款 ¥199', priceFen: 16900, priceYuan: '169',
    depositFen: 2990, depositYuan: '29.9',   // 预约金：用户在小程序里实付这个数，尾款由客服在微信收
    cartable: true, type: 'physical',
    delivery: '预计 7–15 天发货 · 定制品', deliveryIcon: '/assets/icons/package.svg',
    img: 'https://your-service.example.com/media/shop/sku-cap-detail-square-v3.jpg',
    mockupSku: 'baseball_cap',   // 支持「看我的版本」个性化：宠物→平面刺绣帽 mockup（后端 /api/genai/image mode:mockup）
    specGroups: [
      { key: 'color', label: '选择颜色', priced: false, compact: true, opts: [
        { label: '奶油白', sub: '温柔百搭', thumb: A + '/sku-cap-color-cream.jpg' },
        { label: '深海军蓝', sub: '更耐脏', thumb: A + '/sku-cap-color-navy.jpg' },
      ] },
      { key: 'plan', label: '选择款式', priced: true, compact: true, opts: withYuan([
        { label: '头像款', priceFen: 16900, sub: '宠物小头像' },
        { label: '名字款', priceFen: 19900, sub: '头像 + 名字' },
      ]) },
    ],
    highlights: [
      { ic: '/assets/icons/pencil.svg', t: '专属刺绣', d: '用 TA 的形象和名字定制刺绣，独一无二。' },
      { ic: '/assets/icons/clipboard.svg', t: '确认效果再制作', d: '登记后我们先发刺绣效果图给你确认，满意后再进入制作。' },
      { ic: '/assets/icons/palette.svg', t: '两色好搭', d: '奶油白 / 深海军蓝，日常戴也不夸张。' },
    ],
    notice: '付预约金后客服会加你微信，先把刺绣效果图发给你确认，满意再进入制作。预约金可抵总价，开始制作前可全额退。',
  },
  figurine: {
    id: 'figurine',
    salesStopped: true, // 2026-10-04 停售·整条手办路线先停（同 keychain 那条说明）
    name: '宠物 3D 树脂彩色手办',
    badge: '预约制作', badgeType: 'presale',
    desc: '高精度树脂彩色打印，把 TA 做成可以放在桌上的小手办（约 8cm）。',
    // 💳 手办走「预约金」真付款（2026-08-10 商城开放收款、08-18 起预约金模式）：用户在小程序里只付
    //    depositFen（¥99），尾款由客服在微信收。这不是手办独有——全店四样都能在小程序里付：防丢牌全款直购，
    //    钥匙扣 / 帽 / 手办付预约金。（旧注释「App 里没有任何付款环节 / 后端全部 leadOnly」是 07-31 ~ 08-10
    //    意向登记时期的话，08-10 起已不成立，2026-09-13 改掉。）
    //    priceFen = 门市总价，只用于展示和算尾款；depositFen = 实付预约金，必须和后端 lib/products.js 的
    //    figurine.depositCents 逐分相等，对不上就是「点了付不了」或扣错钱——别删、别单改一边。
    //    先用较低的价格收真实意向，等销量和真实损耗数据出来再谈涨价。
    //    ⚠️ 别在页面上写「限时 / 以后要涨」来催单（帽子那条注释已踩过一次）：我们说不准涨价时间表，
    price: '¥399 起', priceSub: '约 8cm 桌面手办 · 先登记，确认造型后再安排制作', priceFen: 39900, priceYuan: '399',
    depositFen: 9900, depositYuan: '99',   // 预约金：用户在小程序里实付这个数，尾款由客服在微信收
    cartable: false, type: 'physical',
    delivery: '制作周期约 10–20 天', deliveryIcon: '/assets/icons/clipboard.svg',
    img: 'https://your-service.example.com/media/shop/sku-figurine-detail-square-v3.jpg',
    mockupSku: 'figurine',       // 支持「看我的版本」个性化：宠物→3D手办 mockup
    specGroups: [],
    highlights: [
      { ic: '/assets/icons/palette.svg', t: '高精度彩色打印', d: '树脂材质上色 + 哑光保护层，保留 TA 的主要花色和神态。' },
      { ic: '/assets/icons/id.svg', t: '先看造型再开工', d: '联系客服，我们先把造型预览发给你确认，满意后再安排制作。' },
      { ic: '/assets/icons/check.svg', t: '确认满意再做', d: '造型预览由客服确认后再开工，如有调整会第一时间告诉你。' },
    ],
    notice: '约 8cm 桌面尺寸，适合书桌 / 床头摆放；制作周期约 10–20 天。付预约金后客服会加你微信确认造型与排期，预约金可抵总价，开始制作前可全额退。',
  },
};

// 商店目录分类结构（只放分类信息 + 商品 id，商品本体在 PRODUCTS）。
const CATALOG = [
  // ⚠️ 第 2 组原为「把 TA 留在生活里 / …小纪念」——「留住 + 纪念」是悼念语义线上的词，
  { no: '1', title: '把 TA 带在身边', sub: '把 TA 的主页做成可扫的实体小牌', ids: ['nfc_kit'] },
  { no: '2', title: '做成每天用得上的', sub: '把 TA 的样子做成戴出门、摆在桌上的小东西', ids: ['keychain', 'cap', 'figurine'] },
];

// ── 「看我的版本」总开关（见 utils/build-flags.js MERCH_MOCKUP_ENABLED）──────────────
// 关掉时把每件商品的 mockupSku 摘成空串。全站认的就是这一个字段：
//   商店列表 / 详情页「看看 XX 做成这个」CTA / 「我的版本 · 官方样品」切换 / 购物车 / 结算 / 我的订单
// 全都会跟着关掉，商品图统一回落官方样品图 p.img。**别在各页面各写一遍判断**，就守住这一处。
try {
  const { MERCH_MOCKUP_ENABLED } = require('./build-flags');
  if (!MERCH_MOCKUP_ENABLED) {
    Object.keys(PRODUCTS).forEach((k) => {
      if (PRODUCTS[k] && PRODUCTS[k].mockupSku) PRODUCTS[k] = Object.assign({}, PRODUCTS[k], { mockupSku: '' });
    });
  }
} catch (e) {}

function getProduct(id) { return PRODUCTS[id] || null; }
function catalog() {
  return CATALOG.map((c) => Object.assign({}, c, { items: c.ids.map((id) => PRODUCTS[id]) }));
}

// 产品展示图：该用户为这只宠物生成过该周边 → 用生成的那张；否则用官方样品 img。
// product 可传产品对象或 id；petId 不传则现取当前宠物。全流程(列表/详情/规格/购物车/结算)统一走它。
function productImg(product, petId) {
  const p = typeof product === 'string' ? getProduct(product) : product;
  if (!p) return '';
  try {
    if (p.mockupSku) {
      const store = require('./store');
      const pid = petId !== undefined ? petId : (((store.getMyPet && store.getMyPet()) || {}).id || '');
      const u = store.getMockup(pid, p.mockupSku);
      if (u) return u;
    }
  } catch (e) {}
  return p.img;
}

// 前端商品图（含「看我的版本」mockup 优先，同 productImg 逻辑）。与 order.js backendSkuId 互为逆映射。
function imgForSku(skuId, petId) {
  if (skuId === 'figurine') return productImg(PRODUCTS.figurine, petId);
  if (skuId === 'keychain') return productImg(PRODUCTS.keychain, petId);
  if (skuId === 'cap-avatar' || skuId === 'cap-name') return productImg(PRODUCTS.cap, petId);
  // 🔁 排 bug 6-12（2026-10-13）：2 只装 / 3 只装（nfc-silicone-2 / -3，2026-08-21 加的多宠套装）漏在名单外，订单里没图
  if (['nfc-phone', 'nfc-collar', 'nfc-combo', 'nfc-tag', 'nfc-card', 'nfc-silicone', 'nfc-silicone-2', 'nfc-silicone-3'].indexOf(skuId) >= 0) return productImg(PRODUCTS.nfc_kit, petId);
  return '';
}

module.exports = { PRODUCTS, CATALOG, getProduct, catalog, productImg, imgForSku };
