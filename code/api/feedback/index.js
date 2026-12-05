// POST /api/feedback —— 用户在「设置 → 帮助与反馈」里当场写的一句话（2026-08-08）。
//
// 现在落 user_feedback 表，管理后台「用户反馈」页读（api/feedback/admin.js）。
//
// 🔒 鉴权：optionalAuth —— 登录了就记名（能认出是谁、能顺着找回去），没登录也让发
//   （反馈入口是"哪怕出了问题也要能喊一声"的地方，不该被登录态挡住）。
// 🚦 限流：每人每小时 5 条。这是无鉴权也能打的写入口，围栏必须有；但额度要够宽松，
//   真正在气头上连发两三条的用户不能被拦。
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { createFeedback } from '../../lib/feedback.js';
import { corsPreflight, json, error, readJson, clientIp } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);

  try {
    await ensureReady();
    const auth = await optionalAuth(req);
    const userId = (auth && auth.userId) || null;

    await assertRateLimit({
      scope: 'feedback_submit',
      subject: userId || clientIp(req),
      limit: 5,
      windowSeconds: 3600,
    });

    const body = await readJson(req);
    const saved = await createFeedback({
      userId,
      kind: body.kind,
      text: body.text,
      contact: body.contact,
      phoneOs: body.phoneOs,   // 用户自己在 chips 里点的「iPhone / 安卓」，不是我们去读设备信息
      fromPage: body.fromPage, // 从哪个页面点进反馈的，帮着复现
      appVersion: body.appVersion,
    });
    return json(res, 201, { ok: true, id: saved.id }, req);
  } catch (e) {
    return error(res, e, req);
  }
}
