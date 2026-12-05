// 火山方舟 AI 生成适配层（收口）——【中国市场】图像/视频供应商。换供应商只改本文件。
//   市场分流见 lib/market.js：china→Seedream/Seedance(本文件, 已算法备案)；
//   overseas→Nano Banana(lib/gemini-image.js)/Kling(lib/kling-video.js)，由 feature/h5-overseas 接入。
//   ⚠️ 海外模型(Gemini 等)严禁接入中国小程序用户侧链路（合规红线）。
//   图像: Seedream(图生图)   视频: Seedance(图生视频, 异步任务)
//   未配置 ARK_API_KEY 时走 mock 占位（视频额度未开/本地无 key 时可跑通流程）。
// 合规: 评估/内部调试走授权(免费返还)路径; 外测/上线前 PM 须在方舟「授权管理」主动撤销协作奖励授权, 生产零采集。
import crypto from 'node:crypto';
import { loadPrompt, loadMockupPrompt } from '../prompts.js';
import { fetchWithTimeout, isAbort } from '../fetch-timeout.js';
import { shouldFallbackModel, fallbackReason } from '../seedance-fallback.js';
import { noteArkError } from '../ark-arrears.js';
import { defaultImageSize } from './model-choice.js';
import { volcMarkStats } from './volc-mark.js';
import { noteImgTiming, imgTimingStats } from './img-timing.js';

const BASE = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
const KEY = process.env.ARK_API_KEY || '';
// 火山请求超时：默认 25s（出图正常十几秒，留余量）。出网不通时不会一直挂起，会快速失败 + 日志写明「超时」。
const TIMEOUT = Number(process.env.ARK_TIMEOUT_MS || 25000);
// 周边 mockup 双图 @2048 出图较慢（实测 ~40s），单独给更长超时；跑在后台异步任务里不阻塞响应。
const MOCKUP_TIMEOUT = Number(process.env.ARK_MOCKUP_TIMEOUT_MS || 90000);
// 出图【单次尝试】超时。实测 image-cn-v1 单图 @2048 = 13.8~31.3s（2026-08-30 本机 8 次成功样本），
// 60s ≈ 实测最慢的 2 倍，够宽；卡过这条线基本就是挂住了，早点掐掉换下一发比死等划算。
// ⚠️ 原值 90s 是「只有一发」时代的写法：一发挂满 90s，用户那 150s 轮询窗口就只剩抠图的份，
//   没有任何余量再试一次。现在改成「单次 60s + 总预算 IMG_DEADLINE」，见下面出图阶梯。
const IMG_TIMEOUT = Number(process.env.ARK_IMG_TIMEOUT_MS || 60000);
// 出图【总预算】：三发加起来最多花这么久，超了就不再开新的一发。
// 怎么来的：前端 generating.js 轮询 100×1.5s=150s（GEN_TIMEOUT 160s），出图之后还要抠图
//   （persistAndMatte 取图 15s + rembg 常温一发 ~25s）。150 − 35 ≈ 115s 留给出图，
//   再多就是「后端其实画出来了，前端已经判死」——那次额度和钱都白花。
//   ⚠️ 改前端那两个数的人，必须回来同步这里。
const IMG_DEADLINE = Number(process.env.ARK_IMG_DEADLINE_MS || 115000);
// 管理员「这一单换模型」那一发等多久（只管试模型，见 generateImage）。
const TRIAL_IMG_TIMEOUT = Number(process.env.ARK_IMG_TRIAL_TIMEOUT_MS || 120000);
// 预算只剩这么点就别开新的一发了（开了也画不完，白扣一次钱）。
const IMG_MIN_ATTEMPT = Number(process.env.ARK_IMG_MIN_ATTEMPT_MS || 20000);
//   4.5 / 4.0 在火山第十批下线名单里（EOS 2026-11-24 14:00，「不会自动迁移」），这次一起换掉。
//   💰 官方价（2026-11-16 价格页）：5.5 @1.5K ¥0.13 + 参考图 ¥0.05 ≈ ¥0.18 / 张；flash 每张 ¥0.12（2K 和 1.5K 同价，参考图免费）。
//   ⏱ 11-16 实测（发出到拿到抠好的透明图）：5.5 @1536 18–24 秒（5/5 在 60 秒内）；flash @2048 22–27 秒。
//   🔴 环境变量【换了新名字】ARK_MODEL_IMG_MAIN / ARK_MODEL_IMG_SWAP：云托管里旧的 ARK_MODEL_SEEDREAM_45 / _40 可能设过值，
//      沿用老名字的话光改这里的默认值不生效（加工厂 10-19 就被 SEEDANCE_MODEL 这样盖住过）；换新名字后旧值自动不起作用。
//      /healthz 的 img.model 报 main / mainFrom / swap / swapFrom（模型名 + env/default，外加尺寸），部署完一条 curl 就知道生效没有。
//      这两个变量平时【留空】就好（走下面的默认值）；设了值以后再改代码默认值就又不生效了。
//   🔁【主力 / 兜底对调只改这一处】：把下面两行的默认模型对调（或者在云托管设这两个环境变量）就行——
//      尺寸跟着【模型】走、不跟着位置走（model-choice.js defaultImageSize：5.5 → 1536²，flash 及其它 → 2048²），
//      所以对调后 flash 主力自动 @2048、5.5 兜底自动 @1536，阶梯和统计都不用动。
const IMG_MAIN_DEFAULT = 'doubao-seedream-5-5-261028';        // 主力：Seedream 5.5 @1536x1536
const IMG_SWAP_DEFAULT = 'doubao-seedream-5-0-flash-260915';  // 兜底（换模型那一发）：Seedream 5.0 flash @2048x2048
const MODEL = {
  imgMain: process.env.ARK_MODEL_IMG_MAIN || IMG_MAIN_DEFAULT,
  imgSwap: process.env.ARK_MODEL_IMG_SWAP || IMG_SWAP_DEFAULT,
  // （2026-11-16 删掉 vid10pf / vid10p：1.0-pro-fast / 1.0-pro 在第十批下线名单里（11-24 关停），全仓已没有地方用它们。
  //   云托管里如果还设着 ARK_MODEL_SEEDANCE_10_PRO(_FAST)，现在不起任何作用。）
  // 1.5-pro：2026-09-27 起火山已真关停（建任务 400 ClosedEndpoint），这里只留着别处引用，后台不再用它出片。
  vid15p: process.env.ARK_MODEL_SEEDANCE_15_PRO || 'doubao-seedance-1-5-pro-251215',
  // 【兜底】2.0-mini（在售）：主模型被关停时自动顶上，用户端无感（2026-09-13 并入主线，原提交 caa5f47 · 08-12）。
  //   2026-08-12 实拍验证（同金标准图 / 同 seed42 / 480p / 5s）：token 完全一样 48,400、时长同、画面 640² 24fps 同规格、
  //   抠图半透明边缘 3.6%→3.9% 无差、毛感反而更细 → 顶上来不掉链子。
  vid20mini: process.env.ARK_MODEL_SEEDANCE_20_MINI || 'doubao-seedance-2-0-mini-260615',
  vid20: process.env.ARK_MODEL_SEEDANCE_20 || 'doubao-seedance-2-0-260128',
  vid20f: process.env.ARK_MODEL_SEEDANCE_20_FAST || 'doubao-seedance-2-0-fast-260128',
};
const H = () => ({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });

