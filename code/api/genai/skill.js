// POST /api/genai/skill · 把这只的本领做成动作片（2026-10-08 技能动画批 · 规矩全在 lib/skill-anim.js 文件头）
// body: { petId(必填), skills?:[本领名] }（不带 skills＝默认取主人在「会的本领」里挑的、能做的，不够从能做的里补）
//   → { taskId:'skill:<jobId>', skills:[本领名], left }        派出去了，前端轮询 /api/genai/task?id=skill:…
//   → { taskId, resumed:true }                                这只已经有一单在做（上次回包丢了又点），接着等，不重扣
//   → { status:'locked' | 'disabled' }                        没绑牌 / 总闸开着（同呼吸，lib/pet-unlock.js canGenerateVideo）
//   → { status:'not_supported' }                              这个物种只给呼吸（非猫狗）
//   → { status:'need_idle' }                                  还没有呼吸（本领片的输入就是呼吸首帧）
//   → { status:'limit', left:0 }                              免费 3 段用完了
//   → { status:'nothing_to_do' }                              能做的都做过了
//   → { status:'warming' }                                    加工厂在醒 / 上一单一时说不清（额度没扣或已当场退回），前端隔 15s 再来
//   → { status:'source_not_supported' }                       这只的呼吸不在我们的云存储里（老的官方样品），做不了
// 每一单都真花出片钱：必须登录 + 只能动自己的宠物；所有被挡回的情况都不派活、不花钱。
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { ensureSchema } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { canGenerateVideo, videoGenEnv } from '../../lib/pet-unlock.js';
import { videoQuotaForUser, isQuotaAdmin } from '../../lib/quota.js';
import { getProvisionedPet, logAdminProvisionAnim } from '../../lib/pet-provision.js';
import { warmupPetvideoWorker } from '../../lib/petvideo-warmup.js';
import { clipUrlPair, skillClipsForRow } from '../../lib/pet-clips.js';
import {
  FREE_SKILL_CLIPS, SKILL_KEY, RESERVE_STALE_MS, kindOf, animatableSkills, pickSkills,
  readSkillRow, reserveSkill, commitSkillWithRetry, refundSkill, workerSkillStatus, settleFromStatus,
} from '../../lib/skill-anim.js';
import { skillGenOpenFor, skillGenKilled, freeSkillClipsOf } from '../../lib/skill-gate.js';
import { noteSkill } from '../../lib/skill-stats.js';
import { adminVideoChoice } from '../../lib/genai/model-choice.js'; // 管理员这一单换模型试（2026-10-19）

export const WORKER_BUDGET_MS = 6000; // 同 api/genai/video.js：callContainer 15s 封顶，派不出去就诚实回 warming
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const workerBase = () => String(process.env.PETVIDEO_WORKER_URL || '').trim().replace(/\/$/, '');

