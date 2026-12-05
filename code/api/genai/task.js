// GET /api/genai/task?id=xxx · 轮询视频任务
// 返回: { status: queued|running|succeeded|failed, videoUrl?, tokens?, error? }
import { corsPreflight, json, error } from '../../lib/http.js';
import { pollVideoTask } from '../../lib/genai/index.js';
import { workerBase, workerJobStatus, refundFailedJob, settleSucceededJob, isStaleVideoJob } from '../../lib/petvideo-jobs.js';
import { sql } from '../../lib/db.js';
import { clipUrlPair } from '../../lib/pet-clips.js';
import { workerSkillStatus, settleFromStatus } from '../../lib/skill-anim.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  try {
    const id = req.query?.id;
    if (!id) return json(res, 400, { error: '缺少 id' });
    // 本领动作片（taskId 形如 'skill:<jobId>'，2026-10-08 技能动画批）：查加工厂 → 就地结账（做好的并进这只、没做好的退额度、
    //   失败 / 丢单整单退），再回 { status, clips:{本领名:{webp,gif}}, failed:[本领名] }。同一单只结一次（lib/skill-anim.js 守卫）。
    if (String(id).startsWith('skill:')) {
      if (!workerBase()) return json(res, 200, { status: 'failed', error: 'worker 未配置' });
      const jobId = String(id).slice(6);
      const st = await workerSkillStatus(jobId, 6000);
      try {
        const { rows } = await sql`SELECT id FROM pets WHERE pending_skill_job = ${jobId} LIMIT 1`;
        if (rows[0]) await settleFromStatus(rows[0].id, jobId, st, clipUrlPair);
      } catch (e) { /* 结账失败不影响把结果告诉前端；再点 / 重开 App 还会再结 */ }
      if (st.state === 'succeeded') return json(res, 200, { status: 'succeeded', clips: st.clips, failed: st.failed });
      if (st.state === 'failed' || st.state === 'lost') return json(res, 200, { status: 'failed', error: st.error || '' });
      return json(res, 200, { status: 'running' });
    }
    // 透明会动名片任务（taskId 形如 'idle:<jobId>'）→ 查加工 worker，回 idleWebp/idleGif（前端按平台选 webp/gif）。
    if (String(id).startsWith('idle:')) {
      if (!workerBase()) return json(res, 200, { status: 'failed', error: 'worker 未配置' });
      const jobId = String(id).slice(5);
      // 只等几秒：轮询本身也走 callContainer（15s 封顶）；worker 暂不可达 / 在醒 → 回 running 让前端继续轮询。
      const st = await workerJobStatus(jobId, 6000);
      //   失败 → 当场退名额（不再只靠前端那一声退还请求，那一声失败了是静默吞掉的）；
      //   做好 → 清掉挂起（第一次做顺手存上）。同一单只结一次，谁先看到谁结（规矩见 lib/petvideo-jobs.js）。
      try {
        if (st.state === 'failed' || st.state === 'lost') await refundFailedJob(jobId, st);
        else if (st.state === 'succeeded') await settleSucceededJob(jobId, st);
      } catch (e) { /* 结账失败不影响把结果告诉前端；重开 App 时 /api/me 还会再结一次 */ }
      // 🔴 2026-09-19 M-LOOK-VIDEO（create-5）：这一单派活之后主人换了形象（重画 / 用自己的图 / 换回历史版）→
      //   它做的是旧样子，回「失败」。前端（1.2.2 / 1.2.3 也一样）见 failed 就停手、不把结果存回新形象；
      //   它随后那一声退还请求不会退（这一单已不挂在宠物上），重画那条路的次数本来就清零了。
      //   只在「还在做 / 做好了」时才多查这一次库；本来就失败的照原样回。
      if ((st.state === 'succeeded' || st.state === 'running' || st.state === 'unreachable') && await isStaleVideoJob(jobId)) {
        console.warn(`[genai/task] 会动版 ${jobId} 派活后形象换过了，按作废回 failed`);
        return json(res, 200, { status: 'failed', code: 'image_changed', error: 'TA 换了新样子，这一版就不用啦' });
      }
      if (st.state === 'succeeded') return json(res, 200, { status: 'succeeded', idleWebp: st.idleWebp, idleGif: st.idleGif, idlePoster: st.idlePoster });
      if (st.state === 'failed' || st.state === 'lost') return json(res, 200, { status: 'failed', error: st.error || '' });
      return json(res, 200, { status: 'running' });
    }
    const r = await pollVideoTask(id);
    if (!r.ok) return json(res, 502, { error: r.error || '查询失败' });
    // 视频完成时持久化(STORAGE_PERSIST_GENAI=1)：临时 URL 落存储，返回稳定 URL，产物不进 git
    let videoUrl = r.videoUrl || null;
    if (!r.mock && videoUrl && r.status === 'succeeded' && process.env.STORAGE_PERSIST_GENAI === '1') {
      try {
        const storage = (await import('../../lib/storage/provider.js')).default;
        const key = `genai/video/${id}.mp4`;
        videoUrl = (await storage.putFromUrl(key, r.videoUrl)).url;
      } catch (e) { /* 持久化失败回退临时 URL */ }
    }
    return json(res, 200, { status: r.status, videoUrl, tokens: r.tokens, error: r.error, mock: !!r.mock });
  } catch (e) { return error(res, e); }
}
