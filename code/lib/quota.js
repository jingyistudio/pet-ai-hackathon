// lib/quota.js · 内测码 → 「重新生成」额度（单一事实来源 / 后端权威闸门）
//
//   ① 码 → 档（CODE_TIER）；档 → 额度（TIERS）。改数字 / 调某个码的档，只动本文件一处，
//      全员立即生效、无需任何数据迁移（用户身上只记「用了哪个码」beta_code，不记死次数）。
//   ② image=重画形象，按【用户】算（users.image_gen_count）——因为「重新生成形象」发生在宠物还没落库的
//      候选阶段，没有 petId 可挂。video=会动版，按【宠物】算（沿用 pets.video_gen_count）。
//   ③ dev 档 = Infinity：image / video 都跳过自增与判上限（调试码真无限）。
//      Infinity 只活在内存里判「是否跳过闸门」，绝不写进 SQL。
//      ⚠️ 无限 = 没有上限的账单，所以 dev 档有两道门：码（见下面 DEV 码那节）+ 人（openid 名单）。
import { sql } from './db.js';
import { getOpenidForUser } from './users.js';

//   invite = 该档初始邀请额度（能带几个人进门，users.invite_quota）。🔴 它是社交容量，不是奖励、
//   换不成任何生成次数——与 image/video 同表不同世界（EXEC_BRIEF_INVITE_ONLY_GATE §三 红线）。
// free 档「新宠物第一次生成」的独立免费额度（不占下面 TIERS.free.image 那个「改样子」池子）。
//   养 3 只的人做完第一只就没法做第二只）；也没能扛住「等超时点重试可能被偷偷多扣一次」那个 bug。
//   改成「前 3 只宠物各自第一次免费 + 共享 2 次改样子机会」，两个池子独立：
//   ① 建新宠物的第一张 —— 走这个常量控的独立计数 users.free_pet_creates_used；
//   ② 改样子（重画 / 第 4 只及以后新宠物的第一张）—— 走下面 TIERS.free.image 那个共享池子。
//   worst case 一个完全没码的账号最多能白嫖 3+2=5 张，仍低于兑码用户 default 档的 6 张，不会「没码比有码还多」。
export const FREE_PET_CREATE_LIMIT = 3;

const TIERS = {
  free: { image: 2, video: 1, invite: 0 },
  //   image=2 是「改样子」共享池子（不含前 3 只宠物各自的第一张，那部分见上面 FREE_PET_CREATE_LIMIT）。
  //   足够完整体验「传照片 → 看到自家宝贝的名片 → 让 TA 动起来」，这一下正是会去分享的时刻；
  //   再想改样子/输入更多才引导去输码。⚠️ 每位新用户的成本上限 ≈ (3 张图 + 2 张图) + 1 段视频。
  default: { image: 6, video: 2, invite: 5 }, // 普通内测伙伴：足够创建 + 小范围重画，不鼓励无成本刷图
  review: { image: 20, video: 3, invite: 5 }, // 提审/核心体验：给审核员和深度测试足够余量
  vip: { image: 10, video: 5, invite: 20 }, // 合伙人 / VIP
  ambassador: { image: 10, video: 3, invite: 20 }, // 大使/KOL：能带 20 人（生成额度照旧克制）
  dev: { image: Infinity, video: Infinity, invite: 100 },
};

// 码 → 档（码统一大写比对）。以后发 VIP 码：在这加一行 PARTNER2026: 'vip' 即可。
//   ⚠️ dev 档【不在这张表里】——它值钱（无限出图/出视频），单独走下面 DEV 码那一节。
const CODE_TIER = {
  DEMO2026: 'default',
  DEMOCODE: 'default',
  DEMOMIMI: 'default',
  DEMOREVIEW: 'review',
  DEMOTEST: 'review',
  DEMOVIP: 'vip',
  DEMOAMB: 'ambassador',
};

