// lib/callback-phone.js —— 「新功能先问你」：用户自愿留下的回访手机号（2026-10-20 · 1.4.2 B）。
//
//   「愿意的话留个电话，我们做新功能会先问你」。
//   不用微信一键授权手机号（getPhoneNumber，按次收费），也不发短信验证码（同样要钱）——**用户自己填**，这里只做格式校验后存下。
//   所以后台不再找微信换号，也不用在云托管放行换号那条路径。
//
// 规矩（每条都有原因）：
//   ① 先查同意、再存：没有当前这一版的单独同意（lib/consent.js KIND_CALLBACK）→ 428，什么都不存。
//   ③ 限频：同一个人一天最多存 5 次（正常改错号够用，防有人拿接口刷写入）。
//   ④ 号码存在境外库（Neon，美国），只用于回访；用户在同一页一键删；注销账号一起删（api/account/index.js）。没有到期自动删：留着就是为了以后打。
//   ⑤ 这个号和「走丢」「主人信息」里的电话分开存、互不读：走丢那个只给捡到宠物的人打，不拿来回访；这个也不出现在任何公开页。
//   ⑥ 日志里不打号码；/healthz 只给计数（lib/callback-stats.js）。
import { sql } from './db.js';
import { assertRateLimit } from './safety-rate-limit.js';
import { KIND_CALLBACK, CALLBACK_CONSENT, hasConsentFor, consentRequiredErrorFor } from './consent.js';
import { maskPhone } from './pet-contact.js';
import { noteCallback } from './callback-stats.js';

export const DAILY_LIMIT = 5;

let ready = false;
export async function ensureCallbackSchema() {
  if (ready) return;
  await sql.query(`
    CREATE TABLE IF NOT EXISTS user_callback_phones (
      user_id UUID PRIMARY KEY,
      phone TEXT NOT NULL,
      country_code TEXT,
      consent_version TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  ready = true;
}

function fail(message, status, code) {
  const e = new Error(message);
  e.status = status;
  if (code) { e.code = code; e.exposeCode = true; }
  return e;
}

// 用户填的号 → 规整成 11 位数字；不像大陆手机号就返回空串。前端同一条规则（pkg-social/callback）。
export function normalizePhone(raw) {
  const d = String(raw == null ? '' : raw).replace(/[\s-]/g, '').replace(/^\+?86/, '');
  return /^1[3-9]\d{9}$/.test(d) ? d : '';
}

// 这个人留过没有（页面上只给脱敏号）。
export async function callbackStatus(userId) {
  await ensureCallbackSchema();
  if (!userId) return { left: false, masked: '' };
  const { rows } = await sql`SELECT phone, updated_at FROM user_callback_phones WHERE user_id = ${userId}::uuid LIMIT 1`;
  if (!rows.length) return { left: false, masked: '' };
  return { left: true, masked: maskPhone(rows[0].phone) || '已留', at: rows[0].updated_at };
}

// 留号：先同意 → 格式 → 限频 → 存（同一个人再留一次＝换成新号）。
export async function saveCallbackPhone({ userId, phone }) {
  if (!userId) throw fail('先登录一下', 401);
  noteCallback('asked');
  if (!(await hasConsentFor(KIND_CALLBACK, userId))) { noteCallback('noConsent'); throw consentRequiredErrorFor(KIND_CALLBACK); }
  const p = normalizePhone(phone);
  if (!p) { noteCallback('format'); throw fail('手机号好像不太对，再看一眼', 400, 'callback_phone_format'); }
  try {
    await assertRateLimit({ scope: 'callback_phone', subject: String(userId), limit: DAILY_LIMIT, windowSeconds: 86400 });
  } catch (e) {
    if (!e || e.status !== 429) throw e; // 限频表自己出错不冒充「改太多次」
    noteCallback('limit', 'daily');
    throw fail('今天已经改过好几次了，明天再来换吧', 429, 'callback_limit');
  }
  await ensureCallbackSchema();
  await sql`
    INSERT INTO user_callback_phones (user_id, phone, country_code, consent_version)
    VALUES (${userId}::uuid, ${p}, '86', ${CALLBACK_CONSENT.version})
    ON CONFLICT (user_id) DO UPDATE SET phone = EXCLUDED.phone, country_code = EXCLUDED.country_code,
      consent_version = EXCLUDED.consent_version, updated_at = now()
  `;
  noteCallback('ok');
  return { ok: true, left: true, masked: maskPhone(p) || '已留' };
}

// 用户自己删（不留痕：整行删掉）。
export async function deleteCallbackPhone(userId) {
  if (!userId) throw fail('先登录一下', 401);
  await ensureCallbackSchema();
  const { rows } = await sql`DELETE FROM user_callback_phones WHERE user_id = ${userId}::uuid RETURNING user_id`;
  if (rows.length) noteCallback('deleted');
  return { ok: true, left: false, masked: '' };
}

// 管理员看回访名单：最近留的在前；带上这个人前几只宠物的名字，打过去好开口。只给管理员（api/admin/callback-phones.js 先鉴权）。
export async function listCallbackPhones({ limit = 200 } = {}) {
  await ensureCallbackSchema();
  const n = Math.max(1, Math.min(500, Number(limit) || 200));
  const { rows } = await sql`
    SELECT c.user_id, c.phone, c.country_code, c.created_at, c.updated_at,
      (SELECT string_agg(x.name, '、') FROM (SELECT name FROM pets WHERE owner_id = c.user_id LIMIT 3) x) AS pets
    FROM user_callback_phones c
    ORDER BY c.updated_at DESC
    LIMIT ${n}
  `;
  return rows.map((r) => ({
    phone: String(r.phone || ''), countryCode: String(r.country_code || '86'),
    pets: String(r.pets || ''), at: r.updated_at || r.created_at,
  }));
}

export default { ensureCallbackSchema, normalizePhone, callbackStatus, saveCallbackPhone, deleteCallbackPhone, listCallbackPhones, DAILY_LIMIT };