export function isConfigured() { return !!KEY; }

// ── 只有一份出图口令：lib/prompts/image-cn-v1.md ──────────────────────────────
// 🔴 2026-08-30 删掉了这里原有的【第二份内联口令】(STYLE.plush / STYLE.scene / buildImagePrompt)。
//   它是主路径抛错时的兜底口令，产【蓝幕 #0047BB】背景，和主路径的【纯白 #FFFFFF】不是一回事，
//   而且停留在 2026-08-21 异宠护栏之前的版本。后果（2026-08-30 实测复现，4 张）：
//     · 豹纹守宫被画成【像人一样坐起来、前肢当手撑地】+ 动画大眼 + 一身绒毛（真守宫是鳞片、眼睛很小）
//     · 虎皮鹦鹉羽毛糊成绒毛、羽斑丢失
//     · 蓝底那句「⚠️ 蓝色绝不染到毛上」压根压不住：成品整只泛蓝，浅色毛尤其明显
//   而现在抠图走的是 BiRefNet 显著性分割（不是蓝幕色键），蓝底既没用、还留一圈蓝边。
//   → 主路径一超时，用户就【无声无息】拿到一张已知更差的画，界面上没有任何痕迹。
//   兜底的价值从来不是「换一份口令」，而是【换模型 / 换尺寸】——见下面 IMG_LADDER。
//   ⚠️ 别再往本文件里加第二份口令。要改画风只改 lib/prompts/image-cn-v1.md 那一份。

// ── 图像：Seedream 图生图（中国线【定稿】= image-cn-v1 口令 + 豆包 vision 身份注入 + 单图白底）──
//   配 IMAGE_REMBG_URL 做，本文件只产【白底】图。
//   失败不阻断出图：走下面的三发阶梯（换模型/换尺寸），但【口令自始至终只有这一份】。
// ⚠️ 与 lib/validate-photo.js 保持同一个默认值（两处共用 ARK_MODEL_VISION）。
//   2026-09-13 换：原默认 doubao-seed-1-6-vision-250815 在火山 /models 里是 Retiring（下线中，2026-08-12 起就是），
//   关停那天它会跟 validate-photo 一起静默失败。现默认 = doubao-seed-2-0-mini-260428（在售；08-12 用真函数实测过判得一样准）。
const VISION = process.env.ARK_MODEL_VISION || 'doubao-seed-2-0-mini-260428';
// 出图前「身份识别」(豆包 vision) 开关：默认【关】——省 token，且该 VISION 模型需先在火山「开通」，
// 否则一直报「does not exist / no access」白白浪费一次调用(虽自动回退通用身份，不阻断)。
// ⚠️ 2026-08-30 修：这里的默认值原本是 doubao-1.5-vision-pro —— 那个 id 在方舟【根本不存在】(实测 404)。
//   它不会让谁报错，只会在有人开了 GEN_VISION_IDENTITY=1 却没配 ARK_MODEL_VISION 时【静默失败】：
//   回退通用身份、白花一次调用，而通用身份句对所有宠物逐字相同 = 出图退回「同品种都长一样」。
// 开放用户内测前：确认方舟已开通该模型后，云托管设环境变量 GEN_VISION_IDENTITY=1 打开。
const GEN_VISION = process.env.GEN_VISION_IDENTITY === '1';