// ── DEV 码（无限档）：环境变量为准，写死的两个码只是「不打断人」的过渡兜底 ──────────────
// 为什么要挪走：DEMOTEAM / DEMODEV 是人一眼能猜的短词，却直接躺在代码里，而部署仓是公开的；
//   /api/beta/redeem 又是任何人都能反复试、成功和失败还能区分的接口 —— 等于把「无限出图 + 无限出视频」
//   的钥匙挂在门口，撞中一次就是没有上限的账单。
// 怎么用（正解）：在云托管配 DEV_BETA_CODES=<码1,码2>，以后换码只改环境变量，不用改代码、不用重新部署。
// 过渡期约定（故意这么写，别当成 bug 顺手删）：
//   · DEV_BETA_CODES 没配时，仍然认下面这两个老码 —— 商家录入专用微信号眼下就靠 DEMODEV
//     解锁无限次生成，直接掐掉会当场断掉正在跑的录入流程。
//   · 但每次命中都会在日志里吼一嗓子，提醒「这码已经泄露了，快去配 env」。
//   · ✅ 配好 DEV_BETA_CODES 之后，请把 LEGACY_DEV_CODES 清成空数组（老码作废）。
//   · ⚠️ 换码那一刻，身上还记着老码的账号会立刻掉回 default 档，需要重新兑换一次新码。
//   DEMOTEAM / DEMODEV 随公开仓泄露、且线上日志显示一直在被使用，就此作废。
//   以后换码只改环境变量，不要再往这里塞任何写死的码——这个数组必须永远是空的。
const LEGACY_DEV_CODES = [];

const splitEnvList = (raw) => String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);

// 同一个码 60 秒内最多吼一次：这条日志是给人看的提醒，不是审计流水。额度在每次出图 / 每次开 App
//   都要读一遍，不限速会把云托管日志刷满，反而没人看得见它。
const legacyWarnedAt = new Map();
function warnLegacyDevCode(code) {
  const now = Date.now();
  if (now - (legacyWarnedAt.get(code) || 0) < 60_000) return;
  legacyWarnedAt.set(code, now);
  console.warn(`[quota] 命中写死在代码里的调试码 ${code}（无限出图/出视频）——该码随公开仓库已泄露，请尽快在云托管配 DEV_BETA_CODES 换新码，并清空 lib/quota.js 的 LEGACY_DEV_CODES。`);
}

// 这个码是不是 dev（无限）码。env 配了就【只认】env 的；没配才回落写死的老码（并告警）。
export function isDevCode(code) {
  const key = String(code || '').toUpperCase();
  if (!key) return false;
  const fromEnv = splitEnvList(process.env.DEV_BETA_CODES).map((s) => s.toUpperCase());
  if (fromEnv.length) return fromEnv.includes(key);
  if (!LEGACY_DEV_CODES.includes(key)) return false;
  warnLegacyDevCode(key);
  return true;
}

// dev 档的第二道门：只有名单上的 openid 才拿得到无限额度（码会泄露，人不会）。env DEV_QUOTA_OPENIDS。
//      直接拿来当闸门，会把商家录入专用微信号当场关在门外。两件事分开配，谁都不会误伤谁。
//   没配 = 不拦（只记日志）：宁可先留下痕迹，也不在没人值守的时候掐断正在跑的录入流程。
//   返回 { configured, allowed }，让调用方自己决定「没配时怎么办」。
//   （管理员自己另有一条路，见下面 isQuotaAdmin——那是「多一条路」，不是给这道门加人。）
export function devOpenidCheck(openid) {
  const allow = splitEnvList(process.env.DEV_QUOTA_OPENIDS);
  if (!allow.length) return { configured: false, allowed: true };
  return { configured: true, allowed: !!openid && allow.includes(String(openid)) };
}

//   管理员名单 ADMIN_OPENIDS 本来就能退款 / 发货 / 藏宠物，比「多生成几次」权限大得多，
//   所以名单上的人直接无限，以后换码也不会再掉档。商家录入号照旧走调试码那条路，一个字没动。
//   ⚠️ openid 必须是调用方 requireAuth 拿到的 auth.openid（getWxOpenid 已过来源闸，公网伪造的头读不出来）；
//      不在这里按 userId 反查——那样每次出图都要多打一次库。名单没配 = 谁都不是（绝不默认放开）。
export function isQuotaAdmin(openid) {
  if (!openid) return false;
  return splitEnvList(process.env.ADMIN_OPENIDS).includes(String(openid));
}

// 查询失败时的哨兵码：它不在 CODE_TIER 里 → 落回 default 档。
//   ⚠️ 别拿 null 表示「查不到」——null 现在的含义是「确实没兑过码 = free 档」，
//   一次数据库抖动就会把老用户误判成新朋友、卡在 1 张。
export const CODE_UNKNOWN = '__CODE_QUERY_FAILED__';

