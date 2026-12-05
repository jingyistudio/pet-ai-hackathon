// lib/source-gate.js — 来源闸：只有「真的经微信网关进来」的请求，才认 x-wx-openid 这个身份头。
//
// 🔴 为什么要有它（PRODUCT_AUDIT_2026-08-07 P0-2，2026-08-27 从外网实测复现）：
//   后端判断「你是谁」的唯一依据就是 HTTP 头 `x-wx-openid`，零校验；而容器有公网入口
//   （私图代理、支付回调、m.example.com/t/ 短链都要它，关不掉）。实测：
//       curl -H 'x-wx-openid: 随便编一个' <公网域名>/api/me   → HTTP 200，当场建号 + 领全部免费额度
//   后果三层：① 无限刷免费额度、烧火山出图账单 ② 拿到某人 openid 就能读他全部私密日记 /
//   手机号 / 急诊联系人、以他名义发帖、注销他的号 ③ lib/admin-auth.js 的管理员判定也挂在
//   同一个头上——退款 / 发货 / tag-mint / 审核后台全都只隔着它。
//
// 🔑 抓手：`x-wx-cloudbase-access-token` 等 x-wx-* 头由**平台在 callContainer 链路上注入**
//   （lib/wx-cloudcall.js:23、api/pet/qrcode.js:157 都在读它做云调用，是实证）。从公网直接打
//   过来的请求不会自带这些。注意：攻击者当然也能手写这些头——所以这道闸挡的是「拿 curl 就能
//   干」的这一层，真正的终局是关掉公网访问或校验 token 有效性（见文件末「还没做的」）。
//
// 📐 分档（env `SOURCE_GATE`，默认 `enforce`）：
//   · off        —— 完全不管（回到 2026-08-27 之前的行为）。只在排障时用。
//   · observe    —— 不拦任何请求，只统计「带没带网关标记」，给我们判断能不能上满档。
//   · strict-new —— 没有网关标记的请求：老用户照常放行，但**不许凭空建新号**。
//                   （2026-08-27 14:00 曾作为默认跑了一小时，用来先堵刷号；已被 enforce 取代。）
//                   这一档挡掉「无限刷号烧账单」，且**不可能把任何现有用户踢下线**，所以可以
//                   直接默认打开、不用先观察。
//   · enforce    —— **默认（2026-08-27 起）**。满档：没有 x-wx-source 就完全不认 x-wx-openid（等同未登录）。
//                   seenTrusted=['x-wx-source'] —— 真实小程序流量确实带这个头，所以满档不会误伤。
//                   ⚠️ 上这档前必须先确认真实小程序流量确实带标记（看 /healthz 的 gate.withMarkers
//                   有没有在涨），否则会把所有用户一起踢下线。
//
// 管理员那条路（lib/admin-auth.js）除 off/observe 外一律要求带网关标记——管理口令
// X-Admin-Key 不受影响，仍可从网页后台用。

// 🔬 2026-08-27 逐个头实测（从公网 curl，用 /healthz 的 gate 统计当探针）——**别照直觉猜**：
//   平台的公网入口**只过滤 `x-wx-source` 这一个头**，其余 x-wx-* 我伪造什么它就原样透传什么。
//     · 伪造 `x-wx-appid: forged`  → HTTP 200，当场建号  ← 用它当凭据＝闸等于没关
//     · 伪造 `x-wx-source: wxapp`  → HTTP 401，服务端根本没收到这个头
//     · 大写 / 混合大小写 / 随便的值 / 空值 / 发两遍 —— 五种变形全部 401，都进不来
//   所以**能当凭据的只有 `x-wx-source` 一个**。我第一版把九个头全认了，实测才发现那样一伪造就穿，
//   已收窄。以后要往 TRUSTED 里加头，必须先照上面的方法实测"公网伪造得进来吗"，别看名字像就加。
const TRUSTED_MARKERS = ['x-wx-source'];

// 这些**不作数**，只用来观察真实流量长什么样（公网可伪造，不能当凭据）。
const OBSERVED_MARKERS = [
  'x-wx-cloudbase-access-token',
  'x-wx-cloudbase-accesstoken',
  'x-wx-unionid',
  'x-wx-appid',
  'x-wx-env',
  'x-wx-from-appid',
  'x-wx-from-openid',
  'x-wx-service',
];

function present(req, names) {
  const h = (req && req.headers) || {};
  return names.filter((n) => typeof h[n] === 'string' && h[n].trim() !== '');
}

const VALID_MODES = new Set(['off', 'observe', 'strict-new', 'enforce']);

export function gateMode() {
  const raw = String(process.env.SOURCE_GATE || '').trim().toLowerCase();
  return VALID_MODES.has(raw) ? raw : 'enforce';
}

