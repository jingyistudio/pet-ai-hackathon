// POST /api/genai/image · 图生图(Seedream)
// 同步: body { imageBase64|imageUrl, rerollReason? } → { url, model, tokens, mock }
//   ⚠️ body.tier / body.style 已废弃(2026-08-30)：全仓只有一份出图口令(image-cn-v1)，
//   用哪个模型/尺寸由 provider.js 的出图阶梯决定，前端说了不算。收到也忽略。
// 周边 mockup: body { mode:'mockup', petId(必填·须本人名下), productType:'baseball_cap'|'figurine'|'keychain'|'stickers', async?, force? }
//   → 宠物形象图 + 产品底图 双图出商品效果图；按 用户+petId+SKU 缓存(命中回 {url,cached:true})；存 COS+AIGC角标，不抠图。
//   鉴权：必须登录 + 只能给自己的宠物做（每次真出图都是全仓最贵的一次调用），force 只跳过缓存、不跳过限流。
// 异步(推荐): body { ..., async:true } → { taskId }；再 GET ?taskId= 轮询 → { status:'running'|'done'|'error', url }
//   微信 callContainer 对"一个请求挂 8 秒等出图"会报 -606001 系统错误（云通道扛不住长请求）。
//   异步把它拆成"秒回 taskId + 快速轮询"，每次请求都很短，彻底避开 -606001。
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { generateImage, generateProductMockup } from '../../lib/genai/index.js';
import { getPetById } from '../../lib/pets.js';
import { fetchWithTimeout } from '../../lib/fetch-timeout.js';
import { ensureSchema } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { consumeImageQuota, refundImageQuota, isQuotaAdmin } from '../../lib/quota.js';
import { adminImageChoice } from '../../lib/genai/model-choice.js'; // 管理员这一单换模型试（2026-10-19）
import { entryCredential, tagUsableForEntry, ENTRY_REQUIRED, TAG_TAKEN } from '../../lib/entry-ticket.js';
import { persistAndMatte } from '../../lib/genai/persist.js';
import { warmupRembgService } from '../../lib/image-rembg.js';
import { warmupPetvideoWorker } from '../../lib/petvideo-warmup.js';
// 每一次发起（成功 / 失败 / 额度拦下）落一行 genai_image_log（2026-09-07）：出图失败率此前统计不出来，
//   generating→candidate 那 21% 只能猜。永不 reject，写库失败不阻断出图。
import { logImageResult } from '../../lib/genai/image-log.js';
import { checkPhotoBeforeGen } from '../../lib/pet-photo-gate.js'; // 出图前「是不是宠物」闸（2026-09-14 · 人脸宠物）

const __dirname = dirname(fileURLToPath(import.meta.url));
// 周边产品参考底图（服务端内置，按 SKU → 文件）。喂 Seedream 做 mockup 的第二张图。
// ⚠️ 新增一个 SKU 要三处一起加，少一处就是 400 / 口令报错：
//   ① 本表 + lib/genai/product-refs/ 放底图  ② lib/prompts/product-mockup-v1.md 加「SKU 补充」段（标题必须含 productType）
//   ③ miniprogram/utils/products.js 给该商品加 mockupSku（前端「看我的版本」入口才出现）
const PRODUCT_REFS = { baseball_cap: 'baseball_cap.jpg', figurine: 'figurine.jpg', keychain: 'keychain.jpg', stickers: 'stickers.jpg' };
async function productRefDataUrl(productType) {
  const f = PRODUCT_REFS[productType];
  if (!f) return null;
  const buf = await readFile(join(__dirname, '../../lib/genai/product-refs/', f));
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}

