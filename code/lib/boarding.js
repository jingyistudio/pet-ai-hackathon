// lib/boarding.js — 寄养交接卡「限时链接/二维码」token（冷启动 §C）。
//   主人生成一张给寄养店只读看的交接卡：token 限时(默认 14 天)+可撤销，绝不做永久公开链接。
//   token 是短随机串（base62，≤32 字符），可直接当小程序码 scene（见 api/pet/qrcode.js purpose=boarding）。
import crypto from 'crypto';
import { sql } from './db.js';
import { decryptToken, encryptToken, tokenDigest } from './secret-token.js';

// 而卡在有效期内对任何拿到链接的人都开着、且带主人电话——默认值就是那段裸奔期的长度。
// 要长的人会自己点 14/30 的 chip；默认值该服务多数人的真实时长，不是最长的那种情况。
const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;
const MIN_DAYS = 1;

// base62 随机 token（32 字符约 190 bit；只用 scene 允许的字符）。
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function genToken(len = 32) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % 62];
  return out;
}

export function boardingTokenKey(token) {
  return tokenDigest(token);
}

function hydrateToken(row) {
  if (!row) return null;
  const token = row.token_ciphertext ? decryptToken(row.token_ciphertext) : String(row.token || '');
  return {
    token,
    tokenKey: row.token_hash || row.token,
    petId: row.pet_id,
    ownerId: row.owner_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

// Legacy rows used the public token as the primary key. Upgrade them lazily, so old
// QR codes continue working while future database backups no longer contain raw links.
async function upgradeLegacyToken(row) {
  if (!row || row.token_hash || row.token_ciphertext) return hydrateToken(row);
  const raw = String(row.token || '');
  if (!raw) return null;
  const key = boardingTokenKey(raw);
  const cipher = encryptToken(raw);
  await sql`
    INSERT INTO boarding_tokens (token, token_hash, token_ciphertext, pet_id, owner_id, status, expires_at, created_at)
    VALUES (${key}, ${key}, ${cipher}, ${row.pet_id}, ${row.owner_id}::uuid, ${row.status}, ${row.expires_at}, ${row.created_at})
    ON CONFLICT (token) DO NOTHING
  `;
  // Watchers are references only. Move them before deleting the old parent row; a
  // missing lazy-created watchers table is harmless for legacy cards with no watcher.
  try {
    await sql`
      DELETE FROM boarding_watchers old_row
      WHERE old_row.token = ${raw}
        AND EXISTS (
          SELECT 1 FROM boarding_watchers new_row
          WHERE new_row.watcher_id = old_row.watcher_id AND new_row.token = ${key}
        )
    `;
    await sql`UPDATE boarding_watchers SET token = ${key} WHERE token = ${raw}`;
  } catch (e) { /* table is created only after someone uses “我帮看的” */ }
  await sql`DELETE FROM boarding_tokens WHERE token = ${raw} AND token_hash IS NULL`;
  return { token: raw, tokenKey: key, petId: row.pet_id, ownerId: row.owner_id, expiresAt: row.expires_at, createdAt: row.created_at };
}

export function clampDays(days) {
  const n = parseInt(days, 10);
  if (!Number.isFinite(n)) return DEFAULT_DAYS;
  return Math.max(MIN_DAYS, Math.min(MAX_DAYS, n));
}

// 该宠物当前有效(active 且未过期)的交接 token（最新一条）。
export async function getActiveBoardingToken(petId, ownerId) {
  const { rows } = await sql`
    SELECT token, token_hash, token_ciphertext, pet_id, owner_id, status, expires_at, created_at FROM boarding_tokens
    WHERE pet_id = ${petId} AND owner_id = ${ownerId}::uuid
      AND status = 'active' AND expires_at > now()
    ORDER BY (token_hash IS NOT NULL) DESC, created_at DESC LIMIT 1
  `;
  const r = rows[0];
  return r ? upgradeLegacyToken(r) : null;
}

// 生成/复用交接 token：已有有效 token 直接复用（保持二维码稳定），否则新建。
// 返回 { token, expiresAt, created }（created=true 表示本次新建，用于埋点区分）。
export async function createOrReuseBoardingToken(petId, ownerId, days) {
  const existing = await getActiveBoardingToken(petId, ownerId);
  if (existing) return { token: existing.token, expiresAt: existing.expiresAt, created: false };

  const d = clampDays(days);
  // 生成唯一 token（PK 冲突极不可能，仍重试几次兜底）。
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = genToken();
    const key = boardingTokenKey(token);
    try {
      const { rows } = await sql`
        INSERT INTO boarding_tokens (token, token_hash, token_ciphertext, pet_id, owner_id, status, expires_at)
        VALUES (${key}, ${key}, ${encryptToken(token)}, ${petId}, ${ownerId}::uuid, 'active', now() + make_interval(days => ${d}::int))
        RETURNING token, token_hash, token_ciphertext, pet_id, owner_id, expires_at, created_at
      `;
      const created = hydrateToken(rows[0]);
      return Object.assign(created, { created: true });
    } catch (e) {
      if (attempt === 4) throw e; // 连续冲突极不可能，兜底抛出
    }
  }
}

// 作废该宠物所有有效交接 token（主人一键失效）。返回作废条数。
export async function revokeBoardingTokens(petId, ownerId) {
  const { rows } = await sql`
    UPDATE boarding_tokens SET status = 'revoked'
    WHERE pet_id = ${petId} AND owner_id = ${ownerId}::uuid AND status = 'active'
    RETURNING token
  `;
  return rows.length;
}

// 校验交接 token（店家打开时）：仅 active 且未过期才有效。返回 { petId, ownerId, expiresAt, createdAt, tokenKey } 或 null。
//   createdAt（2026-09-15 · 照护卡「记一笔」）：卡上只给看「这张卡生效以来」的照看记录，换新卡后旧卡那几天的不再给新拿卡的人看。
export async function resolveBoardingToken(token) {
  if (!token) return null;
  const raw = String(token);
  const key = boardingTokenKey(raw);
  const { rows } = await sql`
    SELECT token, token_hash, token_ciphertext, pet_id, owner_id, status, expires_at, created_at FROM boarding_tokens
    WHERE (token_hash = ${key} OR (token = ${raw} AND token_hash IS NULL))
      AND status = 'active' AND expires_at > now()
    LIMIT 1
  `;
  const r = rows[0];
  if (!r) return null;
  const hydrated = await upgradeLegacyToken(r);
  return hydrated ? { petId: hydrated.petId, ownerId: hydrated.ownerId, expiresAt: hydrated.expiresAt, createdAt: hydrated.createdAt, tokenKey: hydrated.tokenKey } : null;
}