// vision 关着 / 失败时的通用身份句。⚠️ 它对所有宠物【逐字相同】——也就是说
// GEN_VISION 关着的时候，文字侧的个体信息为零，模型只剩一张照片 + 它自己的品种先验。
const GENERIC_IDENTITY = '保持照片中这只宠物真实的物种/品种/毛色花纹/体型胖瘦/毛长/眼鼻耳特征';

// vision 关着时的「记忆点」兜底：绝不留空（留空 = 等于把这条保真指令删掉）。
const SIGNATURE_FALLBACK =
  '【这一只的记忆点(必须画对)】：以毛色分界线的实际走向为准——白色与深色的交界经过面部、胸口与四肢的具体位置，' +
  '逐处对照参考图，保持它天然的不规则与左右不对称。';

// 🔴 识别口令（`lib/prompts/image-cn-v1.md` 的 ```vision 块是同一段的第二份副本，**改一处必须改另一处**）。
//   2026-08-10 改问法：旧版问「物种/品种/毛色/毛长/眼色/鼻色/耳形/胖瘦」，答出来的是【品种标准描述】——
//   52 条历史记录里 42 条含品种名、0 条含任何个体独有特征，那正是把模型推向品种模板的东西。
//   肖像的相似度不来自"每个部位都画到八成准"，来自"把偏离品种平均最大的那一两处画对"。
const DESCRIBE =
  '请仔细观察这张宠物照片，找出【最能让主人一眼认出是自己家这一只、而不是同品种其他个体】的 1-2 个特征，按显眼程度排序。' +
  '优先寻找：左右不对称的斑块与花纹分界线的走向；独有的色斑（鼻头、眼周、脚趾、尾尖、下巴）；耳朵的形状、缺口或折角；' +
  '异色瞳或虹膜里的杂色；毛发走向异常（一撮翘毛、旋、分缝）；轮廓上的特殊处（断尾、卷尾、短腿、垂耳、单侧疤痕）。' +
  '对每一个特征，用一句话写清三件事：它是什么、它长在身上的哪个位置（用左右和部位描述，例如「右眼上方」「左前腿外侧从肘到腕」「鼻梁偏左」）、' +
  '它有多大（相对该部位的比例）。只输出这 1-2 句，不要写品种名，不要写「可爱」「漂亮」这类评价，不要换行。';

// data:url 或 http 图 → 缩 1024 jpeg data url（与 studio 一致：省 token、统一格式、防超大上传）
async function toImgDataUrl(ref) {
  try {
    const sharp = (await import('sharp')).default;
    let inBuf;
    if (/^data:/i.test(String(ref))) inBuf = Buffer.from(String(ref).replace(/^data:[^;]+;base64,/, ''), 'base64');
    else inBuf = Buffer.from(await (await fetchWithTimeout(ref, {}, TIMEOUT)).arrayBuffer());
    // 🔴 withoutEnlargement：小图【绝不放大】。
    //   手机那头已经把照片压到 ≤90KB（最差档 360px），这边再 resize 到 1024 是【凭空放大】——
    //   实测 470px 的图被放到 1024（2.18 倍），最差档能到近 3 倍。放大一个像素信息都不会多，
    //   只是插值糊一层、再让请求体和 token 成本翻几倍。这是整条链上唯一「改了没有任何取舍」的纯浪费。
    const out = await sharp(inBuf).rotate()
      .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 92 }).toBuffer();
    return 'data:image/jpeg;base64,' + out.toString('base64');
  } catch (e) { return String(ref); }
}