// 「哪里还不够像 TA」→ 追加进出图口令的那一句（注入 image-cn-v1 的 {{FIX}} 占位符）。
//   🔴 id 必须与 miniprogram/pages/candidate/candidate.wxml 里六颗 chip 的 data-id 逐字一致
//      （wxml 那六个 data-id 是唯一生效处；candidate.js 顶部那份 REROLL_REASONS 是死代码，别照它改）。
//   🔴 一律写【肯定句】、不加负面词：火山 Seedream 4.x 的 /images/generations 没有 negative_prompt 通道
//      （provider.js 实际只传 model/prompt/image/size/response_format/watermark 六个字段），
//      负面词只能挤进本已很长的正向口令里，而扩散模型对正向 prompt 里的否定处理本来就弱。
//      所以每一句都写成「以参考图为准、逐项复刻」。
//   🔴 只准加强身份约束，不许引入新的风格化要求——否则会和口令里"先做到像"那段打架。
const FIX_CLAUSES = {
  fur:  '【本次重点修正】毛色与花纹只以参考图为准：底色的明暗冷暖、每一块斑纹的位置形状与面积、'
      + '胸口/四肢/面部的白斑范围逐处对齐照片；用该品种的常见配色替代是错的，花纹保持照片里原本的不规整与左右不对称。',
  face: '【本次重点修正】面部严格按参考图这一只的真实结构还原：吻部长短、鼻梁宽窄、两眼间距、'
      + '脸颊是圆钝还是瘦长、额头到鼻尖的线条、脸上花纹分布，全部以照片为准；'
      + '可爱只体现在神情上，五官的位置与比例保持照片里的原样。',
  body: '【本次重点修正】体型严格按参考图还原：胖瘦、躯干长短、四肢粗细与长度、脖颈粗细、'
      + '尾巴长度与蓬松度、毛长造成的轮廓，都按照片来；瘦的保持瘦、长身的保持长身。',
  eyes: '【本次重点修正】眼睛按参考图这一只的真实特征还原：虹膜颜色与深浅、眼型（圆/杏仁/微吊）、'
      + '眼睛在脸上的大小占比与两眼间距、眼周深色眼线与斑块位置，全部以照片为准；'
      + '保持看向镜头，眼睛大小维持照片里的比例。',
  style:'【本次重点修正】整体更贴近参考图的真实样子：保留照片里的毛发质感、真实固有色与自然神态，'
      + '风格化幅度收到最低，先做到像，再谈萌。',
  other:'【本次重点修正】以参考图为唯一依据，把这一只的辨识特征整体加强一档：毛色花纹分布、'
      + '五官位置与比例、体型胖瘦、毛发长短逐项对照照片复刻，风格化幅度比上一版收一点，'
      + '优先做到一眼认出就是照片里这一只。',
};

// 出图任务内存表（单实例容器内有效）。taskId → { status, url, model, tokens, mock, error, ts }
const TASKS = new Map();
function cleanupTasks() {
  const now = Date.now();
  for (const [k, v] of TASKS) if (now - v.ts > 600000) TASKS.delete(k); // 10 分钟过期
}

// persistAndMatte 已抽到 lib/genai/persist.js（2026-07-28 T-HANDOFF）：
//   商家交宠录入要在服务端为预置宠物出图并落库，必须复用同一条持久化链路（抠图/压缩/存储键规则不能分叉）。
//   ⚠️ 周边商品图(persistMockup)仍在本文件、仍烧 AIGC 角标，两者不要混。

// 「不像宠物」对用户说的那一句：POST 当场拦下和后台判出来拦下（contract-3）共用，别分叉。
const NOT_PET_MSG = '这张照片里好像没有小动物，换一张 TA 的照片试试～';

