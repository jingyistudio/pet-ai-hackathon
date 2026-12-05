import { sql } from './db.js';

const RESEND_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const TTL_MINUTES = 10;

function randomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// export：领取码(lib/claim-code.js)复用同一套加盐哈希格式，全仓只保留一份实现。
// ⚠️ 上面的 randomCode() 用的是 Math.random()，【不是密码学安全随机】——只够邮箱验证码这种
//    "只发给本人、10 分钟过期" 的场景。任何印在实体卡上的口令必须用 crypto.randomInt，别复用它。
export async function hashCode(code) {
  const salt = crypto.getRandomValues(new Uint8Array(8));
  const saltHex = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');
  const data = new TextEncoder().encode(code + ':' + saltHex);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hash = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  return `sha256$${saltHex}$${hash}`;
}

export async function verifyCodeHash(code, stored) {
  if (!stored || !stored.startsWith('sha256$')) return false;
  const [, saltHex, expected] = stored.split('$');
  const data = new TextEncoder().encode(code + ':' + saltHex);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hash = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  return hash === expected;
}

export function normalizeEmail(email) {
  return (email || '').trim().toLowerCase();
}

export function validateEmail(email) {
  const normalized = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    const err = new Error('Invalid email address');
    err.status = 400;
    throw err;
  }
  return normalized;
}

export async function issueCode(email, purpose) {
  const normalized = validateEmail(email);
  if (!['verify', 'reset'].includes(purpose)) {
    const err = new Error('Invalid purpose');
    err.status = 400;
    throw err;
  }

  const { rows: recent } = await sql`
    SELECT created_at FROM auth_codes
    WHERE email = ${normalized} AND purpose = ${purpose}
    ORDER BY created_at DESC LIMIT 1
  `;
  if (recent.length) {
    const elapsed = (Date.now() - new Date(recent[0].created_at).getTime()) / 1000;
    if (elapsed < RESEND_SECONDS) {
      const err = new Error('Please wait before requesting another code');
      err.status = 429;
      throw err;
    }
  }

  const code = randomCode();
  const codeHash = await hashCode(code);
  const expiresAt = new Date(Date.now() + TTL_MINUTES * 60 * 1000).toISOString();

  await sql`DELETE FROM auth_codes WHERE email = ${normalized} AND purpose = ${purpose}`;
  await sql`
    INSERT INTO auth_codes (email, code_hash, purpose, expires_at)
    VALUES (${normalized}, ${codeHash}, ${purpose}, ${expiresAt})
  `;

  return { code, email: normalized };
}

export async function consumeCode(email, code, purpose) {
  const normalized = validateEmail(email);
  const { rows } = await sql`
    SELECT id, code_hash, expires_at, attempts FROM auth_codes
    WHERE email = ${normalized} AND purpose = ${purpose}
    ORDER BY created_at DESC LIMIT 1
  `;

  if (!rows.length) {
    const err = new Error('Invalid or expired code');
    err.status = 400;
    throw err;
  }

  const row = rows[0];
  if (new Date(row.expires_at) < new Date()) {
    await sql`DELETE FROM auth_codes WHERE id = ${row.id}`;
    const err = new Error('Invalid or expired code');
    err.status = 400;
    throw err;
  }

  if (row.attempts >= MAX_ATTEMPTS) {
    await sql`DELETE FROM auth_codes WHERE id = ${row.id}`;
    const err = new Error('Too many attempts. Request a new code.');
    err.status = 429;
    throw err;
  }

  const ok = await verifyCodeHash(code, row.code_hash);
  if (!ok) {
    await sql`UPDATE auth_codes SET attempts = attempts + 1 WHERE id = ${row.id}`;
    const err = new Error('Invalid or expired code');
    err.status = 400;
    throw err;
  }

  await sql`DELETE FROM auth_codes WHERE id = ${row.id}`;
  return normalized;
}
