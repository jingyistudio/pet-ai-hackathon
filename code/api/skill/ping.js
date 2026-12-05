//
// 为什么：以前结账只在用户打开小程序（/api/me）或正开着那一页（前端轮询）时发生——点完就走、几天不来，做好的片一直挂着，
//   每天 20:00 那条提醒任务里的 sweep 留着兜底。
//
// 🔒 这个口子在公网上（加工厂从外面打进来，不带微信网关戳 → lib/public-surface.js 白名单登记了），所以：
//   · 只收一个单号，其他什么都不信：结局后台自己去读（桶里的状态文件 → 没有再问加工厂），再走带「pending 还是这一单」守卫的结账。
//     乱填单号、重复敲、拿别人的单号敲，最多就是让后台提前问一次——结账本来谁先看到谁结、只结一次。
//   · 单号先过格式（SAFE_SKILL_JOB，和加工厂生成的一样），不合格不碰库。
//   · 限频（每个实例内存里数）：一分钟最多真处理 60 次；同一单 30 秒内只处理一次。超了不处理。
//   · 不管怎样都回 204、不带任何内容：不告诉外面这单存不存在、结没结。
//   不用钥匙、加工厂也不用配环境变量——因为它什么都改不了，只能让后台「去看一眼」。
import { ensureReady } from '../../lib/init.js';
import { sql } from '../../lib/db.js';
import { SAFE_SKILL_JOB, skillJobOutcome, settleFromStatus } from '../../lib/skill-anim.js';
import { clipUrlPair } from '../../lib/pet-clips.js';
import { noteSkill } from '../../lib/skill-stats.js';

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 60;
const SAME_JOB_MS = 30 * 1000;
const recent = [];             // 最近一分钟真处理过的时间戳
const lastByJob = new Map();   // 单号 → 上次处理时间

// 这一下要不要真处理（纯函数式的小闸，测试直接调）。now 毫秒。
export function allowPing(job, now = Date.now()) {
  while (recent.length && now - recent[0] > WINDOW_MS) recent.shift();
  if (recent.length >= MAX_PER_WINDOW) return false;
  const last = lastByJob.get(job) || 0;
  if (now - last < SAME_JOB_MS) return false;
  if (lastByJob.size > 2000) lastByJob.clear();
  lastByJob.set(job, now);
  recent.push(now);
  return true;
}
export function _resetPingLimits() { recent.length = 0; lastByJob.clear(); } // 测试用

const done = (res) => res.status(204).end();

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const job = String((req.query && req.query.job) || '').trim();
  if (!SAFE_SKILL_JOB.test(job)) { noteSkill('ping', 'bad'); return done(res); }
  if (!allowPing(job)) { noteSkill('ping', 'limited'); return done(res); }
  try {
    await ensureReady();
    const { rows } = await sql`SELECT id FROM pets WHERE pending_skill_job = ${job} LIMIT 1`;
    if (!rows[0]) { noteSkill('ping', 'unknown'); return done(res); }
    const st = await skillJobOutcome(job);
    if (st.state === 'succeeded' || st.state === 'failed' || st.state === 'lost') {
      await settleFromStatus(rows[0].id, job, st, clipUrlPair);
      noteSkill('ping', 'settled');
    } else {
      noteSkill('ping', st.state === 'running' ? 'running' : 'unknown_state');
    }
  } catch (e) {
    noteSkill('ping', 'error');
  }
  return done(res);
}