// ① 备料（每次出图只做一次）：vision 识别身份 → 注入 image-cn-v1 三个占位符 → 出口令 + 缩好的照片。
// 🔴 extra = 用户在候选页点的「哪里还不够像 TA」→ 服务端白名单查表后的那一句中文（api/genai/image.js FIX_CLAUSES）。
//   2026-08-10 之前这个形参根本不存在：generateImage 收了 extra，却调 generateImageCnV1(imageRef) 把它整个丢掉，
//   只有 cn-v1 抛错后的兜底才用得上 → 用户点的每一下在主路径上都是空点。
//   ⚠️ 改任何生成参数都要一路追到真正发请求那一行，并在日志里留凭据（见下面 console.log 的 修正= 字段）。
// ⚠️ 备料【刻意放在阶梯外面】：vision 是要花钱的一次调用，重试时不该再跑一遍；
//   口令和缩图也没有任何理由每发重算。三发共用同一份 prompt + 同一张 frontUrl。
async function prepareCnV1(imageRef, extra = '') {
  const frontUrl = await toImgDataUrl(imageRef);
  // 豆包 vision 识别身份（GEN_VISION 开关，默认关→直接用通用身份省 token；Seedream 仍拿到照片本身保身份）
  let identity = GENERIC_IDENTITY;
  if (GEN_VISION) {
    try {
      const vr = await fetchWithTimeout(`${BASE}/chat/completions`, {
        method: 'POST', headers: H(),
        body: JSON.stringify({ model: VISION, temperature: 0.2, max_tokens: 200,
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: frontUrl } }, { type: 'text', text: DESCRIBE }] }] }),
      }, TIMEOUT);
      const vj = await vr.json().catch(() => ({}));
      const id = String(vj?.choices?.[0]?.message?.content || '').trim().replace(/\s+/g, '');
      if (vr.ok && id) identity = id;
      else {
        if (!vr.ok) noteArkError('vision', vr.status, `${vj?.error?.code || ''} ${vj?.error?.message || ''}`); // 欠费 → /healthz arrears 亮灯
        console.warn('[seedream] vision 失败，用通用身份:', vj?.error?.message || vr.status);
      }
    } catch (e) { console.warn('[seedream] vision 异常，用通用身份:', e && e.message); }
  }
  //   {{IDENTITY}}  = vision 识别（默认关 → 上面那句通用兜底）
  //   {{SIGNATURE}} = 这一只的「记忆点」。vision 关着时用兜底句，【绝不留空】——
  //                   肖像的相似度来自"把偏离品种平均最大的那一两处画对"，留空等于把这条指令删了。
  //   {{FIX}}       = 用户点的「哪里还不够像 TA」→ 白名单查表后的那一句（没点则空串）
  const signature = GEN_VISION && identity !== GENERIC_IDENTITY
    ? `【这一只的记忆点(必须画对)】：${identity}。以上特征必须在成品里清晰可见，位置、形状与大小都和参考图一致，并保持它原本的不规则与左右不对称——不要把它挪到更好看的位置、不要改成对称、不要缩小或省略、不要"修干净"。`
    : SIGNATURE_FALLBACK;
  const prompt = (await loadPrompt('image-cn-v1'))
    .replace(/\{\{IDENTITY\}\}/g, identity)
    .replace(/\{\{SIGNATURE\}\}/g, signature)
    .replace(/\{\{FIX\}\}/g, extra || '');
  return { frontUrl, prompt, identity };
}

// ② 发一次请求。成功返回 {ok:true,...}；失败【抛错】，由阶梯决定还试不试。
async function requestSeedream({ frontUrl, prompt, identity, extra }, { model, size, timeoutMs }) {
  const t0 = Date.now();
  console.log(`[seedream] →image-cn-v1 单图白底 model=${model} size=${size} 超时=${timeoutMs}ms 身份=${identity.slice(0, 28)}… 修正=${(extra || '无').slice(0, 16)}`);
  let r, j;
  try {
    r = await fetchWithTimeout(`${BASE}/images/generations`, {
      method: 'POST', headers: H(),
      // 🔴 只传【一张】图 = 用户的宠物照（2026-08-10 改）。
      //   原来还传第二张「画风样板图」(参考/style_ref.png)——那是**一只有具体身份的橘白猫**：
      //   白胸兜、四只白袜、橘虎斑，会顺着图像通道流到目标宠物身上。实测 terry（深棕胖虎斑）
      //   在双图下恒被画成浅橘瘦猫，去掉样板图后颜色与胖瘦当场都对了；画风没塌（仍是干净 3D 卡通）。
      //   ⚠️ 别再加回来。要统一画风只能靠口令的文字描述，不能靠喂一只别人家的动物当范本。
      // M0 §1.5-1 AIGC 合规：watermark:true。
      //   「在图片右下角添加『AI 生成』字样」——是一块【看得见】的浅色圆角框 + 字（4.x 原图实测约在宽 81%–96%、高 90.5%–96%），
      //   白底上的部分抠图时跟着背景一起去掉；宠物尾巴 / 爪子伸进右下角时，压在毛上的那部分会留在成品里（五仁 4.5 半个框、5.5 一道细线）。
      //   火山原图里另有 C2PA 元数据（隐式标识），但 persist.js 一路 sharp / PIL 重新编码，存进桶的图里已经没有了。
      //   🔴 别为了好看改成 false、也别在成品上把这块抹掉：我们自己的「AI 生成」标只在部分界面上有，
      //   分享卡封面 / 预览长按保存的图上没有（2026-11-16 盘点，见 lib/genai/volc-mark.js 抬头）。
      body: JSON.stringify({ model, prompt, image: [frontUrl], size, response_format: 'url', watermark: true }),
    }, timeoutMs);
    j = await r.json().catch(() => ({}));
  } catch (e) {
    const err = new Error(isAbort(e)
      ? `请求火山超时 ${timeoutMs}ms（容器到 ${BASE} 出网不通，或火山未响应）`
      : (e && e.message) || 'fetch failed');
    err.transient = true;   // 超时 / 出网失败 = 瞬时故障，值得再试一次
    err.ms = Date.now() - t0;
    throw err;
  }
  const ms = Date.now() - t0;
  const url = j?.data?.[0]?.url;
  if (!r.ok || !url) {
    const err = new Error(j?.error?.message || `HTTP ${r.status}`);
    err.status = r.status;
    err.code = j?.error?.code || '';
    err.ms = ms;
    // 429 限流 / 5xx 服务端抖动 = 瞬时；4xx 是我们自己请求的问题，重发同样的请求没有意义
    err.transient = r.status === 429 || r.status >= 500;
    // 火山欠费（2026-10-19）：换模型、再发都一样被拒，还会把 /healthz 的欠费灯点亮（lib/ark-arrears.js）
    err.overdue = noteArkError('image', r.status, `${err.code} ${err.message}`);
    if (err.overdue) err.transient = false;
    throw err;
  }
  console.log(`[seedream] ✓ image-cn-v1 model=${model} ms=${ms} tokens=${j?.usage?.total_tokens || ''}`);
  return { ok: true, url, tokens: j?.usage?.total_tokens, ms, model };
}

