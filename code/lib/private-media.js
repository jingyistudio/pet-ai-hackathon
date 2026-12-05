// 私密图片「后端代理鉴权流式」(DEBUG_PRIVATE_PHOTO §5 B2 推荐方案)——不依赖 COS 预签名。
//   背景：云托管自带对象存储的【临时令牌】下，COS getObjectUrl(Sign:true) 预签名不可靠(签不出/返回空)，
//         导致私密日记照片时间轴一直显示便签占位。改用我们自己签的短时 token + 后端流式返回，彻底绕开预签名。
//   展示侧：privateMediaUrl(key) → 用服务端密钥对 key+过期时间做 HMAC，拼成
//         <容器公网域名>/api/media/upload?p=<key>&e=<exp>&s=<sig>。小程序 <image> 按 https 直接加载它
//         (<image> 不受 downloadFile 合法域名限制) → 命中 api/media/upload 的 GET 私图分支。
//   服务侧：verifyPrivateMediaToken 校验 HMAC + 未过期 + key 仅限 pets/ 前缀 → storage.get(key) 读私有对象流式返回。
//   🔴 隐私红线不破：私密对象在 COS 仍是私有 ACL、无公网直链；仅"持有效短时 token 的 URL"能在有效期内读到，
//      与签名 URL 同等安全模型(bearer)，且 token 只在已鉴权的 GET /api/logs(requireOwnPet) 内下发。
import crypto from 'node:crypto';
import { privateMediaSecret } from './app-secrets.js';

// 生产漏配密钥时返回 null（曾经是回落到公开常量 'moodmold-dev-secret-change-me'，
// 而本仓 PUBLIC = 任何人都能自己签一条私图代理 URL 读别人的私密照片。体检 P0-3）。
const SECRET = () => privateMediaSecret();
// 容器公网域名(小程序 <image> 走 https 直接加载，非 callContainer)。可用环境变量覆盖；默认=本服务已知稳定域名。
const PUBLIC_BASE = () => (process.env.CONTAINER_PUBLIC_BASE
  || 'https://your-service.example.com').replace(/\/$/, '');

// 密钥缺失 → 返回 ''，由调用方降级（不给链接 / 不认链接），绝不用兜底串签。
function sign(key, exp) {
  const secret = SECRET();
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update(key + '|' + exp).digest('hex').slice(0, 32);
}

// 给一个私域 COS key 生成一条短时可读的代理 URL(默认 2 小时)。非字符串/空 → 返回空串。
export function privateMediaUrl(key, { ttlMs = 7200000 } = {}) {
  if (!key || typeof key !== 'string') return '';
  const exp = Date.now() + ttlMs;
  const sig = sign(key, exp);
  if (!sig) return ''; // 密钥没配 → 不给链接（前端照旧显示占位），别发一条签不出名的 URL 出去
  return `${PUBLIC_BASE()}/api/media/upload?p=${encodeURIComponent(key)}&e=${exp}&s=${sig}`;
}

// 校验代理 URL 的 token。返回合法 key，或 ''(无效/过期/越权前缀)。定长比较防时序侧信道。
export function verifyPrivateMediaToken(q) {
  const key = String((q && q.p) || '');
  const exp = parseInt((q && q.e), 10) || 0;
  const sig = String((q && q.s) || '');
  if (!key || !exp || Date.now() > exp) return '';
  if (key.includes('..') || !/^pets\/[^/]+\//.test(key)) return ''; // 仅允许 pets/<petId>/ 下的私域对象
  const expect = sign(key, exp);
  // ⚠️ expect 为空(密钥没配)时若不先挡住，下面的定长比较会 0===0 通过 = 空签名放行任意 key。
  if (!expect || !sig) return '';
  if (sig.length !== expect.length) return '';
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expect.charCodeAt(i);
  return diff === 0 ? key : '';
}

export function mimeForKey(key) {
  const k = String(key).toLowerCase();
  if (k.endsWith('.png')) return 'image/png';
  if (k.endsWith('.webp')) return 'image/webp';
  if (k.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}
