// lib/market.js — 双市场分流中枢（China 小程序 / Overseas H5）
//
// 业务逻辑两市场共享；供应商 / 运行环境 / 身份按市场切换。
// 原则：
//   ① 不把中国专用逻辑写死——市场相关的供应商选择一律经此中枢解析。
//   ② 海外侧由伙伴在 feature/h5-overseas 实现；本仓库中国线只留接口 + 安全 stub，
//      调用未实现的海外能力会抛 501（market_not_implemented），绝不破坏中国侧。
//   ③ 切换：环境变量 MARKET=china(默认) | overseas。各能力还可被自己的专用 env 覆盖。
//
// 能力矩阵（与 CLAUDE.md「市场分流」一致）：
//                中国市场                海外市场
//   image       Seedream(已备案)        Nano Banana
//   video       Seedance(已备案)        Kling(待伙伴定)
//   payment     微信支付 JSAPI/支付宝    Stripe
//   storage     火山 TOS / 腾讯 COS      Vercel Blob / S3
//   runtime     微信云托管 callContainer Vercel
//   identity    微信 openid             邮箱 / OAuth(待定)

const RAW = (process.env.MARKET || 'china').toLowerCase();
const MARKET = RAW === 'overseas' ? 'overseas' : 'china';

export function activeMarket() { return MARKET; }
export function isChina() { return MARKET === 'china'; }
export function isOverseas() { return MARKET === 'overseas'; }

/** 能力 → 市场默认供应商标识（可被该能力自己的专用 env 覆盖） */
export const PROVIDERS = {
  china: {
    image: 'seedream',     // 已算法备案（火山方舟）
    video: 'seedance',     // 已算法备案（火山方舟）
    validate: 'doubao-vision', // 上传照片识别(是否宠物) — 国产视觉模型（合规）
    payment: 'wechat',     // 微信支付（JSAPI 小程序 / WAP），支付宝备选
    storage: 'cos-cloudrun', // 云托管自带对象存储(腾讯COS·免长期密钥, §3 B4 首选)；可被 STORAGE_PROVIDER 覆盖(cos=永久密钥/local)
    runtime: 'cloudrun',   // 微信云托管 callContainer
    identity: 'wx-openid', // x-wx-openid 主键，不接 code2Session
  },
  overseas: {
    image: 'nano-banana',  // Gemini 2.5 Flash Image（海外可用，国内禁用）
    video: 'kling',        // 可灵（待伙伴定）
    validate: 'gemini',    // 海外用 Gemini Flash（lib/gemini-validate-photo.js）
    payment: 'stripe',
    storage: 'vercel-blob',
    runtime: 'vercel',
    identity: 'email-oauth', // 待定
  },
};

/** 解析当前市场某能力应使用的供应商标识 */
export function providerFor(capability) {
  return PROVIDERS[MARKET]?.[capability] ?? PROVIDERS.china[capability];
}

/** 海外侧未实现能力的统一报错（伙伴在 feature/h5-overseas 填充） */
export function marketNotImplemented(capability) {
  const e = new Error(
    `[market] 能力「${capability}」在 overseas 市场尚未实现——` +
    `由海外线(feature/h5-overseas)伙伴填充；中国线只留接口。`,
  );
  e.status = 501;
  e.code = 'market_not_implemented';
  return e;
}

export default { activeMarket, isChina, isOverseas, providerFor, PROVIDERS, marketNotImplemented };