// 内容审核类失败：重发几次都一样，还会白扣钱和额度 —— 认出来就立刻收手。
function isContentBlocked(e) {
  const t = `${e?.code || ''} ${e?.message || ''}`;
  return /sensitive|risk|content[_ ]?policy|审核|违规|敏感/i.test(t);
}
// 把最后一发的错误归成一个原因码，随失败返回给上层落库（lib/genai/image-log.js，字典见该文件头）。
//   靠 requestSeedream 抛出的结构化字段判（status / 超时消息），不靠猜文案。
function errCode(e) {
  if (!e) return 'unknown';
  if (isContentBlocked(e)) return 'content_blocked';
  if (e.overdue) return 'account_overdue';
  if (e.status === 429) return 'rate_limited';
  if (e.status >= 500) return 'upstream_5xx';
  if (e.status >= 400) return 'upstream_4xx';
  if (/超时/.test(e.message || '')) return 'timeout';
  return 'network';
}

// ③ 出图阶梯：三发，共用一份口令(image-cn-v1)、一份备料、一个总预算(IMG_DEADLINE)。
//   第 1 发  主力（现在 5.5 @1536）—— 正常 20 秒上下就回来了
//   第 2 发  主力同参数 —— 【同参数重试】。这类超时/网络抖动是瞬时故障，再发一次多半就好；原来一次都不重试。
//                        真撞到过两次：2026-08-21 一次 "This operation was aborted"（那次静默掉进了蓝底旧口令）；
//                        2026-08-30 跑本次实测时又撞一次——第 1 发失败、第 2 发成功，总 69.9s，用户拿到的是正品。
//   第 3 发  兜底（现在 flash @2048）—— 【换模型】。主力整个不可用（限流/下线/无权限）时的最后一搏。
//                        ⚠️ 口令仍是同一份 image-cn-v1，绝不换成别的口令。
//   哪个模型、多大尺寸都只看上面 MODEL.imgMain / imgSwap（尺寸跟模型走，见 defaultImageSize），这里不写死。
//   规则：① 总耗时不超过 IMG_DEADLINE ② 剩余预算不够 IMG_MIN_ATTEMPT 就不再开新的一发
//        ③ 4xx（不含 429）不做同参数重试，直接跳到换模型那一发 ④ 内容审核类立刻收手
const IMG_LADDER = [
  { rung: 'primary', model: () => MODEL.imgMain, size: () => defaultImageSize(MODEL.imgMain) },
  { rung: 'retry',   model: () => MODEL.imgMain, size: () => defaultImageSize(MODEL.imgMain) },
  { rung: 'swap',    model: () => MODEL.imgSwap, size: () => defaultImageSize(MODEL.imgSwap) },
];

// 出图阶梯统计（进程内存，容器重启归零）。挂在 /healthz 的 img 字段上：
//   线上「主路径到底多久掉一次链子」以前完全是盲的——日志里那句 warn 没人守着看，
//   一条 curl 就能看到 primary/retry/swap/failed 各多少次，是这次唯一的观测手段。
// model（2026-11-16）：现在用的主力 / 兜底模型名 + 值是从哪来的（env＝云托管环境变量设的，default＝代码默认）+ 尺寸，
//   口径和加工厂 /healthz 的 model / modelFrom 一样；只报这两个模型名和尺寸，环境变量里别的一概不报。
//   ⚠️ 收在 img.model 里、不平铺：img.swap 已经是「靠兜底那一发出图的次数」，平铺会把这个计数盖掉。
// mark：成品图上可能看得见火山右下角「AI 生成」的有几张（宠物压到那一角，见 lib/genai/volc-mark.js），只有个数和时间。
const imgStats = { total: 0, calls: 0, primary: 0, retry: 0, swap: 0, failed: 0, lastFallback: '', lastError: '' };
export function imageGenStats() {
  return {
    ...imgStats,
    model: {
      main: MODEL.imgMain, mainFrom: process.env.ARK_MODEL_IMG_MAIN ? 'env' : 'default', mainSize: defaultImageSize(MODEL.imgMain),
      swap: MODEL.imgSwap, swapFrom: process.env.ARK_MODEL_IMG_SWAP ? 'env' : 'default', swapSize: defaultImageSize(MODEL.imgSwap),
    },
    mark: volcMarkStats(),
    ms: imgTimingStats(), // 每一段多久：ark 每发 / first 每单第一发 / matte 抠图（p50 / p90 / max，见 img-timing.js）
  };
}