// 后台出图：不阻塞响应，结果写入 TASKS，由前端轮询取走。
// quota={ userId, unlimited, rerollLeft, usedFreeCreate }：出图成本闸门已在 POST 时原子自增；
//   这里若生成真失败要把它退回（不白扣）——usedFreeCreate 标出当时扣的是哪个池子，退错池子会导致
//   「前 3 只免费」和「改样子」两个计数对不上。rerollLeft 透传给前端候选页显示「剩 N 次」。
//   dev 档(unlimited)没自增 → 失败不退。
// logCtx={ mode, rerollReason, petId }：随日志行落库的上下文（见 lib/genai/image-log.js），不参与出图。
// petGateLater（2026-09-19 · contract-3）：POST 里「是不是宠物」没在 8 秒内判完时，识别转到后台接着判，
//   这里拿到的就是它（只会 resolve，最多 30 秒，见 lib/pet-photo-gate.js）。和出图并行跑；
//   出图成了、写「完成」之前先看它——不像宠物就判这次失败（code:'not_pet'）并退回次数，图不交出去。
// trial（2026-10-19）＝{ model, size }：管理员这一单换模型试（lib/genai/model-choice.js）；线上用户永远是空的。
async function runImageTask(taskId, imageRef, extra, quota, logCtx, petGateLater, trial) {
  const t0 = Date.now();
  quota = quota || {};
  const logBase = Object.assign({ taskId, userId: quota.userId || null }, logCtx || {});
  try {
    const r = await generateImage({ imageRef, extra, ...(trial || {}) });
    if (!r.ok) {
      if (quota.userId && !quota.unlimited) await refundImageQuota(quota.userId, quota.usedFreeCreate); // 没真生成 → 退回这次自增
      // 2026-09-19 create-10：失败原因的 code 一起写进任务表、轮询原样带回（如 content_blocked＝这张照片被出图模型拦了，
      //   换几次都一样，前端下一版据此请他换照片，别再说「网络波动、重试就好」）。老前端不认这个字段，不受影响。
      TASKS.set(taskId, { status: 'error', error: r.error || '生成失败', code: r.code || '', ts: Date.now() });
      console.error(`[genai/image] 任务 ${taskId} ✗ ${Date.now() - t0}ms err=${r.error}`);
      await logImageResult({ ...logBase, ok: false, rung: r.rung, attempts: r.attempts, ms: Date.now() - t0, model: r.model, errorCode: r.code || 'generate_failed', errorMsg: r.error });
      return;
    }
    if (petGateLater) {
      const g = await petGateLater;
      if (!g.ok) {
        if (quota.userId && !quota.unlimited) await refundImageQuota(quota.userId, quota.usedFreeCreate); // 不像宠物＝这次不算，退回
        // 老前端（1.2.2 / 1.2.3）轮询到 error 显示「这次没画出来」；下一版认 code==='not_pet' 引导换照片。
        TASKS.set(taskId, { status: 'error', code: 'not_pet', reason: g.reason, error: NOT_PET_MSG, ts: Date.now() });
        console.log(`[genai/image] 任务 ${taskId} 后台判出照片不像宠物（${g.reason}），图不交出去`);
        await logImageResult({ ...logBase, ok: false, attempts: r.attempts || 1, ms: Date.now() - t0, model: r.model, errorCode: 'not_pet', errorMsg: `${g.reason}(late)` });
        return;
      }
    }
    // 落稳定存储 + 抠透明背景 + AIGC 角标（异步路径同样应用，否则前端拿到火山临时 URL=带背景/真机空白/慢）。
    // 在后台任务里跑、不阻塞 POST 响应；前端轮询期间多等几秒拿到的是【透明稳定】图。
    const url = await persistAndMatte(r.url, r.mock);
    TASKS.set(taskId, { status: 'done', url, model: r.model, tokens: r.tokens, mock: !!r.mock, rerollLeft: quota.rerollLeft, ...(r.trial ? { size: r.size } : {}), ts: Date.now() });
    console.log(`[genai/image] 任务 ${taskId} ✓ ${Date.now() - t0}ms model=${r.model}`);
    await logImageResult({ ...logBase, ok: true, rung: r.rung || 'primary', attempts: r.attempts || 1, ms: Date.now() - t0, model: r.model, mock: !!r.mock });
  } catch (e) {
    if (quota.userId && !quota.unlimited) await refundImageQuota(quota.userId, quota.usedFreeCreate); // 异常=没真生成 → 退回
    TASKS.set(taskId, { status: 'error', error: (e && e.message) || 'error', ts: Date.now() });
    console.error(`[genai/image] 任务 ${taskId} ✗ 异常`, e && e.message);
    await logImageResult({ ...logBase, ok: false, attempts: 0, ms: Date.now() - t0, errorCode: 'exception', errorMsg: e && e.message });
  }
}

