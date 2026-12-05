// api/invite/index.js — 邀请制(冷启动 §A)：分享卡带 ?invite=<inviterUserId>，朋友落地页(visitor)静默接受。
// GET  → 当前用户 { quotaLeft, invitedCount }（给「已邀请 N 位」的社交反馈用）。
// POST { inviterId } → 建立 inviter→invitee 关系（懒建表 invites，见 lib/db.js）。
//
// 🔴 红线：邀请人绝不因邀请获得任何生成次数/积分/奖励——本端点只搬「能不能再建立邀请关系」的次数(invite_quota)，
//   与 lib/quota.js 的生成额度完全无关、互不影响；新用户进来的生成档位仍只看 users.beta_code（见 quota.js）。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      const { rows } = await sql`
        SELECT
          (SELECT COALESCE(invite_quota, 5) FROM users WHERE id = ${auth.userId}::uuid) AS quota_left,
          (SELECT count(*)::int FROM invites WHERE inviter_id = ${auth.userId}::uuid AND counted = true) AS invited_count
      `;
      const r = rows[0] || {};
      return json(res, 200, { quotaLeft: Number(r.quota_left ?? 5), invitedCount: Number(r.invited_count || 0) }, req);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const inviterId = String(body.inviterId || '').trim();
      const inviteeId = auth.userId;
      if (!inviterId) return json(res, 400, { error: 'inviterId required' }, req);
      if (inviterId === inviteeId) return json(res, 200, { ok: false, reason: 'self' }, req); // 自邀无意义，也防刷

      // 🔁 排 bug 2-6（2026-10-13）：点开只记「请过」，不扣名额、不算数——以前朋友点开看一眼就扣掉一个名额、
      //   邀请人那边还显示「已经有 N 位朋友带着自己家的 TA 加入了」（不实）。真扣、真算等他建好第一只（lib/invite-settle.js）。
      //   名额已经用完的，这里先不记（和以前一样回 quota_exhausted）。
      let left;
      try {
        left = await sql`SELECT COALESCE(invite_quota, 5) AS q FROM users WHERE id = ${inviterId}::uuid LIMIT 1`;
      } catch (e) {
        return json(res, 200, { ok: false, reason: 'invalid_inviter' }, req);
      }
      if (!left.rows.length) return json(res, 200, { ok: false, reason: 'invalid_inviter' }, req);
      if (Number(left.rows[0].q) <= 0) return json(res, 200, { ok: false, reason: 'quota_exhausted' }, req);

      let ins;
      try {
        ins = await sql`INSERT INTO invites (inviter_id, invitee_id, counted) VALUES (${inviterId}::uuid, ${inviteeId}::uuid, false)
          ON CONFLICT (invitee_id) DO NOTHING RETURNING id`;
      } catch (e) {
        return json(res, 200, { ok: false, reason: 'invalid_inviter' }, req);
      }
      if (!ins.rows.length) {
        // 这位新用户已经被(自己或别人)邀请建立过关系 → 关系不重复记
        return json(res, 200, { ok: true, accepted: false, reason: 'already_invited' }, req);
      }
      // 他要是已经有宠物了（老用户点开邀请卡）→ 不会再有「第一只」，就不算带进来的
      return json(res, 200, { ok: true, accepted: true, counted: false }, req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
