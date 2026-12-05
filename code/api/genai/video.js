// POST /api/genai/video · 图生视频(Seedance, 异步) + 会动版生成次数闸门(成本控制)
// body: { petId(必填), imageUrl, prompt?, fast? }  → { taskId, count } ；超限 → { status:'limit' }
//   这只已经有一单在做（多半是上一次回包没送到、用户又点了「再试一次」）→ { taskId(还是那一单), count, resumed:true }，不再扣
//   加工厂还在睡 / 上一单一时说不清 → { status:'warming', count }（名额没扣或已当场退回，前端隔 15s 自己再敲，最多两回）
//   只叫醒不派活: { warm:true } → { ok:true }（打开「教 TA 新把戏」半屏时先打一枪，给冷启动抢时间）
//   退还: { petId, taskId, refund:true } → 服务端反查 worker 真失败才 -1，且同一单只退一次（防"生成→退还→再生成"无限刷烧钱）
// 鉴权：必须登录 + 只能操作自己的宠物（每次生成都真花 Seedance 钱，绝不允许匿名/越权刷）。
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { createVideoTask } from '../../lib/genai/index.js';
import { ensureSchema, sql } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { canGenerateVideo, videoGenEnv } from '../../lib/pet-unlock.js';
import { videoQuotaForUser, isQuotaAdmin } from '../../lib/quota.js';
import { getProvisionedPet, logAdminProvisionAnim } from '../../lib/pet-provision.js';
import { adminVideoChoice } from '../../lib/genai/model-choice.js'; // 管理员这一单换模型试（2026-10-19）
import { warmupPetvideoWorker } from '../../lib/petvideo-warmup.js';
import {
  workerBase, workerJobStatus, readPending, currentCount,
  reserveSlot, commitSlot, releaseSlot, refundFailedJob, resolvePending, markStaleIfVoided,
  selfHealStranded,
} from '../../lib/petvideo-jobs.js';
import { noteVideo } from '../../lib/video-stats.js';

// 成本闸门：每只宠物「会动版」最多生成几次，按【宠物 owner 的内测码档位】算（单一事实来源 lib/quota.js）：
//   free=1、default=2、VIP=5、dev=无限。改数字 / 调档只动 lib/quota.js 一处，全员立即生效。

//   v91 按「前端 callContainer 能等 60s」把派活预算定成 ≈51s——那个 60s 不存在：微信官方文档写的是
//   callContainer 的 timeout「最大值不能超过15秒，否则无效」；本仓出图那条也早就踩过（「一个请求挂 8 秒
//   等出图会报 -606001」，所以出图才改成秒回 taskId + 轮询）。于是加工厂一睡着，这里就挂 20~51s →
//   前端 15s 内先弹「网络开小差了（这次不会扣次数）」，后台却还在往下跑：名额早扣了，第 2/3 发多半还把活
//   现在：几秒内派不出去就诚实回 warming、名额当场退回；前端本来就会隔 15s 自己再敲两回
//   （pages/pet/pet.js 的 _warmRetries），加工厂 30~45s 的冷启动正好被这三敲接住。
//   真正的叫醒靠 warmupPetvideoWorker 那一枪（它自己在后台挂着等，不占这个请求的时间）。
export const WORKER_BUDGET_MS = 6000;