// imageRef: data:url 或 http(s) url；extra = 候选页「哪里还不够像 TA」查表出的那一句。
// model / size（2026-10-19 · 管理员这一单换模型，lib/genai/model-choice.js）：带了就只用这个模型发（同参数重试一次），
//   不走「换兜底模型」那一发——不然出来的可能不是要试的那个模型。只有 api/genai/image.js 认出管理员才会传进来。
// ⚠️ 原来还收 style / tier —— 那是旧内联口令时代的形参（选哪份口令、哪个模型、多大尺寸）。
//   口令只剩一份、模型尺寸由阶梯决定之后它们就没有意义了，已从签名和所有调用点删掉。
// 返回值多了三个字段供上层/实测台看：attempts=真发了几次、rung=最后是哪一发出的图、totalMs=整段耗时。
export async function generateImage({ imageRef, extra = '', model = '', size = '' }) {
  const trial = !!(model || size);
  const trialModel = model || MODEL.imgMain;
  //   掐断的那几发火山可能照样计费）。总预算只比一发多 10 秒：第一发秒回 5xx 还能同参数再试；第一发等满超时就不再发第二发
  //   （剩的不到 IMG_MIN_ATTEMPT），免得又掐断一发、又可能计费。试模型走异步任务、前端轮询不受 150 秒限制；线上用户的阶梯和 60 / 115 秒不变。
  const trialSize = size || defaultImageSize(trialModel);
  const ladder = trial
    ? [{ rung: 'primary', model: () => trialModel, size: () => trialSize }, { rung: 'retry', model: () => trialModel, size: () => trialSize }]
    : IMG_LADDER;
  const deadline = trial ? TRIAL_IMG_TIMEOUT + 10000 : IMG_DEADLINE;
  const perTry = trial ? TRIAL_IMG_TIMEOUT : IMG_TIMEOUT;
  if (!KEY) return { ok: true, mock: true, url: imageRef, tokens: 0, ms: 0, model: trial ? trialModel : MODEL.imgMain };
  const t0 = Date.now();
  imgStats.total += 1;
  let prep;
  try { prep = await prepareCnV1(imageRef, extra); }
  catch (e) {
    imgStats.failed += 1; imgStats.lastError = (e && e.message) || 'prepare failed';
    console.error('[seedream] ✗ 备料失败(读口令/缩图):', e && e.message);
    return { ok: false, error: imgStats.lastError, code: 'prepare_failed', attempts: 0, model: trial ? trialModel : MODEL.imgMain, ms: Date.now() - t0 };
  }
  prep.extra = extra;

  let lastErr = null;
  let sent = 0;   // 真正发出去过几次请求（跳过的、没预算的都不算）
  for (let i = 0; i < ladder.length; i += 1) {
    const step = ladder[i];
    const spent = Date.now() - t0;
    const left = deadline - spent;
    if (left < IMG_MIN_ATTEMPT) {
      console.warn(`[seedream] 预算只剩 ${left}ms(<${IMG_MIN_ATTEMPT}ms)，不再开第 ${i + 1} 发(${step.rung})——前端 150s 轮询等不到了`);
      break;
    }
    // 4xx（不含 429）重发同样的请求毫无意义，直接跳到「换模型」那一发
    if (step.rung === 'retry' && lastErr && !lastErr.transient) {
      console.warn(`[seedream] 上一发是 ${lastErr.status || '4xx'}（不是瞬时故障），跳过同参数重试，直接换模型`);
      continue;
    }
    try {
      sent += 1;
      const r = await requestSeedream(prep, {
        model: step.model(), size: step.size(), timeoutMs: Math.min(perTry, left),
      });
      if (!trial) { noteImgTiming('ark', r.ms); if (sent === 1) noteImgTiming('first', r.ms); } // 管理员试模型（一发等 120 秒）不混进来
      imgStats.calls += sent;
      imgStats[step.rung] += 1;
      if (step.rung !== 'primary') {
        imgStats.lastFallback = `${step.rung}@${new Date().toISOString().slice(0, 19)}`;
        console.warn(`[seedream] ⚠️ 主路径没成，靠第 ${i + 1} 发(${step.rung} ${step.model()})出的图 —— 总耗时 ${Date.now() - t0}ms`);
      }
      return { ...r, attempts: sent, rung: step.rung, totalMs: Date.now() - t0, ...(trial ? { trial: true, size: step.size() } : {}) };
    } catch (e) {
      lastErr = e;
      if (!trial && Number.isFinite(e && e.ms)) { noteImgTiming('ark', e.ms); if (sent === 1) noteImgTiming('first', e.ms); }
      console.warn(`[seedream] 第 ${i + 1} 发(${step.rung} ${step.model()}) 失败 ms=${e.ms || ''}:`, e && e.message);
      if (isContentBlocked(e)) { console.error('[seedream] ✗ 内容审核拦截，不再重试'); break; }
      if (e.overdue) { console.error('[seedream] ✗ 火山账户欠费，不再重试 / 换模型'); break; }
    }
  }
  imgStats.calls += sent;
  imgStats.failed += 1;
  imgStats.lastError = (lastErr && lastErr.message) || '生成失败';
  console.error(`[seedream] ✗ 出图彻底失败 发了${sent}次 总耗时=${Date.now() - t0}ms err=${imgStats.lastError}`);
  // code / attempts 供上层落库（genai_image_log）：失败原因不再只活在这一行日志里
  return { ok: false, error: imgStats.lastError, code: errCode(lastErr), attempts: sent, model: trial ? trialModel : MODEL.imgMain, ms: Date.now() - t0 };
}

