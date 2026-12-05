import { SignJWT, jwtVerify } from 'jose';
import { findOrCreateUserByIdentity, getIdentity } from './users.js';
import { gateMode, observe, hasGatewayMarker, noteBlocked, looksLikeOpenid } from './source-gate.js';
import { sessionSecret } from './app-secrets.js';

// 密钥统一从 lib/app-secrets.js 取：生产没配就抛错，绝不回落到写死的公开串。
// （曾经这里是 `|| 'moodmold-dev-secret-change-me'`，而本仓 PUBLIC = 谁都能拿它签令牌
//   冒充任意用户。2026-08-09 体检 P0-3 根治。）
const JWT_SECRET = ({ soft = false } = {}) => {
  const secret = sessionSecret({ soft });
  return secret === null ? null : new TextEncoder().encode(secret);
};

export async function signToken(payload) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('365d')
    .sign(JWT_SECRET());
}

export async function verifyToken(token) {
  // soft：生产漏配时这里拿到 null → 直接判令牌无效，而不是用公开常量去验（那等于放行伪造）。
  const key = JWT_SECRET({ soft: true });
  if (!key) {
    const err = new Error('会话密钥未配置，Bearer 通道已关闭');
    err.status = 503;
    throw err;
  }
  const { payload } = await jwtVerify(token, key);
  return payload;
}

export function getBearerToken(req) {
  const header = req.headers.authorization || req.headers.Authorization || '';
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7);
  }
  return null;
}

// 微信云托管 callContainer 自动注入的用户 openid（China 线身份主键，board 决策 identity='wx-openid'）。
//
// 🔴 2026-08-27 更正：上面这段注释原来写的是「不可被小程序伪造…故信任此头作身份」，**是错的**。
//   容器有公网入口（私图代理 / 支付回调 / m.example.com 短链都要，关不掉），实测从公网
//   `curl -H 'x-wx-openid: 随便编'` 打 /api/me 直接 200 建号。审计 P0-2 复现成功。
//   现在这个头必须过 lib/source-gate.js 的来源闸才作数——本函数只负责「读出来 + 形状兜底」，
//   要不要认由 resolveUser 决定（闸在那里，因为只有那里知道是不是要凭空建号）。
export function getWxOpenid(req) {
  const v = req.headers['x-wx-openid'] || req.headers['X-WX-OPENID'];
  const openid = typeof v === 'string' && v.trim() ? v.trim() : null;
  if (!openid) return null;
  // 明显不合法的直接丢（字符集/长度）——省掉一整类随手乱填，也顺手挡住脚本乱撞。
  if (!looksLikeOpenid(openid)) return null;
  // 满档(enforce)：没有网关标记就当这个头不存在。放在这里而不是只放在 resolveUser，是因为
  // 还有一批调用方直接拿 getWxOpenid 当身份用（lib/payments.js、api/beta/redeem.js、
  // api/pet/voice-chat.js、api/pet/boarding-assistant.js…），放这儿才是一次全覆盖。
  // ⚠️ 统计必须放在拦截【之前】：满档下这里就 return null 了，resolveUser 里那行 observe()
  //   根本跑不到 —— 「带了身份却没带戳」的误伤探针会永远是 0，等于安全网是坏的。
  //   （2026-08-27 上满档后当场发现：挡下 4 个身份、探针却显示 0。）
  const markers = observe(req);
  if (gateMode() === 'enforce' && !markers.length) {
    noteBlocked('identity');
    return null;
  }
  return openid;
}

// 统一解析当前用户：先 Bearer JWT（兼容历史/H5），再 x-wx-openid（云托管小程序）。
// 返回 { userId, openid? }；都没有则返回 null（由调用方决定 401 还是匿名降级）。
export async function resolveUser(req) {
  const token = getBearerToken(req);
  if (token) {
    try {
      const payload = await verifyToken(token);
      if (payload && payload.userId) return payload; // 含 userId 等声明
    } catch (e) { /* 令牌无效 → 继续尝试 openid */ }
  }
  const openid = getWxOpenid(req);
  if (openid) {
    const mode = gateMode();
    // 统计已经在 getWxOpenid 里做过了，这里只读结果，别再 observe 一次（会重复计数）。
    const fromGateway = hasGatewayMarker(req);

    if (!fromGateway && mode === 'enforce') {
      // 兜底：满档下 getWxOpenid 已经返回 null 了，正常走不到这里。留着以防将来有人绕开那层。
      noteBlocked('identity');
      return null;
    }

    if (!fromGateway && mode === 'strict-new') {
      // 默认档：老用户照常放行，但**不许凭空建新号**——挡掉「换个字符串就白嫖一份免费额度」。
      // 这一档绝不会把任何现有用户踢下线，所以可以直接默认开着。
      const identity = await getIdentity('wx-openid', openid);
      if (!identity) {
        noteBlocked('new-account');
        return null;
      }
      return { userId: identity.userId, openid };   // ⚠️ getIdentity 回的是 userId(驼峰)，不是 user_id
    }

    const userId = await findOrCreateUserByIdentity('wx-openid', openid, { verified: true });
    return { userId, openid };
  }
  return null;
}

export async function requireAuth(req) {
  const user = await resolveUser(req);
  if (!user || !user.userId) {
    const err = new Error('Unauthorized');
    err.status = 401;
    throw err;
  }
  return user;
}

// 可选鉴权：有就返回用户，没有返回 null（绝不抛错）——用于「登录则记名、匿名也能用」的端点。
export async function optionalAuth(req) {
  try { return await resolveUser(req); } catch (e) { return null; }
}