// 这次请求带了哪些**作数的**网关标记（只回头的名字，绝不回值）。
export function gatewayMarkers(req) {
  return present(req, TRUSTED_MARKERS);
}

export function hasGatewayMarker(req) {
  return gatewayMarkers(req).length > 0;
}

// 「看起来像网关流量」：带着平台会注入的身份头，或其它任一 x-wx-* 头（不管真假）。
// ⚠️ 只用来**观察**——这些头公网都能伪造，绝不能拿来放行。给 public-surface 的误伤探针用：
//   真小程序请求就算哪天丢了 x-wx-source，也还会带着 x-wx-openid / x-wx-appid 这一串；扫描器一个都不带。
export function looksLikeGatewayTraffic(req) {
  const h = (req && req.headers) || {};
  const hasOpenid = typeof h['x-wx-openid'] === 'string' && h['x-wx-openid'].trim() !== '';
  return hasOpenid || present(req, OBSERVED_MARKERS).length > 0;
}

// 内存里的观察计数（单实例够用；重启清零，本来就只是给人看的判断依据）。
// 只存计数和**头的名字**，不存 openid、不存值 —— /healthz 是公开的。
const tally = { withMarkers: 0, withoutMarkers: 0, seenTrusted: {}, seenOther: {}, blockedNewAccount: 0, blockedIdentity: 0, openidNoSource: 0 };

export function observe(req) {
  const trusted = present(req, TRUSTED_MARKERS);
  // 🔎 满档误伤探针：带了身份头、却没带那个作数的标记 —— 满档下**正是这批会被新挡掉**。
  //   真实小程序流量里这个数应当恒为 0（网关注入 openid 时必定同时注入 x-wx-source）。
  //   它要是开始涨，且涨的不是我们自己打的 curl，就说明满档误伤了真实用户 → 立刻改回 strict-new。
  const h = (req && req.headers) || {};
  const hasOpenid = typeof h['x-wx-openid'] === 'string' && h['x-wx-openid'].trim() !== '';
  if (hasOpenid && !trusted.length) tally.openidNoSource += 1;
  for (const m of present(req, OBSERVED_MARKERS)) tally.seenOther[m] = (tally.seenOther[m] || 0) + 1;
  if (trusted.length) {
    tally.withMarkers += 1;
    for (const m of trusted) tally.seenTrusted[m] = (tally.seenTrusted[m] || 0) + 1;
  } else {
    tally.withoutMarkers += 1;
  }
  return trusted;
}

export function noteBlocked(kind) {
  if (kind === 'new-account') tally.blockedNewAccount += 1;
  else tally.blockedIdentity += 1;
}

// 给 /healthz 用：一眼看出闸在哪档、真实流量到底带不带那个作数的标记。
// withMarkers 一直是 0 = 还不能上满档（上了会把所有人踢下线）。
export function gateStats() {
  return {
    mode: gateMode(),
    withMarkers: tally.withMarkers,
    withoutMarkers: tally.withoutMarkers,
    seenTrusted: Object.keys(tally.seenTrusted).sort(),
    seenOther: Object.keys(tally.seenOther).sort(),
    blockedNewAccount: tally.blockedNewAccount,
    blockedIdentity: tally.blockedIdentity,
    openidNoSource: tally.openidNoSource, // 满档误伤探针：真实流量下应恒为 0（非 0 且不是我们自己打的 → 改回 strict-new）
  };
}

// openid 形状兜底：微信 openid = 28 位 [A-Za-z0-9_-]，实践中以 'o' 开头。
// 这里只做**明显不合法**的过滤（字符集 / 长度），不强求以 o 开头——万一哪天平台改了，
// 不至于把真实用户一起挡掉。它挡不住有心人，只是省掉一整类随手乱填。
export function looksLikeOpenid(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(v);
}

// 终局进度（2026-08-27）：
//   ✅ ① 「让公网打不到该保护的路径」——已由 lib/public-surface.js 在**应用层**做到：
//        白名单之外的路径从公网一律 403。原计划的「拆第二个服务 + 关控制台公网访问开关」
//        是**网络层**做法，效果相同但要开服务/重绑域名/动控制台，暂不做；本文件不妨碍将来那么做。
//   🔲 ② 真去校验 x-wx-cloudbase-access-token 的有效性（拿它调一次微信 OpenAPI，按 token 缓存）。
//        目前这道闸认的是 `x-wx-source` 的**存在性**——它之所以够用，是因为实测公网入口会把
//        这个头过滤掉（伪造不进来）；一旦哪天平台改了这个行为，这道闸就会失效。
//        真要不依赖平台行为，就得校验 token 本身。⚠️ 设计时要想好微信侧不可达时怎么降级，
//        别把所有人锁在门外。
