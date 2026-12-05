// Small DB-backed fixed-window limiter. Scope subjects are hashed before storage so
// bearer tokens and IP addresses never enter the database or operational logs.
import crypto from 'node:crypto';
import { sql } from './db.js';

const subjectHash = (value) => crypto.createHash('sha256').update(String(value || '')).digest('hex');

export async function assertRateLimit({ scope, subject, limit, windowSeconds }) {
  const safeScope = String(scope || '').slice(0, 80);
  const max = Math.max(1, Math.floor(Number(limit) || 1));
  const seconds = Math.max(1, Math.floor(Number(windowSeconds) || 60));
  const bucket = Math.floor(Date.now() / 1000 / seconds);
  const key = subjectHash(subject);
  const { rows } = await sql`
    INSERT INTO safety_rate_limits (scope, subject_hash, bucket, count, updated_at)
    VALUES (${safeScope}, ${key}, ${bucket}, 1, now())
    ON CONFLICT (scope, subject_hash, bucket) DO UPDATE
      SET count = safety_rate_limits.count + 1, updated_at = now()
      WHERE safety_rate_limits.count < ${max}
    RETURNING count
  `;
  if (!rows.length) {
    const err = new Error('请求太频繁，请稍后再试');
    err.status = 429;
    throw err;
  }
  // Best-effort retention keeps this small without a background worker.
  if (Math.random() < 0.01) {
    const oldest = bucket - Math.max(2, Math.ceil(86400 / seconds));
    sql`DELETE FROM safety_rate_limits WHERE scope = ${safeScope} AND bucket < ${oldest}`.catch(() => {});
  }
}
