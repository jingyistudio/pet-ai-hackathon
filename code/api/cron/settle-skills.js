//   GET/POST /api/cron/settle-skills?key=<CRON_KEY>。规矩全在 lib/skill-anim.js sweepPendingSkills：
//   占位过期的退；真单号先读桶里的状态文件（不叫醒加工厂）→ 做好的写片 / 失败的退次数 / 问候里说一声；还在跑的不动。
//   每一单的结账都带「pending 还是这一单」的守卫，和 /api/me、前端轮询谁先谁结、只结一次——多跑几次没有副作用。
//
//   ⚠️ 谁来调：云托管没有控制台定时任务（PROJECT_STATUS「云托管没有控制台定时任务」）；唯一真在跑的定时器是
//     官网那台服务器 crontab 每天 20:00 调 /api/cron/send-reminders——那条已经顺手跑一遍 sweep（兜底）。
//     本路由留着：手动补跑一次、或以后有别的定时器时直接用。
//   回执只有个数（同 /healthz 的 skill.lastSweep），不带宠物 / 人 / 单号。
import { ensureReady } from '../../lib/init.js';
import { sweepPendingSkills } from '../../lib/skill-anim.js';
import { json, error } from '../../lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  // 门禁：同 send-reminders——CRON_KEY 必须配置且匹配（没配 = 拒绝）
  const KEY = (process.env.CRON_KEY || '').trim();
  const got = String((req.query && (req.query.key || req.query.k)) || '').trim();
  if (!KEY || got !== KEY) return json(res, 403, { error: 'forbidden' }, req);
  try {
    await ensureReady();
    const out = await sweepPendingSkills();
    return json(res, 200, Object.assign({ ok: true }, out), req);
  } catch (e) {
    return error(res, e);
  }
}