// dev 码被人名单挡下时的哨兵码：同样不在 CODE_TIER 里 → 落回 default 档（6 张）。
//   为什么不是 free 档：这人确实兑过码，别把他一路打回新朋友档；只是「无限」这一项没了，正常用不受影响。
export const CODE_DEV_DENIED = '__DEV_CODE_NOT_ALLOWED__';

export function tierForCode(code) {
  const key = String(code || '').toUpperCase();
  if (!key) return 'free'; // 没兑过码 = 新朋友免费档（正式版对外开放，2026-07-28）
  if (isDevCode(key)) return 'dev';
  return CODE_TIER[key] || 'default';
}

// 返回该码对应档的额度对象 { image, video, invite }（image/video 可能是 Infinity）。
export function quotaForCode(code) {
  return TIERS[tierForCode(code)];
}

// 两个档谁的生成额度更高（2026-09-19 · create-12，给 /api/beta/redeem 判「新码是升档还是降档」用）：
//   先比 image（重画形象，最常用完的那个），一样再比 video（每只会动版次数）。返回 1 / 0 / -1。
//   现在的顺序：free < default < ambassador < vip < review < dev
//   （vip 与 ambassador 出图都是 10 张，vip 会动版 5 次比大使 3 次多，所以 vip 高一档）。
//   Infinity 可以直接比（dev 档两项都是 Infinity，跟谁比都不会更低）。认不出的档名按 default 算。
export function compareTiers(a, b) {
  const A = TIERS[a] || TIERS.default;
  const B = TIERS[b] || TIERS.default;
  if (A.image !== B.image) return A.image > B.image ? 1 : -1;
  if (A.video !== B.video) return A.video > B.video ? 1 : -1;
  return 0;
}

// 某码对应的初始邀请额度（能带几个人进门）。redeem 兑码时用它设 users.invite_quota（只升不降）。
export function inviteQuotaForCode(code) {
  return TIERS[tierForCode(code)].invite;
}

// 老内测伙伴豁免（可选）：环境变量 FREE_TIER_FROM=<ISO 日期，如 2026-08-01>。
//   在这个时间之前注册、且没兑过码的人 → 仍按 default 档（6 张），不会因为「新朋友送 1 张」上线
//   而在第二天被卡住。不配则不豁免（所有没码的人都走 free 档）。
const FREE_TIER_FROM = (() => {
  const raw = String(process.env.FREE_TIER_FROM || '').trim();
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
})();

// 由 users 行判定「按哪个码算档」。**所有读额度的地方都必须走它**（/api/me 显示的剩余次数
//   与真实闸门必须同一套判定，否则会出现「界面说还剩 6 次、点了却被拦」）。
//   ⚠️ 这个函数是同步的、手上只有 users 行，看不到 openid，所以 dev 码的「人名单」和「管理员」它都判不了。
//      /api/me 显示额度请走下面的 generationQuotaFor（2026-09-15 起），别直接拿它算档——
//      以前 /api/me 就是直接用它：带调试码却不在名单的号，界面显示无限、真去生成被按 default 档拦住。
export function codeForUserRow(row) {
  if (!row) return CODE_UNKNOWN;
  const code = row.beta_code || null;
  if (code) return code;
  // 没码：free 档上线之前注册的老伙伴 → 按 default 档放行（CODE_UNKNOWN 不在 CODE_TIER 里）。
  if (FREE_TIER_FROM && row.created_at && new Date(row.created_at).toISOString() < FREE_TIER_FROM) {
    return CODE_UNKNOWN;
  }
  return null; // 新朋友 → free 档
}

// /api/me 显示用的额度 { image, video, invite }：和真闸门（consumeImageQuota / videoQuotaForUser）同一套判定。
//   ① 管理员 → 出图 / 会动版无限（邀请名额照码算，无限只管生成）；
//   ② 带调试码、人名单配了却不在名单 → 按普通内测档显示（和 getUserBetaCode 一致，不再虚高）；
//   ③ 其余照 codeForUserRow。openid 用调用方 requireAuth 拿到的 auth.openid；
//      没带 openid（网页 / 邮箱登录）时第 ② 条判不了，照旧按码显示——真闸门那边仍按库里的 openid 把关。
export function generationQuotaFor(row, openid) {
  let code = codeForUserRow(row);
  if (openid && isDevCode(code)) {
    const chk = devOpenidCheck(openid);
    if (chk.configured && !chk.allowed) code = CODE_DEV_DENIED;
  }
  const q = quotaForCode(code);
  if (isQuotaAdmin(openid)) return { ...q, image: Infinity, video: Infinity };
  return q;
}