// 周边 mockup 临时 URL → 落稳定存储(COS) + 烧 AIGC 角标（不抠图，保留完整商品图）。存到确定 key 供缓存复用。
async function persistMockup(rawUrl, mock, cacheKey) {
  if (mock || !rawUrl || process.env.STORAGE_PERSIST_GENAI !== '1') return rawUrl;
  try {
    const storage = (await import('../../lib/storage/provider.js')).default;
    const src = await fetchWithTimeout(rawUrl, {}, 20000);
    let buf = Buffer.from(await src.arrayBuffer());
    let contentType = src.headers.get('content-type') || 'image/png';
    try {
      const { burnAigcLabel } = await import('../../lib/aigc-label.js');
      buf = await burnAigcLabel(buf); contentType = 'image/png';
    } catch (e) { console.warn('[genai/mockup] AIGC 角标失败:', e && e.message); }
    return (await storage.put(cacheKey, buf, { contentType })).url;
  } catch (e) { console.warn('[genai/mockup] 持久化失败，回退临时 URL：', e && e.message); return rawUrl; }
}

// 后台 mockup 出图：不阻塞响应，结果写入 TASKS。
async function runMockupTask(taskId, petImageRef, productType, cacheKey) {
  const t0 = Date.now();
  try {
    const productRefImage = await productRefDataUrl(productType);
    if (!productRefImage) { TASKS.set(taskId, { status: 'error', error: '未知产品类型', ts: Date.now() }); return; }
    const r = await generateProductMockup({ petImageRef, productRefImage, productType });
    if (!r.ok) {
      TASKS.set(taskId, { status: 'error', error: r.error || '生成失败', ts: Date.now() });
      console.error(`[genai/mockup] 任务 ${taskId} ✗ ${Date.now() - t0}ms err=${r.error}`);
      return;
    }
    const url = await persistMockup(r.url, r.mock, cacheKey);
    TASKS.set(taskId, { status: 'done', url, model: r.model, tokens: r.tokens, mock: !!r.mock, ts: Date.now() });
    console.log(`[genai/mockup] 任务 ${taskId} ✓ ${Date.now() - t0}ms sku=${productType}`);
  } catch (e) {
    TASKS.set(taskId, { status: 'error', error: (e && e.message) || 'error', ts: Date.now() });
    console.error(`[genai/mockup] 任务 ${taskId} ✗ 异常`, e && e.message);
  }
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  // 轮询：GET ?taskId= → 任务状态/结果（每次秒回，不触发云通道长请求超时）
  if (req.method === 'GET') {
    const id = (req.query && req.query.taskId) || '';
    const t = id && TASKS.get(id);
    if (!t) return json(res, 200, { status: 'unknown' });
    // rerollLeft=后端权威「重新生成剩余次数」，前端候选页据此显示「剩 N 次」（不再写死 1）。
    // code（2026-09-19 create-10 / contract-3）：失败时为什么失败（content_blocked / not_pet …），老前端不认、忽略即可。
    return json(res, 200, { status: t.status, url: t.url || null, model: t.model, tokens: t.tokens, mock: !!t.mock, rerollLeft: t.rerollLeft, error: t.error, code: t.code || undefined, size: t.size || undefined });
  }

  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const t0 = Date.now();
  try {
    // 宠物形象出图：下方已加 requireAuth + 按内测码分级的成本闸门（lib/quota.js）。
    const body = await readJson(req);

    // ── 周边产品 mockup 模式：宠物形象图 + 产品底图 → 商品效果图（用户点「看我的版本」才触发）──
    if (body.mode === 'mockup') {
      // 🔴 鉴权 / 归属 / 限流（2026-08-06 补鉴权，2026-08-07 体检补齐其余）：
      //   每次真出图 = 全仓最贵的 Seedream 双图（90s 超时档）。此前唯一的护栏是「petId+SKU 缓存」，
      //   而 force:true 就绕过它 → 登录用户即可无限烧；且拿到的 petId 不校验归属 → 能用别人分享出来
      //   的 petId 生成，还会把成品覆盖到对方的缓存键上（串台）。
      await ensureSchema(); // requireAuth 落库 + 限流表都要它（幂等，跑过即直接返回）
      const auth = await requireAuth(req);
      const productType = body.productType;
      if (!PRODUCT_REFS[productType]) return json(res, 400, { error: `未知 productType（${Object.keys(PRODUCT_REFS).join('/')}）` });
      // 宠物形象图【只认本人名下的 petId】，服务端按 id 取权威 imageUrl。
      //   ⚠️ 原来还有一条 body.imageUrl 兜底，已删：留着它等于「不传 petId 照样能出图」，
      //   鉴权和归属校验全白做。前端 product.js 两处调用一直都带 petId，正常路径不受影响。
      const petId = String(body.petId || '').trim();
      if (!petId) return json(res, 400, { error: '缺少 petId' });
      const pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: '宠物不存在' });
      if (pet.ownerId !== auth.userId) return json(res, 403, { error: '无权操作此宠物' }); // 防替别人烧钱 / 覆盖别人的成品
      // ⚠️ resolveStoredMediaUrl(null) 会把空图兜底成【官方咪咪头像】，直接用 pet.imageUrl 会拿官方猫去做帽子
      //   （既花钱又不是他家宝贝）。imageUrlRaw 是未兜底的原始值，用它判「到底有没有图」。
      const petImageRef = pet.imageUrlRaw ? pet.imageUrl : '';
      if (!petImageRef) return json(res, 200, { status: 'no_pet_image', reason: 'no_pet_image', error: '先给 TA 做一个专属形象，就能看做成周边的样子啦' });
      //   ① 同一只宠物 + 同一产品 → 永远命中缓存，点 N 次只生成 1 次。
      //   ② 用户即使后来重做了数字形象，也【不自动重做周边】，仍显示已生成的那张；
      //      要更新到新形象需用户显式 force 触发。
      //   前缀带 userId：宠物可以转让（api/pet/transfer.js），只按 petId 分键会让新主人直接继承、
      //   甚至覆盖前主人的那张成品图。
      const cacheKey = `genai/mockup/${auth.userId}/${petId}-${productType}.png`;
      // 旧键（2026-08-07 之前生成的都在这）：只读兼容，命中就直接用，免得老用户被迫重做一次=白花钱。
      //   走到这一步已确认这只宠物属于当前用户，读旧键不会串台。等老图自然淘汰后可以删掉这行。
      const legacyKey = `genai/mockup/${petId}-${productType}.png`;
      // 查缓存：checkOnly（进页静默查）或 普通非 force 进入，命中即回那张（绝不重新生成）。
      if ((body.checkOnly || !body.force) && process.env.STORAGE_PERSIST_GENAI === '1') {
        try {
          const storage = (await import('../../lib/storage/provider.js')).default;
          for (const k of [cacheKey, legacyKey]) {
            const existing = await storage.get(k);
            if (existing && existing.length) {
              console.log(`[genai/mockup] 缓存命中 ${k}`);
              return json(res, 200, { url: storage.publicUrl(k), cached: true });
            }
          }
        } catch (e) { console.warn('[genai/mockup] 缓存查询失败:', e && e.message); }
      }
      // checkOnly = 只查不生成（进商品页静默查「是否已做过」，没做过就不生成、不花钱，前端再显示按钮）
      if (body.checkOnly) return json(res, 200, { cached: false });
      // ── 成本闸门：走到这里才是真要花钱（缓存没命中，或用户显式 force 重做）。
      //   force 只跳过缓存，【绝不跳过这道闸】——闸放在缓存查询之后，正常浏览命中缓存不消耗额度。
      //   为什么用限流而不是额度池：lib/quota.js 的 image 池是「重画宠物形象」的次数，挪来记周边预览
      //   会让用户做一次帽子预览就少一次改形象的机会（不合理）。给 mockup 单独记账见交付说明。
      //   同样只按用户限、不按 IP：云托管出口 IP 可能全员共用，按 IP 限会误伤所有人。
      try {
        await assertRateLimit({ scope: 'mockup_gen_user_h', subject: auth.userId, limit: 8, windowSeconds: 3600 });
        await assertRateLimit({ scope: 'mockup_gen_user_d', subject: auth.userId, limit: 20, windowSeconds: 86400 });
      } catch (e) {
        if (e && e.status === 429) {
          console.warn(`[genai/mockup] 限流拦截 user=${auth.userId} sku=${productType} pet=${petId}`);
          return json(res, 429, { status: 'rate_limited', reason: 'rate_limited', error: '刚给 TA 定制过啦，先歇一会儿再来试试吧' });
        }
        throw e; // 限流表异常等 → 照常抛给上面的 error()，绝不当成"通过"放行
      }
      // 异步（推荐）：秒回 taskId，后台出图，前端轮询（同图生图，避开 -606001）。
      if (body.async) {
        cleanupTasks();
        const taskId = 'mk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
        TASKS.set(taskId, { status: 'running', ts: Date.now() });
        console.log(`[genai/mockup] →异步建任务 ${taskId} sku=${productType} pet=${petId}`);
        setImmediate(() => runMockupTask(taskId, petImageRef, productType, cacheKey));
        return json(res, 200, { taskId });
      }
      // 同步：直接出图（~40s，仅供直连测试，前端走异步）。
      console.log(`[genai/mockup] →出图(同步) sku=${productType}`);
      const productRefImage = await productRefDataUrl(productType);
      const mr = await generateProductMockup({ petImageRef, productRefImage, productType });
      if (!mr.ok) return json(res, 502, { error: mr.error || '生成失败' });
      const murl = await persistMockup(mr.url, mr.mock, cacheKey);
      return json(res, 200, { url: murl, model: mr.model, tokens: mr.tokens, mock: !!mr.mock });
    }

    const imageRef = body.imageUrl || body.imageBase64;
    if (!imageRef) return json(res, 400, { error: '缺少 imageUrl / imageBase64' });
    // 🔴 用户在候选页点的「哪里还不够像 TA」→ 只认六个固定 id、服务端查表出句子。
    //   ① 绝不把前端字符串拼进口令（原来的 `body.extra` 就是未经任何校验的自由文本，
    //      cn-v1 抛错走 legacy 时会被 buildImagePrompt 原样拼进 prompt —— 这一改顺手把那个洞堵了）；
    //   ② 认不出的 id / 没点 chip → '' → 口令里的 {{FIX}} 替换成空串，不追加任何句子。
    //      这也是刻意留的线上对照组：「有理由重掷」vs「无理由重掷」的保存率差异，零成本自然攒数据。
    const rerollReason = String(body.rerollReason || '').trim();
    const extra = FIX_CLAUSES[rerollReason] || '';
    // 日志上下文（genai_image_log）：first=新宠物第一张 / reroll=候选页点了「哪里不像」重掷 / again=其余（重画/换照片/再试）。
    //   petId 目前前端不传（留位），传了也只当字符串记、不参与任何校验或出图。
    const logCtx = {
      mode: body.isNewPetFirstShot ? 'first' : (FIX_CLAUSES[rerollReason] ? 'reroll' : 'again'),
      rerollReason: FIX_CLAUSES[rerollReason] ? rerollReason : '',
      petId: typeof body.petId === 'string' ? body.petId.slice(0, 64) : '',
    };

    // ── 重新生成形象 成本闸门（按内测码分级，后端权威，见 lib/quota.js）──
    //   ⚠️ 仅「宠物形象」出图路走此闸门；上面的周边 mockup 模式已在前面 return，不受影响。
    //   鉴权：必须登录（云托管注入 openid）。没登录态 → 401，关闭匿名白嫖/烧钱通道（原本无任何拦截=无限）。
    //   原子「自增并判上限」：超限 → {status:'limit'}；dev 档(unlimited) → 跳过自增、直接放行。
    await ensureSchema();
    const auth = await requireAuth(req); // 抛 401（error() 据 err.status 返回，非 500），前端生成流回退失败态。
    //   只认 ADMIN_OPENIDS；别人带了 model / size 一律当没带。管理员带了认不得的 → 400 直说，别默默用默认模型出、让人以为试的是新模型。
    const trial = adminImageChoice(body, isQuotaAdmin(auth.openid));
    if (trial.bad) return json(res, 400, { error: trial.bad === 'size' ? '尺寸不认识（1K / 1.5K / 2K / 3K / 4K 或 宽x高）' : '模型不认识（只认 doubao-seedream-*）' });
    if (trial.model || trial.size) { logCtx.mode = 'trial'; console.log(`[genai/image] 管理员试模型 model=${trial.model || '(默认)'} size=${trial.size}`); }
    // 🔴 入场券（2026-10-07 · lib/entry-ticket.js）：「新宠物的第一张」先看他能不能建档，放在识别和扣额度前面——
    //   不然没牌的人会先花掉出图额度（和我们的出图钱），到「就是 TA」那步才被建宠物接口拦下。
    //   开关没开 → 直接放行，和以前一模一样。改样子 / 重画（不是第一张）不闸。
    if (body.isNewPetFirstShot) {
      const entry = await entryCredential({ userId: auth.userId, openid: auth.openid });
      if (!entry.allowed && !(await tagUsableForEntry(body.entryTagId, auth.userId))) {
        const why = body.entryTagId ? TAG_TAKEN : ENTRY_REQUIRED;
        logImageResult({ ...logCtx, userId: auth.userId, ok: false, attempts: 0, ms: 0, errorCode: why.code, errorMsg: '' });
        return json(res, 200, { status: why.code, ...why });
      }
    }
    //   人像照被直接画成了宠物（广场那只长人脸的 ohn）。前端开关随下一版打开；这道后台闸管住旧版本和绕过前端的请求。
    //   只拦「画面里没有动物」「主体是人」（lib/pet-photo-gate.js decidePetPhoto）；识别出错 / 超时 → 放行并计数（/healthz petCheck）。
    //   放在额度闸前面：被拦下的照片不扣次数。旧版本前端收到没有 taskId 的回包会走「这次没画出来 · 换照片」失败态。
    //   🔴 2026-09-19 contract-3：8 秒内没判完不再直接放行（线上 5 次里 3 次就这么放过去了）——defer:true 让识别
    //   在后台接着判（同一个请求，不重发），和出图并行；runImageTask 写「完成」之前先看结果，不像宠物就判失败、退次数。
    const petCheck = await checkPhotoBeforeGen(imageRef, { species: body.species, defer: true });
    if (!petCheck.ok) {
      console.log(`[genai/image] 用户 ${auth.userId} 的照片不像宠物（${petCheck.reason}），不画`);
      logImageResult({ ...logCtx, userId: auth.userId, ok: false, attempts: 0, ms: Date.now() - t0, errorCode: 'not_pet', errorMsg: petCheck.reason });
      return json(res, 200, { status: 'not_pet', reason: petCheck.reason, error: NOT_PET_MSG });
    }
    const petGateLater = petCheck.deferred ? petCheck.later : null;
    // isNewPetFirstShot：这次生成是不是「一只还没落库的新宠物的第一张」——由前端按 create.js 的
    // mode 算好传来（generating.js），决定 free 档走「前 3 只免费」还是「改样子」共享池子（lib/quota.js）。
    // openid：管理员（ADMIN_OPENIDS）不看码、直接无限（lib/quota.js isQuotaAdmin）。
    const gate = await consumeImageQuota(auth.userId, { isNewPetFirstShot: !!body.isNewPetFirstShot, openid: auth.openid });
    if (!gate.ok) {
      console.log(`[genai/image] 用户 ${auth.userId} 出图超限(${gate.count}/${gate.limit}, 档=${gate.tier})，拒绝`);
      // 文案单一事实来源在这里（前端只负责显示）：新朋友额度用完 ≠ 内测码额度用完，
      // 两种情况的心情完全不同，不能共用一句「次数已用完」。
      const isFree = gate.tier === 'free';
      // 额度拦下也算一次「发起」：用户在 generating 页看到的是「次数用完」，没有这一行就分不清「出图失败」和「被拦」
      logImageResult({ ...logCtx, userId: auth.userId, ok: false, attempts: 0, ms: 0, errorCode: 'quota_limit', errorMsg: `tier=${gate.tier} ${gate.count}/${gate.limit}` });
      return json(res, 200, {
        status: 'limit',
        limitTier: gate.tier,
        limitTitle: isFree ? '想再做一张？' : '生成次数用完啦',
        error: isFree
          ? '每位新朋友的免费额度已经用完啦。输入内测码就能继续生成～'
          : '当前内测码的生成额度已用完。输入审核/体验补充码后，可以继续用这张照片生成。',
        imageGenCount: gate.count, imageGenLimit: gate.limit, rerollLeft: 0,
      });
    }
    const quota = { userId: auth.userId, unlimited: gate.unlimited, rerollLeft: gate.rerollLeft, usedFreeCreate: gate.usedFreeCreate };

    // 兜底再叫醒一次抠图服务（validate 那发通常已叫过，节流内直接跳过）：
    //   出图的 25-90s 正好当它的冷启动时间，persistAndMatte 抠图时就不撞 60s 首发超时了。
    warmupRembgService();
    // 顺手叫醒 petvideo worker：刚做完形象的人，下一步大概率就是「让 TA 动起来」——
    //   等他走到宠物主页点那个按钮时（通常几分钟后），加工厂已经是热的。
    warmupPetvideoWorker();

    // 异步：秒回 taskId，后台出图，前端轮询。避开微信 callContainer 对长请求的 -606001。
    if (body.async) {
      cleanupTasks();
      const taskId = 'img-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      TASKS.set(taskId, { status: 'running', rerollLeft: gate.rerollLeft, ts: Date.now() });
      const srcLabel = /^https?:/i.test(String(imageRef)) ? '(url)' : 'base64';
      console.log(`[genai/image] →异步建任务 ${taskId} src=${srcLabel} 余=${gate.rerollLeft}`);
      // 关键：用 setImmediate 把出图推到"响应发出之后"才开始 —— 保证 POST 立刻秒回 taskId，
      // 出图(8s)绝不阻塞这个响应（否则 POST 仍会久挂、照样 -606001）。
      setImmediate(() => runImageTask(taskId, imageRef, extra, quota, logCtx, petGateLater, (trial.model || trial.size) ? { model: trial.model, size: trial.size } : null));
      return json(res, 200, { taskId, imageGenCount: gate.count, imageGenLimit: gate.limit, rerollLeft: gate.rerollLeft });
    }

    // 同步（兼容旧前端 / 直连测试）：直接把 base64/URL 交给火山 Seedream 出图。
    const srcLabel = /^https?:/i.test(String(imageRef)) ? String(imageRef).slice(0, 80) : 'base64';
    console.log(`[genai/image] →出图(同步) src=${srcLabel}`);
    const r = await generateImage({ imageRef, extra, ...((trial.model || trial.size) ? { model: trial.model, size: trial.size } : {}) });

    if (!r.ok) {
      if (!gate.unlimited) await refundImageQuota(auth.userId, gate.usedFreeCreate); // 没真生成 → 退回这次自增，不白扣
      console.error(`[genai/image] ✗ 失败 总耗时${Date.now() - t0}ms err=${r.error}`);
      await logImageResult({ ...logCtx, taskId: 'sync', userId: auth.userId, ok: false, rung: r.rung, attempts: r.attempts, ms: Date.now() - t0, model: r.model, errorCode: r.code || 'generate_failed', errorMsg: r.error });
      return json(res, 502, { error: r.error || '生成失败', code: r.code || undefined });
    }
    // 同步路（直连测试 / 老前端）也要看后台那道「是不是宠物」的结果（contract-3），口径同 runImageTask。
    if (petGateLater) {
      const g = await petGateLater;
      if (!g.ok) {
        if (!gate.unlimited) await refundImageQuota(auth.userId, gate.usedFreeCreate);
        await logImageResult({ ...logCtx, taskId: 'sync', userId: auth.userId, ok: false, attempts: r.attempts || 1, ms: Date.now() - t0, model: r.model, errorCode: 'not_pet', errorMsg: `${g.reason}(late)` });
        return json(res, 200, { status: 'not_pet', reason: g.reason, error: NOT_PET_MSG });
      }
    }

    // 落稳定存储 + 抠透明背景 + AIGC 角标（与异步路径共用 persistAndMatte）。
    const url = await persistAndMatte(r.url, r.mock);
    console.log(`[genai/image] ✓ 成功 总耗时${Date.now() - t0}ms mock=${!!r.mock} model=${r.model}`);
    await logImageResult({ ...logCtx, taskId: 'sync', userId: auth.userId, ok: true, rung: r.rung || 'primary', attempts: r.attempts || 1, ms: Date.now() - t0, model: r.model, mock: !!r.mock });
    return json(res, 200, { url, model: r.model, tokens: r.tokens, mock: !!r.mock, imageGenCount: gate.count, imageGenLimit: gate.limit, rerollLeft: gate.rerollLeft });
  } catch (e) {
    console.error(`[genai/image] ✗ 异常 总耗时${Date.now() - t0}ms`, e && e.stack ? e.stack : e);
    return error(res, e);
  }
}
