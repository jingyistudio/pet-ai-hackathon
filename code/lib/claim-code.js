//
// 格式：MM-XXXX-XX（如 MM-7K9Q-2F），6 个有效字符，字符集 31 个，约 8.87 亿组合。
//
// 🔑 为什么一个码要存两列：
//   所有领取卡印的是【同一个通用二维码】，所以系统扫完并不知道是哪张卡，
//   只能靠主人输入的码去反查。而加盐哈希每行盐不同、【无法反查】。
//   → code_lookup = HMAC(归一后的码, 服务器密钥)：确定性、可建唯一索引、可直接查到行；
//      带密钥所以即使被拖库也算不出原码。
//   → code_hash   = 加盐 SHA-256：最终校验，纵深防御。
//
// ⚠️ 这推翻了 2026-07-28 早些时候记录的「不给口令加唯一约束：PIN 以 token 为作用域」——
//    那条只在「每张卡有自己的二维码」的旧模型下成立，通用码下必须作废。
import crypto from 'node:crypto';
import { hashCode } from './codes.js';
import { claimCodeSecret } from './app-secrets.js';

// 去掉易混字符 0/O、1/I/L —— 人照着卡片输入不会错
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const BODY_LEN = 6;          // MM-XXXX-XX 里的 6 个有效字符
const PREFIX = 'MM';

// 生成：CSPRNG。绝不用 Math.random()（lib/codes.js 的 randomCode 就是，别复用）。
// 用拒绝采样避免取模偏置（256 % 31 ≠ 0，直接取模会让前几个字符概率偏高）。
export function generateClaimCode() {
  const chars = [];
  while (chars.length < BODY_LEN) {
    const b = crypto.randomBytes(1)[0];
    const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length; // 248
    if (b >= limit) continue;
    chars.push(ALPHABET[b % ALPHABET.length]);
  }
  const s = chars.join('');
  return `${PREFIX}-${s.slice(0, 4)}-${s.slice(4)}`;
}

// 归一：大小写不敏感、连字符/空格可省。`mm7k9q2f`、`MM-7K9Q-2F`、`mm 7k9q 2f` 都归到同一个值。
// 归一后形态 = 'MM' + 6 个字符（不含连字符），作为 HMAC 与哈希的输入。
export function normalizeClaimCode(input) {
  const raw = String(input || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!raw.startsWith(PREFIX)) return '';
  const body = raw.slice(PREFIX.length);
  if (body.length !== BODY_LEN) return '';
  for (const ch of body) if (!ALPHABET.includes(ch)) return '';
  return PREFIX + body;
}

export function isWellFormedClaimCode(input) {
  return normalizeClaimCode(input) !== '';
}

// 检索指纹。密钥优先用专用变量，回落到已有的 JWT_SECRET，保证同一环境内永远算得一致。
// 生产漏配则抛 503——不再回落到写死的公开常量（本仓 PUBLIC，那等于指纹算法对外公开）。
function lookupSecret() {
  return claimCodeSecret();
}

export function claimCodeLookup(normalized) {
  return crypto.createHmac('sha256', lookupSecret()).update(String(normalized)).digest('hex');
}

// 最终校验用的加盐哈希（复用 lib/codes.js 的 `sha256$salt$hash` 格式，全仓一份实现）
export function hashClaimCode(normalized) {
  return hashCode(String(normalized));
}

// 常数时间比对：codes.js 的 verifyCodeHash 用 === 比十六进制串会提前返回；
// 领取码是印在实体卡上的长期凭据，按更严的标准来。
export async function verifyClaimCode(normalized, stored) {
  if (!normalized || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'sha256') return false;
  const [, saltHex, expectedHex] = parts;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(normalized) + ':' + saltHex));
  const a = Buffer.from(Buffer.from(digest).toString('hex'), 'utf8');
  const b = Buffer.from(expectedHex, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export const CODE_META = { ALPHABET, BODY_LEN, PREFIX, SPACE: Math.pow(ALPHABET.length, BODY_LEN) };