// 取某用户兑换时记录的内测码（大写）。
//   查到且为空 → null → free 档（新朋友，送 1 张）；查不到 / 列还没迁移 / 查询失败 → CODE_UNKNOWN → default 档
//   （宁可多给几次，也不因一次抖动把兑过码的老用户误判成新朋友）。
//   dev 码（无限）额外过一次「人」的名单，见下面注释。
export async function getUserBetaCode(userId) {
  try {
    const { rows } = await sql`SELECT beta_code, created_at FROM users WHERE id = ${userId}::uuid LIMIT 1`;
    const code = codeForUserRow(rows[0]);
    if (!isDevCode(code)) return code; // 绝大多数人走这条：热路径一个字都没变，不多打一次库

    // 只有 dev 码才多查一次 openid 去对名单 —— 码泄露了，人还得在名单上，两道门都过才给无限。
    let openid = null;
    try {
      openid = await getOpenidForUser(userId);
    } catch (e) {
      // 查不到 openid ≠ 放行：下面 configured 时会按「不在名单」处理（无限档必须失败即收紧）。
      console.warn('[quota] 校验调试码归属时查 openid 失败:', e && e.message);
    }
    const chk = devOpenidCheck(openid);
    if (!chk.configured) return code; // 名单还没配 → 不拦（isDevCode 已经吼过日志了）
    if (chk.allowed) return code;
    console.warn(`[quota] 账号 ${userId} 身上带着调试码，但不在 DEV_QUOTA_OPENIDS 名单里 → 已按普通内测档发额度。`);
    return CODE_DEV_DENIED;
  } catch (e) {
    return CODE_UNKNOWN; // 绝不因此放开无限，也绝不因此误卡老用户
  }
}

async function curImageCount(userId) {
  try {
    const { rows } = await sql`SELECT COALESCE(image_gen_count,0) AS c FROM users WHERE id = ${userId}::uuid LIMIT 1`;
    return rows.length ? Number(rows[0].c) : 0;
  } catch (e) {
    return 0;
  }
}

async function curFreePetCreateCount(userId) {
  try {
    const { rows } = await sql`SELECT COALESCE(free_pet_creates_used,0) AS c FROM users WHERE id = ${userId}::uuid LIMIT 1`;
    return rows.length ? Number(rows[0].c) : 0;
  } catch (e) {
    return 0;
  }
}

// 「前 3 只宠物第一次生成免费」的独立闸门（原子自增，同 consumeImageQuota 的写法）。
//   只服务 free 档；有码用户走的是下面 consumeImageQuota 的常规路径，压根不会调这个函数。
async function consumeFreePetCreate(userId) {
  const { rows } = await sql`UPDATE users SET free_pet_creates_used = COALESCE(free_pet_creates_used,0) + 1
    WHERE id = ${userId}::uuid AND COALESCE(free_pet_creates_used,0) < ${FREE_PET_CREATE_LIMIT} RETURNING free_pet_creates_used`;
  if (!rows.length) return { ok: false, count: await curFreePetCreateCount(userId) };
  return { ok: true, count: Number(rows[0].free_pet_creates_used) };
}

async function refundFreePetCreate(userId) {
  try {
    await sql`UPDATE users SET free_pet_creates_used = GREATEST(COALESCE(free_pet_creates_used,0) - 1, 0) WHERE id = ${userId}::uuid`;
  } catch (e) { /* 退还失败不阻断主流程 */ }
}