// 🔴 谁能生成「会动」（2026-10-04 改：从「全局开关」改成「按宠物绑没绑金属身份牌」）：
//   现在默认＝这只绑着牌就能生成，没绑回 {status:'locked'}（前端据此引导去绑牌）；总闸 USER_VIDEO_GEN_KILL=1 时回
//   {status:'disabled'}（谁都不行）；USER_VIDEO_GEN_ENABLED=1 仍是「对所有人放开」。管理员 / dev 档永远能生成。
//   规则只写在 lib/pet-unlock.js canGenerateVideo 一处，/api/me 给前端的显隐也认它。
//   被挡回的请求不建任务、不派 worker、一分钱不花，对线上旧版本小程序也生效（旧版不认 locked，会落到它的通用提示）。

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 把活派给 worker（产透明 webp/gif 的那台加工厂），在 deadline 之前能敲几发敲几发：
//   · 冷启动时网关先回 nginx 的 503 HTML（2026-08-30 实测：第一发挂 30.1s 才回）→ 当「还在醒」，不当「挂了」；
//     回来的 503 是 HTML，解析必炸——必须就地吃掉，别让它冒泡成「worker 不可达」。
//   · 4xx = 我们传错了（比如 imageUrl 不合法），再敲一百次也一样 → 立刻停手。
//   返回 jobId；这次没派出去 → null（调用方退回名额、回 warming，绝不落回旧 Seedance）。
export async function dispatchIdle(imageUrl, opts) {   // 导出仅为可测（scripts/test-petvideo-coldstart.mjs 拿真文件跑）
  const deadline = (opts && opts.deadline) || (Date.now() + WORKER_BUDGET_MS);
  const url = workerBase() + '/idle';
  for (let i = 1; ; i++) {
    const left = deadline - Date.now();
    if (left < 800) break;
    try {
      const wr = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // model：只有管理员这一单换模型试才带（lib/genai/model-choice.js；加工厂按同一张白名单再查一遍）
        body: JSON.stringify({ imageUrl, ...(opts && opts.model ? { model: opts.model } : {}) }), signal: AbortSignal.timeout(Math.min(4500, left)),
      });
      if (wr.ok) {
        const wj = await wr.json().catch(() => null);
        if (wj && wj.jobId) return wj.jobId;
      }
      // 被拒（多半是这只的形象图不在我们桶里，加工厂 /idle 只认 lib/pet-image-src.js 那几类）：记在 opts.rejected 上，调用方当场退名额、说实话
      if (wr.status >= 400 && wr.status < 500) { console.warn(`[petvideo] 派活被拒 status=${wr.status}，不重试`); if (opts) opts.rejected = true; break; }
      console.warn(`[petvideo] 派活第 ${i} 发未成功 status=${wr.status}（冷启动中就是先回 503）`);
    } catch (e) {
      console.warn(`[petvideo] 派活第 ${i} 发没等到回音：${(e && e.message) || e}`);
    }
    if (deadline - Date.now() < 1500) break;
    await sleep(700);
  }
  return null;
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const t0 = Date.now();
  const budgetLeft = () => t0 + WORKER_BUDGET_MS - Date.now();
  try {
    const body = await readJson(req);
    // 鉴权 + 归属：生成/退还都消耗真实 Seedance 钱 → 必须登录 + 只能操作自己的宠物。
    const auth = await requireAuth(req);
    // 第一时间叫醒 worker（缩容到 0）：即便这一单没等到它醒，前端 15s 后再敲时就是热的。
    //   90s 节流 + fire-and-forget，不拖慢本请求。
    warmupPetvideoWorker();
    // 「只叫醒、先别派活」：前端在打开「教 TA 新把戏」半屏那一刻先打一枪，给冷启动抢出十几秒。
    //   不碰宠物、不碰额度、不花一分钱。
    if (body.warm) return json(res, 200, { ok: true, warming: true });
    const petId = body.petId;
    if (!petId) return json(res, 400, { error: '缺少 petId' });        // 关闭「不传 petId 绕过限流」匿名白嫖通道
    const pet = await getPetById(petId);
    if (!pet) return json(res, 404, { error: '宠物不存在' });
    //   /api/genai/task 轮询时就地存进这只（settleSucceededJob / settleFromStatus），领走后跟着走。
    const provisionAdmin = !pet.ownerId && isQuotaAdmin(auth.openid) && !!(await getProvisionedPet(petId));
    if (pet.ownerId !== auth.userId && !provisionAdmin) return json(res, 403, { error: '无权操作此宠物' }); // 防刷他人宠物次数

    // 按 owner 的内测码档位取会动版上限（单一事实来源 lib/quota.js）。dev 档 / 管理员 unlimited=真无限。
    await ensureSchema(); // 幂等迁移 users.beta_code（取档位依赖此列）
    const { limit, unlimited } = await videoQuotaForUser(auth.userId, auth.openid);
    const hasWorker = !!workerBase();

    // 退还额度：只在【服务端用 taskId 反查 worker 确认这次确实失败】时才 -1，且同一单只退一次。
    //   不信客户端自报失败——否则用户可"生成(+1,真烧钱)→谎称失败退还(-1)→再生成"无限刷。
    //   反查只等几秒：这个请求同样受 callContainer 15s 封顶。查不到就先不退——轮询和重开 App 时还会各结一次账，不会丢。
    if (body.refund) {
      const tid = String(body.taskId || '');
      let refunded = false;
      if (hasWorker && tid.startsWith('idle:')) {
        const st = await workerJobStatus(tid.slice(5), 6000);
        if (st.state === 'failed' || st.state === 'lost') refunded = (await refundFailedJob(tid.slice(5), st, petId)).refunded;
      }
      return json(res, 200, { ok: true, refunded, count: await currentCount(petId) });
    }

    // 🔴 「会动」生成闸（2026-10-04 · 按绑定金属牌解锁，规则见 lib/pet-unlock.js canGenerateVideo）：
    //   这只没绑牌 → locked；总闸开 → disabled；都不建任务、不派 worker、零花费。
    //   放在建任务 / 派 worker 之前、noteVideo('asked') 之前，所以被挡回的请求连「点了几次」都不算。
    //   管理员(unlimited)照常往下走，做 demo 不受影响。前端据 /api/me 每只的 videoGenOpen 决定入口；
    //   线上旧版本小程序还看得见按钮、会点进来——这道闸对它们也生效，点了也只拿到 locked、不花钱。
    if (!canGenerateVideo({ unlimited, unlocked: pet.animUnlocked && pet.giftClaimed !== false })) {
      return json(res, 200, { status: videoGenEnv().kill ? 'disabled' : 'locked' });
    }

    if (!body.imageUrl) return json(res, 400, { error: '缺少 imageUrl(图生视频输入)' });
    // 🔧 管理员这一单换视频模型（2026-10-19）：只认 ADMIN_OPENIDS + 白名单；别人带了当没带。⚠️ 出来的呼吸会照常换掉这只现在的呼吸。
    const trial = adminVideoChoice(body, isQuotaAdmin(auth.openid));
    if (trial.bad) return json(res, 400, { error: '模型不认识（只认白名单里的 Seedance）' });
    if (trial.model) console.log(`[petvideo] 管理员试模型 ${trial.model} pet=${petId}`);
    noteVideo('asked');

    // 透明会动名片：配了 worker(PETVIDEO_WORKER_URL)→只走它(产【透明】webp/gif)。没配 worker 才走下面的旧链路。
    if (hasWorker) {
      // ① 这只已经挂着一单？——上一次的回包没送到（前端说「网络开小差」），用户又点了「再试一次」，就是这种。
      //   接着等那一单，不重扣；那一单已经失败的，先退掉再开新单。
      const p = await readPending(petId);
      if (p && p.job) {
        const r = await resolvePending(petId, p, Math.min(3000, Math.max(300, budgetLeft())));
        if (r.action === 'resume') { noteVideo('resumed'); return json(res, 200, { taskId: r.taskId, count: p.count, resumed: true }); }
        if (r.action === 'wait') { noteVideo('warming'); return json(res, 200, { status: 'warming', count: p.count }); }
      }
      // ② 预扣名额 + 占位（同一条 UPDATE；连点 / 两台手机同时点只有一个能成）。
      let slot = await reserveSlot(petId, { charge: !unlimited, limit });
      if (!slot.ok) {
        const again = await readPending(petId);
        if (again && again.job) { noteVideo('warming'); return json(res, 200, { status: 'warming', count: again.count }); } // 同一刻另一个请求先占了位
        //    也没有在飞的单＝这只永远卡在「次数用完」（v91 时代超时烧掉的旧账 / 换形象清掉会动版留下的账）。
        //    退回 1 次（每只封顶 1 次）并当场重开一单；条件不中（有会动版 / 已自愈过）退不动，照旧回「用完」。
        if (!unlimited && (await selfHealStranded(petId)) !== null) {
          noteVideo('selfheal');
          slot = await reserveSlot(petId, { charge: true, limit });
        }
      }
      if (!slot.ok) {
        noteVideo('limit');
        return json(res, 200, { status: 'limit', error: `这只宠物的会动版已达生成上限（${limit} 次）`, count: await currentCount(petId) });
      }
      // ④ 派活（总时间封顶，见 WORKER_BUDGET_MS）。
      const d0 = Date.now();
      const dOpts = { deadline: t0 + WORKER_BUDGET_MS, model: trial.model };
      const jobId = await dispatchIdle(body.imageUrl, dOpts);
      if (jobId) {
        // 占位换成 jobId：用户即便关掉小程序，重开拉 /api/me 时后端会反查 worker 把结果兜底落库 / 把失败的退掉。
        //   这一步写库失败也照常把 taskId 给前端（活已经派出去了，让主人看得到）；占位两分钟后会被当成
        //   没派出去退掉——宁可白送一次，也别让人扣了次数还等个空。
        try {
          if (!(await commitSlot(petId, slot.token, jobId))) {
            // 2026-09-19 M-LOOK-VIDEO：派活这几秒里主人换了形象 → 占位已被换图那条 UPDATE 作废。
            //   把作废记录从占位换成真 jobId，前端轮询这一单时 /api/genai/task 才会回「失败」、不把旧样子存回新形象。
            if (await markStaleIfVoided(petId, slot.token, jobId)) console.warn('[petvideo] 派活期间形象换了，这一单作废');
            else console.warn('[petvideo] 占位被清掉了（不该发生），这一单照常返回');
          }
        } catch (e) { console.warn('[petvideo] 记 jobId 失败，这一单照常返回:', (e && e.message) || e); }
        noteVideo('dispatched', Date.now() - d0);
        if (provisionAdmin) await logAdminProvisionAnim({ petId, userId: auth.userId, kind: 'idle', taskId: 'idle:' + jobId });
        return json(res, 200, { taskId: 'idle:' + jobId, count: slot.count });
      }
      // 🔴 派不出去 = 这一次一帧都没生成 → 把刚扣的名额当场退回，并且【绝不】改走旧 Seedance 链路。
      //   旧链路产的是 .mp4，而宠物舞台只渲染 webp/gif（pet.wxml 只认 pet.idleAnim，全仓没有一处
      //   播放 pet.video）——落过去＝真花 Seedance 的钱、真扣一次名额，用户却一帧都看不到。
      //   这正是 08-30 之前「点了说生成好啦、可是 TA 根本不动」的来源。宁可诚实地说一句「TA 还在醒」。
      const back = await releaseSlot(petId, slot.token, !unlimited);
      // 加工厂明说不收（形象图不在我们桶里）：再等再敲也一样 → 名额已经退了，直说，别让前端一直「在醒」（2026-10-19）
      if (dOpts.rejected) { console.warn(`[petvideo] 加工厂不收这张形象图 pet=${petId}`); return json(res, 200, { status: 'source_not_supported', count: back !== null ? back : await currentCount(petId) }); }
      noteVideo('warming');
      return json(res, 200, { status: 'warming', count: back !== null ? back : await currentCount(petId) });
    }

    // 没配 worker（本地 / 旧环境）才走旧链路：原子「自增并判上限」→ 建任务 → 建不成就退回。
    let count;
    if (unlimited) {
      count = await currentCount(petId);
    } else {
      const { rows } = await sql`UPDATE pets SET video_gen_count = COALESCE(video_gen_count,0) + 1
        WHERE id = ${petId} AND COALESCE(video_gen_count,0) < ${limit} RETURNING video_gen_count`;
      if (!rows.length) { noteVideo('limit'); return json(res, 200, { status: 'limit', error: `这只宠物的会动版已达生成上限（${limit} 次）`, count: await currentCount(petId) }); }
      count = Number(rows[0].video_gen_count);
    }
    const r = await createVideoTask({ imageUrl: body.imageUrl, prompt: body.prompt || '', fast: !!body.fast });
    if (!r.ok) {
      // 建任务失败=这次没真生成 → 把刚自增的退回，不白扣用户。dev 档没自增 → 不退。
      if (!unlimited) { try { await sql`UPDATE pets SET video_gen_count = GREATEST(COALESCE(video_gen_count,0) - 1, 0) WHERE id = ${petId}`; } catch (e) {} }
      return json(res, 502, { error: r.error || '建任务失败', count: await currentCount(petId) });
    }
    if (provisionAdmin) await logAdminProvisionAnim({ petId, userId: auth.userId, kind: 'idle', taskId: r.taskId });
    return json(res, 200, { taskId: r.taskId, model: r.model, mock: !!r.mock, count });
  } catch (e) { return error(res, e); }
}