// 派活：冷启动先回 503 HTML ＝ 还在醒；4xx ＝ 我们传的东西加工厂不收（比如呼吸不在我们桶里）→ 不重试、回 rejected。
export async function dispatchSkill(payload, deadline) {
  const url = workerBase() + '/skill';
  for (let i = 1; ; i++) {
    const left = deadline - Date.now();
    if (left < 800) break;
    try {
      const wr = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(Math.min(4500, left)) });
      if (wr.ok) { const wj = await wr.json().catch(() => null); if (wj && wj.jobId) return { jobId: wj.jobId }; }
      if (wr.status >= 400 && wr.status < 500) return { rejected: true };
    } catch (e) { /* 没等到回音：再敲 */ }
    if (deadline - Date.now() < 1500) break;
    await sleep(700);
  }
  return {};
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const t0 = Date.now();
  try {
    const body = (await readJson(req)) || {};
    const auth = await requireAuth(req);
    warmupPetvideoWorker();
    noteSkill('asked'); // 这条线以前在 /healthz 上没有任何计数（2026-10-18 · lib/skill-stats.js）
    const petId = String(body.petId || '').trim();
    if (!petId) return json(res, 400, { error: '缺少 petId' });
    const pet = await getPetById(petId);
    if (!pet) return json(res, 404, { error: '宠物不存在' });
    //   /api/genai/task 轮询时就地存进这只（settleSucceededJob / settleFromStatus），领走后跟着走。
    const provisionAdmin = !pet.ownerId && isQuotaAdmin(auth.openid) && !!(await getProvisionedPet(petId));
    if (pet.ownerId !== auth.userId && !provisionAdmin) return json(res, 403, { error: '无权操作此宠物' });
    await ensureSchema();
    const { unlimited } = await videoQuotaForUser(auth.userId, auth.openid);

    //   SKILL_GEN_OPEN=1 放给所有人；SKILL_GEN_KILL=1 谁都停。用不了的：老版本前端点了也不派活、不花钱；在飞的单照常由 /api/me 结账。
    const admin = isQuotaAdmin(auth.openid);
    // 🔧 管理员这一单换视频模型（2026-10-19）：只认 ADMIN_OPENIDS + 白名单；别人带了当没带。
    const trial = adminVideoChoice(body, admin);
    if (trial.bad) return json(res, 400, { error: '模型不认识（只认白名单里的 Seedance）' });
    if (!skillGenOpenFor({ admin })) {
      noteSkill('blocked', skillGenKilled() ? 'skill_kill' : 'skill_hidden');
      return json(res, 200, { status: 'disabled' });
    }
    // 闸：同呼吸（绑了牌 / 总闸）→ 物种 → 先有呼吸。被挡回的都不派活、不花钱。
    if (!canGenerateVideo({ unlimited, unlocked: pet.animUnlocked && pet.giftClaimed !== false })) {
      const kill = videoGenEnv().kill; noteSkill('blocked', kill ? 'disabled' : 'locked');
      return json(res, 200, { status: kill ? 'disabled' : 'locked' });
    }
    const row = await readSkillRow(petId);
    if (!row) return json(res, 404, { error: '宠物不存在' });
    const kind = kindOf(row.species);
    if (!kind || !animatableSkills(row.species, { admin }).length) { noteSkill('blocked', 'not_supported'); return json(res, 200, { status: 'not_supported' }); }
    if (!row.idle_webp) { noteSkill('blocked', 'need_idle'); return json(res, 200, { status: 'need_idle' }); }
    if (!workerBase()) { noteSkill('warming', 'noworker'); return json(res, 200, { status: 'warming' }); }

    // 这只已经挂着一单：接着等 / 先结账 / 占位过期退掉。
    if (row.pending_skill_job) {
      const job = String(row.pending_skill_job);
      if (job.startsWith('~s:')) {
        const age = Date.now() - new Date(row.pending_skill_at || 0).getTime();
        if (age <= RESERVE_STALE_MS) { noteSkill('warming', 'reserved'); return json(res, 200, { status: 'warming' }); }
        await refundSkill(petId, job);
      } else {
        const st = await workerSkillStatus(job, Math.min(3000, Math.max(300, t0 + WORKER_BUDGET_MS - Date.now())));
        if (st.state === 'running') { noteSkill('resumed'); return json(res, 200, { taskId: 'skill:' + job, resumed: true }); }
        if (st.state === 'unreachable') { noteSkill('warming', 'unreachable'); return json(res, 200, { status: 'warming' }); }
        await settleFromStatus(petId, job, st, clipUrlPair);
        if (st.state === 'succeeded') return json(res, 200, { taskId: 'skill:' + job, resumed: true });
      }
    }

    const fresh = await readSkillRow(petId);
    const have = Object.keys(skillClipsForRow(fresh, null) || {});
    const free = freeSkillClipsOf(fresh); // 这只送了几段（领的那一刻记的：10-19 起新领 2、之前领的 3）
    const left = unlimited ? FREE_SKILL_CLIPS : Math.max(0, free - (Number(fresh.used) || 0));
    if (!left) { noteSkill('blocked', 'limit'); return json(res, 200, { status: 'limit', left: 0 }); }
    const chosen = (fresh.profile && Array.isArray(fresh.profile.skills)) ? fresh.profile.skills : [];
    const list = pickSkills({ species: fresh.species, chosen, have, want: left, requested: body.skills, admin }); // 转圈先不给普通用户：点名要也不派
    if (!list.length) { noteSkill('blocked', 'nothing'); return json(res, 200, { status: 'nothing_to_do' }); }

    const slot = await reserveSkill(petId, { n: list.length, charge: !unlimited, list });
    if (!slot.ok) { noteSkill('warming', 'slot'); return json(res, 200, { status: 'warming' }); } // 同一刻另一个请求先占了位 / 额度刚被别处用掉
    if (trial.model) console.log(`[skill] 管理员试模型 ${trial.model} pet=${petId}`);
    const d = await dispatchSkill({ idleWebp: fresh.idle_webp, poster: fresh.idle_poster || undefined, kind, skills: list.map((l) => SKILL_KEY[l]), ...(trial.model ? { model: trial.model } : {}) }, t0 + WORKER_BUDGET_MS);
    if (d.jobId) {
      noteSkill('dispatched');
      // 把占位换成真单号：写不上重试 3 次（原来只吞掉——加工厂白跑、占位 2 分钟后被退掉、做好的片子落不了库）。
      //   仍写不上：占位留着，/api/me 的陈旧清理 2 分钟后会退，不会再把这只锁死。
      await commitSkillWithRetry(petId, slot.token, d.jobId);
      if (provisionAdmin) await logAdminProvisionAnim({ petId, userId: auth.userId, kind: 'skill', taskId: 'skill:' + d.jobId, skills: list });
      return json(res, 200, { taskId: 'skill:' + d.jobId, skills: list, left: unlimited ? left : Math.max(0, free - slot.used) });
    }
    await refundSkill(petId, slot.token);
    noteSkill(d.rejected ? 'blocked' : 'warming', d.rejected ? 'source_not_supported' : 'dispatch');
    return json(res, 200, { status: d.rejected ? 'source_not_supported' : 'warming' });
  } catch (e) { return error(res, e); }
}
