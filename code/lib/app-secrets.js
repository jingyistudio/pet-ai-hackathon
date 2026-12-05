// 全仓「服务端密钥」的唯一取值口。
//
// 为什么要单独一份（2026-08-09 · 体检 P0-3 的根治）：
//   原先 lib/auth.js、lib/private-media.js、lib/claim-code.js 各自写
//   `process.env.JWT_SECRET || 'moodmold-dev-secret-change-me'`。
//   本仓是 PUBLIC —— 这个兜底常量对全网可见，等于「线上没配密钥 = 任何人可给任意
//   一度直接贴过一串真 JWT_SECRET（2026-06-16 ~ 2026-08-09），两件事叠在一起 = 配不配
//   都漏。
//
// 规则（别再破例）：
//   1. 生产环境（NODE_ENV=production）**只认环境变量**，一个写死的串都不回落。
//   2. 没配就「关掉这条通道」——抛 503 或降级返回空，绝不放行。fail closed，不 fail open。
//   3. 本机开发才给固定的假密钥，名字里带 not-for-production，方便一眼认出来。
//   4. 真密钥永远不进仓库（含文档、注释、示例）。文档里只写「怎么生成」。

const DEV_ONLY_SECRET = 'moodmold-dev-secret-not-for-production';

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

// 按优先级取第一个非空环境变量。
function pickEnv(names) {
  for (const name of names) {
    const v = process.env[name];
    if (v && String(v).trim()) return String(v).trim();
  }
  return null;
}

function missing(varName, purpose) {
  const err = new Error(`${varName} 未配置：生产环境拒绝回落到公开默认串（${purpose}）`);
  err.status = 503;
  err.code = 'SECRET_NOT_CONFIGURED';
  return err;
}

// 会话签名密钥（Bearer JWT 的签发/验签）。
//   soft:true → 没配时返回 null 由调用方自行降级（用于「验签失败就当没带令牌」这类路径）。
export function sessionSecret({ soft = false } = {}) {
  const v = pickEnv(['JWT_SECRET', 'VERCEL_OIDC_TOKEN']);
  if (v) return v;
  if (!isProduction()) return DEV_ONLY_SECRET;
  if (soft) return null;
  throw missing('JWT_SECRET', '会话令牌签发/验签');
}

// 私密图片代理 URL 的 HMAC 密钥。没配时一律返回 null——
// 调用方要做的是「不给出链接 / 不认这个链接」，而不是拿公开常量去签。
export function privateMediaSecret() {
  return sessionSecret({ soft: true });
}

// 领取码检索指纹的密钥。专用变量优先，回落到会话密钥（同一环境内保持一致即可）。
// ⚠️ 一旦领取卡印出去，这个值就不能再改（改了所有已印的卡全部对不上）。
export function claimCodeSecret() {
  const v = pickEnv(['CLAIM_CODE_SECRET', 'JWT_SECRET']);
  if (v) return v;
  if (!isProduction()) return DEV_ONLY_SECRET;
  throw missing('CLAIM_CODE_SECRET', '领取码检索指纹');
}