// 出图闸门（用户级 · 原子「自增并判上限」）。仿 video.js 范式：WHERE count<上限 RETURNING，无行返回=超限。
//   opts.isNewPetFirstShot：这次生成是不是「一只还没落库的新宠物的第一张」（由调用方按 create.js 的
//   mode 算好传进来，见 api/genai/image.js）。只有 free 档 + 这个成立时，才优先走「前 3 只免费」那条独立
//   计数；不成立 / 用完了 / 非 free 档，都落回下面这条常规的「改样子」共享额度，行为与老版一致。
//   返回 { ok, status?, count, limit, rerollLeft, unlimited, tier, usedFreeCreate }。
//   - ok:true  → 已消费 1 次，usedFreeCreate 标出消费的是哪个池子（refundImageQuota 退款要对症退）。
//   - ok:false → status:'limit'，两个池子（如果都摸过）都没有余量了，未自增。
//   - unlimited:true（dev 档 / 管理员）→ 直接放行、不自增、不判上限。
//   opts.openid：调用方 requireAuth 拿到的 auth.openid——管理员（isQuotaAdmin）不看码、直接无限。
export async function consumeImageQuota(userId, opts) {
  opts = opts || {};
  if (isQuotaAdmin(opts.openid)) {
    return { ok: true, unlimited: true, tier: 'admin', usedFreeCreate: false, count: await curImageCount(userId), limit: Infinity, rerollLeft: 9999 };
  }
  const code = await getUserBetaCode(userId);
  const tier = tierForCode(code); // 透传给调用方挑文案：free 档=新朋友额度用完，其余=码的额度用完

  if (tier === 'free' && opts.isNewPetFirstShot) {
    const free = await consumeFreePetCreate(userId);
    if (free.ok) {
      // rerollLeft 仍报「改样子」池子还剩几次——那才是用户在这张候选图上点「再试一次」真正能用的次数。
      const rerollLimit = quotaForCode(code).image;
      const rerollUsed = await curImageCount(userId);
      return {
        ok: true, unlimited: false, tier, usedFreeCreate: true,
        count: free.count, limit: FREE_PET_CREATE_LIMIT,
        rerollLeft: Math.max(0, rerollLimit - rerollUsed),
      };
    }
    // 前 3 只免费已经用完 → 落回下面的「改样子」共享额度（第 4 只及以后宠物的第一张，从这里出）。
  }

  const limit = quotaForCode(code).image;
  if (!Number.isFinite(limit)) {
    // dev 档：真无限 → 跳过自增/判上限。rerollLeft 给个大数让前端显示「还能再来」。
    return { ok: true, unlimited: true, tier, usedFreeCreate: false, count: await curImageCount(userId), limit: Infinity, rerollLeft: 9999 };
  }
  const { rows } = await sql`UPDATE users SET image_gen_count = COALESCE(image_gen_count,0) + 1
    WHERE id = ${userId}::uuid AND COALESCE(image_gen_count,0) < ${limit} RETURNING image_gen_count`;
  if (!rows.length) {
    return { ok: false, status: 'limit', unlimited: false, tier, usedFreeCreate: false, count: await curImageCount(userId), limit, rerollLeft: 0 };
  }
  const count = Number(rows[0].image_gen_count);
  return { ok: true, unlimited: false, tier, usedFreeCreate: false, count, limit, rerollLeft: Math.max(0, limit - count) };
}

// 出图失败退还（不白扣）。dev 档没自增 → 调用方应跳过（这里也用 GREATEST 防写负）。
//   usedFreeCreate 必须原样传回 consumeImageQuota 当时返回的那个值——退错池子会让「前 3 只免费」
//   和「改样子」两个计数对不上，看起来像是白嫖了一次。
export async function refundImageQuota(userId, usedFreeCreate) {
  if (usedFreeCreate) return refundFreePetCreate(userId);
  try {
    await sql`UPDATE users SET image_gen_count = GREATEST(COALESCE(image_gen_count,0) - 1, 0) WHERE id = ${userId}::uuid`;
  } catch (e) { /* 退还失败不阻断主流程 */ }
}

// 视频额度：取宠物 owner（=auth.userId）的码对应 video 上限。video.js 用它替代旧的全局 VIDEO_GEN_LIMIT。
//   返回 { limit, unlimited }。unlimited=true（dev 档 / 管理员）→ video.js 跳过自增/判上限。
//   openid：调用方 requireAuth 拿到的 auth.openid——管理员（isQuotaAdmin）不看码、直接无限。
export async function videoQuotaForUser(userId, openid) {
  if (isQuotaAdmin(openid)) return { limit: Infinity, unlimited: true };
  const code = await getUserBetaCode(userId);
  const limit = quotaForCode(code).video;
  return { limit, unlimited: !Number.isFinite(limit) };
}
