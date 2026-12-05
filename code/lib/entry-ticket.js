//
// 10-07 看了方案定：**只锁新建自己的宠物**——看朋友主页、点转发链接、当家人、逛商店、扫牌落地页照样开着。
//
// 能建的凭据（满足一条就行）：
//   ① 开关没开                       → 和以前一模一样（部署了也不生效，新版小程序过审发布后再开）
//   ③ 老用户：开关时刻之前注册、且那时已经在做宠物了 → 完全照旧（含再建）。「之前的用户先不算」
//   ④ 当场扫一块没绑过的牌            → 建档＋绑这块牌一步完成（api/pets/index.js 的单条 CTE），一块牌只建一只
//   （领取卡不走这里：/api/pet/claim 是把现成的宠物 UPDATE 给他，本来就不经过新建）
//
// 🔴 规则只写在这一个文件（照 lib/pet-unlock.js canGenerateVideo 的样子）：建宠物接口、出图接口的「新宠物第一张」、
//    /api/me 给前端的显隐，都只问这里。
//
// 🔴 开关只有一个环境变量 ENTRY_TAG_REQUIRED_FROM=<时刻>，例如 2026-10-20T00:00:00+08:00：
//    · 不设 / 写错 → 关（写错会在 /healthz 的 entryTicket 块看到 misconfigured，不会悄悄锁人）
//    · 设了 → 开，而且这个时刻就是「老用户」的分界——开关和分界是同一个值，不会出现「开了却忘了配分界、把老用户全锁外面」。
//    为什么不用 pets.created_at 单独判：领取卡的宠物 created_at 是商家入库那天、转交保留原 created_at、
//      删光宠物的老用户就查不到了。所以「那时已经在做宠物了」＝下面三样有一样：
//      名下有分界前建的宠物 / 出过图（image_gen_count）/ 用过「前 3 只免费」（free_pet_creates_used）。
//      三样都要配上「分界前注册」——访客点开链接也会自动建号，光看注册时间会把路过的人全算成老用户。
//    ⚠️ 已知的一条缝：分界前注册、从没做过宠物的人，改前端把「新宠物第一张」标成「改样子」，出了图就会被算成老用户。
//      要改包才做得到、且额度照扣，先不堵；真要堵就给这两个计数加时间戳。

import { sql } from './db.js';
import { isQuotaAdmin, generationQuotaFor } from './quota.js';

function parseFrom(raw) {
  const s = String(raw || '').trim();
  if (!s) return { on: false, from: null, misconfigured: false };
  const t = Date.parse(s);
  if (Number.isNaN(t)) return { on: false, from: null, misconfigured: true };
  return { on: true, from: new Date(t).toISOString(), misconfigured: false };
}

export function entryEnv() {
  return parseFrom(process.env.ENTRY_TAG_REQUIRED_FROM);
}

// 有过「写错没生效」时 console 只说一次，别刷日志。
let warned = false;

/**
 * 这个人现在能不能【不带牌】新建一只宠物。
 * @returns {Promise<{allowed:boolean, via:'off'|'admin'|'dev'|'old'|null}>}
 *   allowed=false 时只剩「扫一块没绑过的牌」这条路（见 tagUsableForEntry）。
 */
export async function entryCredential({ userId, openid }) {
  const env = entryEnv();
  if (!env.on) {
    if (env.misconfigured && !warned) {
      warned = true;
      console.warn('[entry-ticket] ENTRY_TAG_REQUIRED_FROM 写错了、按「关」处理：', process.env.ENTRY_TAG_REQUIRED_FROM);
    }
    return { allowed: true, via: 'off' };
  }
  if (isQuotaAdmin(openid)) return { allowed: true, via: 'admin' };
  const { rows } = await sql`
    SELECT u.created_at, u.beta_code,
      (u.created_at < ${env.from}::timestamptz) AS reg_before,
      (COALESCE(u.image_gen_count, 0) > 0
        OR COALESCE(u.free_pet_creates_used, 0) > 0
        OR EXISTS (SELECT 1 FROM pets p WHERE p.owner_id = u.id AND p.created_at < ${env.from}::timestamptz)
      ) AS made_before
    FROM users u WHERE u.id = ${userId}::uuid LIMIT 1
  `;
  const row = rows[0];
  if (!row) return { allowed: false, via: null };
  if (!Number.isFinite(generationQuotaFor(row, openid).image)) return { allowed: true, via: 'dev' };
  if (row.reg_before && row.made_before) return { allowed: true, via: 'old' };
  return { allowed: false, via: null };
}

/**
 * 这块牌现在能不能拿来给【这个人】建档：没绑、且（出厂新牌 或 上次就是他解绑的）。
 * 只是「先看一眼」——出图前用它省下一次白花的出图；真正占牌是建档那条 CTE（并发下先到先得）。
 */
export async function tagUsableForEntry(tagId, userId) {
  const id = String(tagId || '').trim();
  if (!id || id.length > 64) return false;
  const { rows } = await sql`
    SELECT 1 FROM pet_tags
    WHERE tag_id = ${id} AND status = 'unbound'
      AND (last_owner_id IS NULL OR last_owner_id = ${userId}::uuid)
      AND entry_used_at IS NULL   -- 这块牌建过一次档了，不能再当入场券（排 bug 3-5 · 2026-10-13）
    LIMIT 1
  `;
  return rows.length > 0;
}

// 前端拿到这两种 code 就去「建档需要一块身份牌」说明页（新版）；老版本只会弹 error 那句话。
export const ENTRY_REQUIRED = { error: '给 TA 建档需要一块身份牌', code: 'entry_ticket_required' };
export const TAG_TAKEN = { error: '这块牌已经有主人了，换一块试试', code: 'tag_taken' };

/** /healthz 用：开关现在是什么状态（不含任何用户数据）。 */
export function entryStatus() {
  const env = entryEnv();
  return { on: env.on, from: env.from, misconfigured: env.misconfigured };
}
