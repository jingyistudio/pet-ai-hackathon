import { sql } from './db.js';

const MIN_FORM_MS = 2500;
const MAX_FORM_MS = 60 * 60 * 1000;
const IP_LIMIT = 8;
const EMAIL_LIMIT = 3;
const WINDOW_SEC = 3600;

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return xf.split(',')[0].trim();
  return req.headers['x-real-ip'] || 'unknown';
}

function reject(message, status) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

async function recordAttempt(scope) {
  await sql`
    INSERT INTO auth_codes (email, code_hash, purpose, expires_at)
    VALUES (${scope}, 'rl', 'register_rl', now() + interval '1 hour')
  `;
}

async function assertRateLimit(scope, max) {
  const { rows } = await sql`
    SELECT COUNT(*)::int AS n FROM auth_codes
    WHERE email = ${scope}
      AND purpose = 'register_rl'
      AND created_at > now() - (${WINDOW_SEC} * interval '1 second')
  `;
  if (rows[0].n >= max) {
    reject('注册尝试过多，请稍后再试', 429);
  }
}

export async function assertRegistrationAllowed(req, body) {
  const honeypot = (body.website || body.company || '').trim();
  if (honeypot) reject('注册失败', 400);

  const formTs = Number(body.formTs);
  const elapsed = Date.now() - formTs;
  if (!formTs || !Number.isFinite(elapsed)) {
    reject('请刷新页面后重试', 400);
  }
  if (elapsed < MIN_FORM_MS) {
    reject('请稍候再提交', 429);
  }
  if (elapsed > MAX_FORM_MS) {
    reject('表单已过期，请刷新后重试', 400);
  }

  const ip = clientIp(req);
  const email = (body.email || '').trim().toLowerCase();

  await assertRateLimit(`reg:ip:${ip}`, IP_LIMIT);
  if (email) await assertRateLimit(`reg:email:${email}`, EMAIL_LIMIT);

  await recordAttempt(`reg:ip:${ip}`);
  if (email) await recordAttempt(`reg:email:${email}`);
}
