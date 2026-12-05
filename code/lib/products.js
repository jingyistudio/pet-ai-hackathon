//    剩下的尾款由客服在微信里收。所以：
//      priceCents   = 商品总价（只用于展示"总价/尾款"，**不是**实际扣款额）
//      depositCents = 用户这一笔真正被扣的钱 ← lib/orders.js 算金额时认的是它
//    ⚠️ 两个数都必须和页面 miniprogram/utils/products.js 逐分对上，改一个就要改另一个。
//    ⚠️ 预约金规则：叫「预约金」不叫「定金」（定金在中文法律语境下不退，容易起纠纷），
//       承诺是"开始制作前可全额退"，退款走客服在后台一键真退。
//
//    前端传什么价都不作数。所以这里的价格必须和 miniprogram/utils/products.js 页面标价【逐分对上】，
//    对不上的后果是"页面写 ¥399、实际扣 ¥99"这种事故（2026-08-10 开收款前正是踩在这上面）。
//    ⚠️ 改任一在售商品的价格 = 页面(miniprogram/utils/products.js) + 本文件 两处一起改。
//
//
// / figurine 五个 SKU（＝页面上四件商品，帽子按款式分两个 SKU）leadOnly:false。
//    整条手办路线先停（3D 打印暂不做）。这是【钱的闸】：纯后端、对已发布的旧版小程序也立刻生效
//    （旧版还摆着这三张卡，点下单会被 assertPayableProduct 400 拒掉、一分钱不收）。SKU 不删——老订单靠它反查商品名。
//    以后要重开：这里改回 false ＋ 前端 utils/products.js 去掉 salesStopped ＋ 商店页把卡加回来，三处一起。
// 其余全部保持 leadOnly:true —— 那些是早期内测留下的、页面上已经不卖的老 SKU，留着只为老订单能反查
// 商品名，绝不能再收款。
export const PRODUCTS = {
  // ── 在售（真实收款）──────────────────────────────────────────────
  'nfc-silicone': {
    id: 'nfc-silicone',
    // SKU id 沿用历史值，避免老订单失去反查；用户看到的商品已更新为金属实物款。
    name: '宠物身份牌',
    priceCents: 2900,   // ＝页面 ¥29
    priceLabel: '¥29',
    // 🧾 2026-08-19：名片牌**不是定制品**，改成标准品全款直购（其余三样仍走预约金）。
    //    牌面对所有人长得一样，背面二维码由系统自动生成——**没有任何款式要跟用户确认**，
    //    不需要出效果图、不需要预约金、不需要付两次钱。硬套预约金流程只是白白多一道手续、压转化。
    //    ⚠️ 但收货地址仍然不在小程序内收（线上库在境外，见 DEPOSIT_ORDER_FLOW_2026-08-18.md §1），
    //       付完款引导用户加客服微信给地址。所以这里没有 depositCents，payType 是 full。
    payType: 'full',
    leadOnly: false,
  },
  'nfc-silicone-2': {
    id: 'nfc-silicone-2',
    name: '宠物身份牌 · 2 只装',
    priceCents: 3900,   // ＝页面 ¥39
    priceLabel: '¥39',
    payType: 'full',
    leadOnly: false,
  },
  'nfc-silicone-3': {
    id: 'nfc-silicone-3',
    name: '宠物身份牌 · 3 只装',
    priceCents: 4900,   // ＝页面 ¥49
    priceLabel: '¥49',
    payType: 'full',
    leadOnly: false,
  },
  keychain: {
    id: 'keychain',
    name: '宠物肖像钥匙扣',
    priceCents: 2990,   // ＝页面 ¥29.9
    priceLabel: '¥29.9',
    payType: 'deposit',
    depositCents: 990, // 用户在小程序里实付的就是这个数（预约金），尾款 ¥20 由客服在微信里收
    leadOnly: true,
  },
  'cap-avatar': {
    id: 'cap-avatar',
    name: '宠物刺绣鸭舌帽（头像款）',
    priceCents: 16900,  // ＝页面 ¥169
    priceLabel: '¥169',
    payType: 'deposit',
    depositCents: 2990, // 用户在小程序里实付的就是这个数（预约金），尾款 ¥139.1 由客服在微信里收
    leadOnly: true,
  },
  'cap-name': {
    id: 'cap-name',
    name: '宠物刺绣鸭舌帽（名字款）',
    priceCents: 19900,  // ＝页面 ¥199
    priceLabel: '¥199',
    payType: 'deposit',
    depositCents: 2990, // 用户在小程序里实付的就是这个数（预约金），尾款 ¥169.1 由客服在微信里收
    leadOnly: true,
  },
  figurine: {
    id: 'figurine',
    // 预约金模式（2026-08-18 起）：小程序里实付 ¥99 预约金，尾款 ¥300 由客服在微信里收。
    //   ⚠️ 这里原本留着 08-10 那版注释（「改成门市全款 ¥399、payType 改 full」）——那个方案 08-18 又被
    //      预约金模式取代，注释一直没跟上，跟下面真在跑的代码正好说反（2026-09-13 核：代码早就是 deposit + 9900）。
    //   🔴 depositCents 必须与前端 miniprogram/utils/products.js 的 depositFen 逐分相等，否则付不了或扣错钱。
    name: '宠物 3D 树脂彩色手办',
    priceCents: 39900,  // ＝页面 ¥399
    priceLabel: '¥399',
    payType: 'deposit',
    depositCents: 9900, // 用户在小程序里实付的就是这个数（预约金），尾款 ¥300 由客服在微信里收
    leadOnly: true,
  },
  // ── 老 SKU（页面已不卖，只为老订单反查商品名，永远 leadOnly）────────
  'nfc-tag': {
    id: 'nfc-tag',
    name: 'NFC 宠物社交牌',
    priceCents: 3990,
    priceLabel: '¥39.9',
    payType: 'full',
    leadOnly: true,
  },
  'nfc-card': {
    id: 'nfc-card',
    name: 'NFC 手机贴 / 小卡',
    priceCents: 2990,
    priceLabel: '¥29.9',
    payType: 'full',
    leadOnly: true,
  },
  'sticker-pack': {
    id: 'sticker-pack',
    name: '宠物人格贴纸包',
    priceCents: 3900,
    priceLabel: '¥39',
    payType: 'full',
    leadOnly: true,
  },
  'nfc-phone': {
    id: 'nfc-phone',
    name: 'NFC 手机贴版',
    priceCents: 2990,
    priceLabel: '¥29.9',
    payType: 'full',
    leadOnly: true,
  },
  'nfc-collar': {
    id: 'nfc-collar',
    name: '二维码吊牌版',
    priceCents: 3990,
    priceLabel: '¥39.9',
    payType: 'full',
    leadOnly: true,
  },
  'nfc-combo': {
    id: 'nfc-combo',
    name: 'NFC 组合版',
    priceCents: 5990,
    priceLabel: '¥59.9',
    payType: 'full',
    leadOnly: true,
  },
  jewelry: {
    id: 'jewelry',
    name: '宠物珠宝',
    priceCents: 15900,
    priceLabel: '¥159 起',
    payType: 'deposit',
    leadOnly: true, // M0 §1.5-11：jewelry 类目违规风险，内测一律 leadOnly（不真实收款）
  },
  coaster: {
    id: 'coaster',
    name: '宠物刺绣杯垫',
    priceCents: 9900,
    priceLabel: '¥99',
    payType: 'full',
    leadOnly: true,
  },
  'cookie-mold': {
    id: 'cookie-mold',
    name: '宠物饼干模具',
    priceCents: 0,
    priceLabel: '待定价',
    payType: 'lead',
    leadOnly: true,
  },
};

export function getProduct(skuId) {
  return PRODUCTS[skuId] || null;
}

export function assertPayableProduct(skuId) {
  const product = getProduct(skuId);
  if (!product || product.leadOnly) {
    const err = new Error('Invalid or non-payable product');
    err.status = 400;
    throw err;
  }
  return product;
}