// ── 图像：Seedream 周边产品 mockup（双图：宠物形象图 + 产品参考底图 → 商品效果图）──
// petImageRef / productRefImage: data:url 或 http(s) url（image 数组顺序=宠物在前、产品在后）。
// productType: baseball_cap | figurine | stickers。口令按 SKU 分段拼装（loadMockupPrompt）。
// tier（2026-11-16）：默认主力模型；传 'swap' 才用兜底模型。尺寸跟着模型走（defaultImageSize）。
//   旧值 '45' 照旧＝主力（全仓没有调用点传 tier，都是默认）。
export async function generateProductMockup({ petImageRef, productRefImage, productType, tier = 'main', extra = '' }) {
  const model = tier === 'swap' ? MODEL.imgSwap : MODEL.imgMain;
  const size = defaultImageSize(model);
  if (!petImageRef || !productRefImage) return { ok: false, error: '缺少宠物形象图或产品参考底图', model };
  let prompt;
  try { prompt = await loadMockupPrompt(productType); }
  catch (e) { return { ok: false, error: (e && e.message) || '口令加载失败', model }; }
  if (extra) prompt += '，' + extra;

  if (!KEY) return { ok: true, mock: true, url: petImageRef, tokens: 0, ms: 0, model };
  const t0 = Date.now();
  console.log(`[seedream-mockup] →请求 ${BASE}/images/generations model=${model} size=${size} sku=${productType}`);
  let r, j;
  try {
    r = await fetchWithTimeout(`${BASE}/images/generations`, {
      method: 'POST', headers: H(),
      body: JSON.stringify({ model, prompt, image: [petImageRef, productRefImage], size, response_format: 'url', watermark: true }),
    }, MOCKUP_TIMEOUT);
    j = await r.json().catch(() => ({}));
  } catch (e) {
    const ms = Date.now() - t0;
    const msg = isAbort(e) ? `请求火山超时 ${MOCKUP_TIMEOUT}ms` : (e && e.message) || 'fetch failed';
    console.error(`[seedream-mockup] ✗ ${msg} ms=${ms}`);
    return { ok: false, error: msg, model, ms };
  }
  const ms = Date.now() - t0;
  const url = j?.data?.[0]?.url;
  if (!r.ok || !url) {
    const msg = j?.error?.message || `HTTP ${r.status}`;
    noteArkError('image', r.status, `${j?.error?.code || ''} ${msg}`); // 欠费 → /healthz arrears 亮灯
    console.error(`[seedream-mockup] ✗ status=${r.status} ms=${ms} err=${msg}`);
    return { ok: false, error: msg, model, ms };
  }
  console.log(`[seedream-mockup] ✓ status=${r.status} ms=${ms} tokens=${j?.usage?.total_tokens || ''}`);
  return { ok: true, url, tokens: j?.usage?.total_tokens, ms, model };
}

// ── 视频：Seedance 图生视频（异步）──
// 注意：Seedance 2.0 不支持 3 秒，用 5 秒；图输入用 http url 最稳
export async function createVideoTask({ imageUrl, prompt = '', fast = false, resolution = '480p', duration = 5 }) {
  // 🔴 2026-09-27 换主模型：`1.5-pro` 已被火山【真正关停】——建任务直接 400
  //   `InvalidEndpoint.ClosedEndpoint`，不是限流、不是偶发，每一发都这样。继续拿它当主模型
  //   ＝ 每条视频都先白撞一发、且在修好判断之前是硬失败（当天线上 asked=5 / succeeded=0）。
  //   2.0-mini 是原来的兜底、在售、2026-08-12 同图同 seed 实拍比对过（token 48,400 一样、
  //   画质与抠图边缘无差、毛感更细），所以直接顶上来当主模型。
  const model = MODEL.vid20mini;
  // 兜底（2026-11-16 换）：1.0-pro 在火山第十批下线名单里（2026-11-24 14:00 关停，官方建议换 2.0-mini）→ 改成 2.0-fast（在售）。
  //   为什么不也用 2.0-mini：兜底和主模型一样就等于没有兜底——2.0-mini 被限流 / 关端点时再打它一次一样失败。
  //   2.0-fast 是另一个在售端点、已在管理员试模型白名单里；¥37 / 百万 tokens（480p 5 秒约 ¥1.86，比 2.0-mini 的 ¥1.16 贵），
  //   但只在主模型 2.0-mini 失败时才走到，而且只有【后台自己建视频任务】才用这条（线上走加工厂，video.worker:true，正常碰不到）。
  //   彻底不碰 2.0 标准版，也不指回已关停的 1.5-pro / 将关停的 1.0-pro。
  //   （上一版 2026-10-02：从 2.0 标准版换成 1.0-pro，控制台核过 15 元/百万 tokens。）
  const fallback = MODEL.vid20f;
  // 前端传了 prompt 优先用；否则读定稿 idle 口令（与工具线 video-idle-seedance-v1 单一事实来源同步）
  const idle = prompt || await loadPrompt('video-idle-seedance-v1');
  const text = `${idle} --resolution ${resolution} --duration ${duration} --ratio adaptive`;

  if (!KEY) {
    return { ok: true, mock: true, taskId: 'mock-' + crypto.randomUUID().slice(0, 8), model };
  }
  const post = async (m) => {
    const r = await fetchWithTimeout(`${BASE}/contents/generations/tasks`, {
      method: 'POST', headers: H(),
      // 🔴 generate_audio:false 必须放【顶层字段】（2026-08-12 实测）：
      //   写成口令末尾的 `--generate_audio false` 会被当成提示词文字，视频照样带音轨、且不报错 —— 静默失效。
      //   为什么关：会动名片最终转成 webp/gif，音轨在转换时就被丢掉，从没用过；
      //   token 数不变(48,400/条)，所以免费额度消耗一样，省的是"额度用完后"的真金白银。
      body: JSON.stringify({ model: m, generate_audio: false, content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: imageUrl } }] }),
    }, TIMEOUT);
    const j = await r.json().catch(() => ({}));
    if (!j?.id) noteArkError('video', r.status, `${j?.error?.code || ''} ${j?.error?.message || ''}`); // 欠费 → /healthz arrears 亮灯
    return { id: j?.id, status: r.status, code: j?.error?.code || '', msg: j?.error?.message || '' };
  };
  // 【模型没了 / 被限流 / 服务端抖动】才兜底，别的错一律不重试——判断收在 lib/seedance-fallback.js
  //   （2026-09-22 前只认「模型没了」404，被限流时永远轮不到兜底，见该文件抬头）。
  //   图不合规等其它 4xx 换个模型同样会被拒，重试只会白花第二次钱，不进这个判断。与 gen-fullchain.mjs 共用同一份。
  try {
    let used = model;
    let a = await post(model);
    if (!a.id && shouldFallbackModel(a) && fallback && fallback !== model) {
      console.warn(`[seedance] ⚠️ 主模型 ${model} ${fallbackReason(a)}(${a.status} ${a.code}) → 自动改用兜底 ${fallback}`);
      used = fallback;
      a = await post(fallback);
      // 主模型自 2026-09-27 起就是在售的 2.0-mini，所以走到这里＝【连主模型也出问题了】，
      //   不再是「请把主模型换成兜底」那种情况 —— 这是要人去看一眼火山的信号，别当常态噪音。
      if (a.id) console.warn(`[seedance] ✅ 兜底 ${fallback} 建任务成功 —— 但主模型 ${model} 出问题了，去火山 /models 查一下状态`);
    }
    if (!a.id) {
      console.error(`[seedance] ✗ 建任务失败 status=${a.status} err=${a.msg}`);
      return { ok: false, error: a.msg || `HTTP ${a.status}`, model: used };
    }
    return { ok: true, taskId: a.id, model: used };
  } catch (e) {
    // 与 generateImage 一致：超时/出网失败转成 {ok:false}（而非抛错 → 让上层 502 而非 500）
    const msg = isAbort(e) ? `请求火山超时 ${TIMEOUT}ms` : (e && e.message) || 'fetch failed';
    console.error(`[seedance] ✗ 建任务 ${msg}`);
    return { ok: false, error: msg, model };
  }
}

export async function pollVideoTask(taskId) {
  if (!KEY || String(taskId).startsWith('mock-')) {
    // mock: 直接返回成功 + 一个占位视频（前端可用静态/GIF 兜底）
    return { ok: true, mock: true, status: 'succeeded', videoUrl: null };
  }
  try {
    const r = await fetchWithTimeout(`${BASE}/contents/generations/tasks/${taskId}`, { headers: H() }, TIMEOUT);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { noteArkError('video', r.status, `${j?.error?.code || ''} ${j?.error?.message || ''}`); return { ok: false, error: j?.error?.message || `HTTP ${r.status}` }; }
    const status = j?.status;
    if (status === 'failed') noteArkError('video', '', `${j?.error?.code || ''} ${j?.error?.message || ''}`);
    return {
      ok: true, status,
      videoUrl: status === 'succeeded' ? j?.content?.video_url : null,
      tokens: j?.usage?.total_tokens,
      error: status === 'failed' ? (j?.error?.message || 'failed') : undefined,
    };
  } catch (e) {
    // 轮询单次超时/出网失败 → {ok:false} 不带 status，前端会继续重试（而非抛错中断轮询）
    return { ok: false, error: isAbort(e) ? `请求火山超时 ${TIMEOUT}ms` : (e && e.message) || 'fetch failed' };
  }
}

export default { isConfigured, generateImage, imageGenStats, generateProductMockup, createVideoTask, pollVideoTask };
