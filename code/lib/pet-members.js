// 「家人一起养」——家人名单、加入申请、邀请链接、拉黑（第二期 2b · 2026-09-30）
//
//   入口「A（推荐）：扫牌加入 + 链接兜底。」——两条入口给的东西完全一样，不按入口分权限。
//   同意那一下必须是主人做，不能自动通过；主人点同意之前，申请人什么也看不到——连「这只宠物叫什么」都不回
//     （照 api/tag/index.js 牌没绑时的写法）。申请要能过期、能拒绝、能拉黑。
//   加入一律免费：这几张表和这条流程里不留任何和付费有关的字段或钩子。
// 09-15 已定、别再问：家人看不到开销和主人私密动态 · 主人不能被移除 · 最多 5 个家人 ·
//   家人不能改名换形象删宠物交给别人 · 帮忙照看的朋友收不到推送。
//
// 本文件只管「谁是家人」。家人能看 / 能记什么由 2c 的 lib/pet-access.js 统一判断；
//   🔴 api/pet/assistant.js 的主人检查绝不放宽（它读主人私密日记），家人版小助手照 boarding-assistant.js 另起。
//
// 我定的数（09-30，要改就改这里）：
//   申请 72 小时没人理就过期；被拒之后 24 小时内不能对同一只再发（防刷屏，家里人点错了第二天还能再发）；
//   拉黑＝一直发不了，直到主人放开；一只宠物同时最多 10 张没处理的申请，一个人同时最多 5 张；
//   邀请链接 7 天有效，7 天里谁拿到都能用来发申请；可以同时开着好几张（最多 5 张），主人想收回哪张就作废哪张。
//   宠物在「走丢」广播期间，扫牌发不了加入申请（扫牌的多半是捡到 TA 的人）；链接那条不受影响。
//
// ⚠️ 本仓没有跨语句事务：凡是要么都成要么都不成的写法，一律单条 CTE；「最多 5 个」靠库里的唯一索引卡死，
//   不靠先数一遍再插（两个申请同时被同意，数的那一刻都是 4 个）。
import crypto from 'node:crypto';
import { sql } from './db.js';
import { decryptToken, encryptToken, tokenDigest } from './secret-token.js';
import { isLostActive } from './pet-contact.js';

export const MAX_MEMBERS = 5;

// 🔴 名额（入场券批 C）：开关 FAMILY_FREE_LIMIT=1 时，主人之外【固定 2 位】家人；第 3 位起「即将开放」。
//   不设＝和以前一样，一律 5 位（部署了也不生效，新版小程序发布后再开）。
//     所以这里和牌数没有任何关系了，别再往回接。
//   已经超过 2 位的老宠物不踢人，只是不能再加——闸只放在「主人点同意」那一步。
//   名额只写在这里（familyCap）和 approveRequest 那条 CTE 里同一个式子，改一个记得改另一个。
export const FREE_FAMILY = 2;
export function familyFreeLimitOn() {
  return /^(1|true|on|yes)$/i.test(String(process.env.FAMILY_FREE_LIMIT || ''));
}
export function familyCap() {
  return familyFreeLimitOn() ? FREE_FAMILY : MAX_MEMBERS;
}
const HOUR = 60 * 60 * 1000;
const REQUEST_HOURS = 72;
const REJECT_COOLDOWN_HOURS = 24;
const INVITE_DAYS = 7;
const MAX_PENDING_PER_PET = 10;
const MAX_PENDING_PER_USER = 5;
const LABEL_MAX = 8;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const LABEL_PRESETS = ['妈妈', '爸爸', '爷爷', '奶奶', '外公', '外婆', '老公', '老婆', '室友', '家里人'];

function err(message, status = 400, extra) {
  const e = new Error(message);
  e.status = status;
  if (extra) Object.assign(e, extra);
  return e;
}

// 急停：配 PET_FAMILY_ENABLED=false 就整条关掉（接口一律回「暂时用不了」）。没配＝开着。
//   只关入口和家人名单的读写；交给新主人时清掉家人那一段（lib/pet-transfer.js）不受它管，一直生效。
export function familyFeature() {
  return String(process.env.PET_FAMILY_ENABLED || '').toLowerCase() !== 'false';
}

export function isUuid(v) { return UUID_RE.test(String(v || '')); }

// 称呼：去掉控制字符和多余空白，最多 8 个字（按字算，不按字节）。
export function cleanLabel(v) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, LABEL_MAX).join('');
}

export function isPresetLabel(v) { return LABEL_PRESETS.includes(String(v || '')); }

// ── 邀请链接 ────────────────────────────────────────────────────────────
const MAX_OPEN_INVITES = 5;

export async function createInvite(petId, ownerId) {
  const token = crypto.randomBytes(18).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * HOUR).toISOString();
  // 「是不是主人」「开着的还没满 5 张」和插新的放在同一条语句里（09-30 测试抓到过：先动旧链接再认主人，
  //   家人点一下「发邀请」虽然被拒，主人那张链接却已经没了）。旧的一张都不动。
  const { rows } = await sql`
    WITH own AS (
      SELECT id FROM pets WHERE id = ${petId} AND owner_id = ${ownerId}::uuid
    ), open_n AS (
      SELECT count(*)::int AS n FROM pet_member_invites i, own
      WHERE i.pet_id = own.id AND i.status = 'active' AND i.expires_at > now()
    )
    INSERT INTO pet_member_invites (pet_id, inviter_id, token_hash, token_ciphertext, expires_at)
    SELECT own.id, ${ownerId}::uuid, ${tokenDigest(token)}, ${encryptToken(token)}, ${expiresAt}::timestamptz
    FROM own, open_n WHERE open_n.n < ${MAX_OPEN_INVITES}
    RETURNING id, expires_at`;
  if (!rows[0]) {
    const { rows: own } = await sql`SELECT 1 FROM pets WHERE id = ${petId} AND owner_id = ${ownerId}::uuid`;
    if (!own[0]) throw err('只有主人能邀请家人', 403);
    throw err(`已经有 ${MAX_OPEN_INVITES} 张邀请还开着，先收回一张再发`, 409);
  }
  return { id: rows[0].id, token, expiresAt: rows[0].expires_at };
}

// 收回：带 inviteId 只收那一张；不带就收回这只宠物所有开着的。
export async function revokeInvite(petId, ownerId, inviteId = null) {
  const { rows } = await sql`
    UPDATE pet_member_invites i SET status = 'revoked', revoked_at = now()
    FROM pets p
    WHERE i.pet_id = ${petId} AND i.status = 'active' AND p.id = i.pet_id AND p.owner_id = ${ownerId}::uuid
      AND (${inviteId || null}::uuid IS NULL OR i.id = ${inviteId || null}::uuid)
    RETURNING i.id`;
  return rows.length;
}

// 主人那边看得到的开着的链接（可以再转发同一张）+ 每张被用来发过几次申请。
async function openInvites(petId) {
  const { rows } = await sql`
    SELECT i.id, i.token_ciphertext, i.expires_at, i.created_at,
      (SELECT count(*)::int FROM pet_member_requests r WHERE r.invite_id = i.id) AS used
    FROM pet_member_invites i
    WHERE i.pet_id = ${petId} AND i.status = 'active' AND i.expires_at > now()
    ORDER BY i.created_at DESC`;
  const out = [];
  for (const r of rows) {
    let token = null;
    try { token = decryptToken(r.token_ciphertext); } catch (e) { token = null; }
    if (token) out.push({ id: r.id, token, expiresAt: r.expires_at, createdAt: r.created_at, used: r.used });
  }
  return out;
}

// ── 入口：扫的牌 / 点的链接 → 是哪只宠物 ─────────────────────────────────
// 认不出来一律回 null，调用方只说一句「这个入口加入不了」，不区分原因（不泄露牌 / 链接是否真的存在过）。
export async function resolveEntry({ tagId, invite } = {}) {
  if (tagId) {
    const { rows } = await sql`
      SELECT g.pet_id, p.profile->'lost' AS lost FROM pet_tags g JOIN pets p ON p.id = g.pet_id
      WHERE g.tag_id = ${String(tagId)} AND g.status = 'bound' LIMIT 1`;
    const r = rows[0];
    if (!r) return null;
    // 走丢广播期间扫牌的多半是捡到 TA 的人：这条入口先关着，家里人用主人发的链接。
    if (isLostActive(r.lost)) return null;
    return { petId: r.pet_id, via: 'tag', inviteId: null };
  }
  if (invite) {
    const { rows } = await sql`
      SELECT i.id, i.pet_id FROM pet_member_invites i JOIN pets p ON p.id = i.pet_id
      WHERE i.token_hash = ${tokenDigest(String(invite))} AND i.status = 'active' AND i.expires_at > now()
        AND p.owner_id = i.inviter_id
      LIMIT 1`;
    const r = rows[0];
    if (!r) return null;
    return { petId: r.pet_id, via: 'link', inviteId: r.id };
  }
  return null;
}

// ── 发申请 ──────────────────────────────────────────────────────────────
// 回给申请人的只有「发出去了 / 已经是家人了」和申请编号；宠物是谁、主人是谁一概不回。
//   唯一例外：已经是家人（主人早就同意过）→ 回 petId，他本来就看得到。
export async function requestToJoin({ userId, entry, label }) {
  const petId = entry.petId;
  const { rows: petRows } = await sql`SELECT owner_id FROM pets WHERE id = ${petId} LIMIT 1`;
  if (!petRows[0]) throw err('这个入口现在加入不了', 404);
  if (petRows[0].owner_id === userId) throw err('这是你自己家的，不用申请', 409, { own: true });

  const { rows: mem } = await sql`
    SELECT id FROM pet_members WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'active' LIMIT 1`;
  if (mem[0]) return { state: 'member', petId };

  // 被拉黑 / 刚被拒：说法一样，不告诉对方是哪一种。
  const { rows: stop } = await sql`
    SELECT 1 FROM pet_member_blocks WHERE pet_id = ${petId} AND user_id = ${userId}::uuid
    UNION ALL
    SELECT 1 FROM pet_member_requests
    WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'rejected'
      AND decided_at > now() - make_interval(hours => ${REJECT_COOLDOWN_HOURS}::int)
    LIMIT 1`;
  if (stop[0]) throw err('这会儿发不了申请，过一阵再试试', 409, { held: true });

  await expireStale(petId);
  const { rows: mine } = await sql`
    SELECT id FROM pet_member_requests WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'pending' LIMIT 1`;
  if (mine[0]) return { state: 'pending', requestId: mine[0].id };

  const { rows: cnt } = await sql`
    SELECT
      (SELECT count(*)::int FROM pet_member_requests WHERE pet_id = ${petId} AND status = 'pending') AS per_pet,
      (SELECT count(*)::int FROM pet_member_requests WHERE user_id = ${userId}::uuid AND status = 'pending' AND expires_at > now()) AS per_user`;
  if (cnt[0].per_pet >= MAX_PENDING_PER_PET) throw err('这会儿发不了申请，过一阵再试试', 409, { held: true });
  if (cnt[0].per_user >= MAX_PENDING_PER_USER) throw err('你还有好几个申请在等回复，等对方回了再发', 409);

  const expiresAt = new Date(Date.now() + REQUEST_HOURS * HOUR).toISOString();
  const { rows } = await sql`
    INSERT INTO pet_member_requests (pet_id, user_id, via, invite_id, label, expires_at)
    VALUES (${petId}, ${userId}::uuid, ${entry.via}, ${entry.inviteId || null}::uuid, ${cleanLabel(label)}, ${expiresAt}::timestamptz)
    ON CONFLICT DO NOTHING
    RETURNING id`;
  if (rows[0]) return { state: 'pending', requestId: rows[0].id, created: true };
  // 同一个人两下同时点：另一下已经插进去了，就用那一张。
  const { rows: again } = await sql`
    SELECT id FROM pet_member_requests WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'pending' LIMIT 1`;
  if (again[0]) return { state: 'pending', requestId: again[0].id };
  throw err('刚才没发出去，再点一次', 409);
}

async function expireStale(petId) {
  await sql`
    UPDATE pet_member_requests SET status = 'expired', decided_at = now()
    WHERE status = 'pending' AND expires_at <= now()
      AND (${petId || null}::text IS NULL OR pet_id = ${petId || null})`;
}

export async function cancelMyRequest(requestId, userId) {
  const { rows } = await sql`
    UPDATE pet_member_requests SET status = 'cancelled', decided_at = now()
    WHERE id = ${requestId}::uuid AND user_id = ${userId}::uuid AND status = 'pending'
    RETURNING id`;
  if (!rows[0]) throw err('这条申请已经处理过了', 409);
  return true;
}

// 申请人自己那边：我发过的申请 + 我在哪几只宠物家里。
//   没同意的申请不带宠物任何信息；拒绝和拉黑都显示成 declined（不告诉他被拉黑）。
export async function myFamily(userId) {
  await expireStale(null);
  const { rows: reqs } = await sql`
    SELECT r.id, r.pet_id, r.status, r.via, r.label, r.created_at, r.decided_at,
      EXISTS (SELECT 1 FROM pet_members m WHERE m.pet_id = r.pet_id AND m.user_id = r.user_id AND m.status = 'active') AS is_member
    FROM pet_member_requests r
    WHERE r.user_id = ${userId}::uuid AND r.created_at > now() - interval '30 days'
    ORDER BY r.created_at DESC LIMIT 20`;
  const { rows: mems } = await sql`
    SELECT pet_id, label, created_at FROM pet_members
    WHERE user_id = ${userId}::uuid AND status = 'active' ORDER BY created_at ASC`;
  return {
    requests: reqs.map((r) => {
      const status = r.status === 'blocked' || r.status === 'rejected' ? 'declined' : r.status;
      const out = { id: r.id, status, via: r.via, label: r.label, createdAt: r.created_at, decidedAt: r.decided_at || null };
      if (r.status === 'approved' && r.is_member) out.petId = r.pet_id;
      return out;
    }),
    memberships: mems.map((m) => ({ petId: m.pet_id, label: m.label, since: m.created_at })),
  };
}

// ── 主人那边 ────────────────────────────────────────────────────────────
function memberView(m) { return { id: m.id, label: m.label, via: m.via, since: m.created_at }; }

export async function ownerFamily(petId, ownerId) {
  const { rows: own } = await sql`SELECT 1 FROM pets WHERE id = ${petId} AND owner_id = ${ownerId}::uuid LIMIT 1`;
  if (!own[0]) return null;
  await expireStale(petId);
  const [members, requests, blocks, invites] = await Promise.all([
    sql`SELECT * FROM pet_members WHERE pet_id = ${petId} AND status = 'active' ORDER BY created_at ASC`,
    // 🔁 排 bug 5-4（2026-10-13）：申请里只有对方自己写的称呼（谁都能自称「妈妈」）——带上「用的是哪张邀请」（那张是哪天发的），
    //   主人对得上「我前天发在家人群里的那张」才点同意。扫牌来的照旧只说扫牌。
    sql`SELECT r.id, r.label, r.via, r.created_at, r.expires_at, i.created_at AS invite_at
        FROM pet_member_requests r LEFT JOIN pet_member_invites i ON i.id = r.invite_id
        WHERE r.pet_id = ${petId} AND r.status = 'pending' ORDER BY r.created_at DESC`,
    sql`SELECT id, label, created_at FROM pet_member_blocks WHERE pet_id = ${petId} ORDER BY created_at DESC`,
    openInvites(petId),
  ]);
  // max＝这只现在的名额（开关没开＝5，和以前一样）；left＝还能加几位（超额的老宠物是 0，不是负数）。
  //   soon＝满了以后摆「第 3 位起即将开放」（开关开着）；false＝到 5 位了，只能先移除一位。
  const max = familyCap();
  return {
    max,
    left: Math.max(0, max - members.rows.length),
    soon: max < MAX_MEMBERS,
    members: members.rows.map(memberView),
    requests: requests.rows.map((r) => ({ id: r.id, label: r.label, via: r.via, createdAt: r.created_at, expiresAt: r.expires_at, inviteAt: r.invite_at || null })),
    blocked: blocks.rows.map((b) => ({ id: b.id, label: b.label, since: b.created_at })),
    invites,
  };
}

// 主人名下所有宠物加起来还有几张没处理的申请（「我的」页 / 宠物页的小红点用）。
export async function ownerPendingCount(ownerId) {
  const { rows } = await sql`
    SELECT count(*)::int AS n FROM pet_member_requests r JOIN pets p ON p.id = r.pet_id
    WHERE p.owner_id = ${ownerId}::uuid AND r.status = 'pending' AND r.expires_at > now()`;
  return Number(rows[0]?.n || 0);
}

export async function approveRequest(requestId, ownerId, label) {
  const override = cleanLabel(label);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { rows } = await sql`
      WITH req AS (
        SELECT r.id, r.pet_id, r.user_id, r.via, r.label
        FROM pet_member_requests r JOIN pets p ON p.id = r.pet_id
        WHERE r.id = ${requestId}::uuid AND r.status = 'pending' AND r.expires_at > now()
          AND p.owner_id = ${ownerId}::uuid AND r.user_id <> p.owner_id
          AND NOT EXISTS (SELECT 1 FROM pet_member_blocks b WHERE b.pet_id = r.pet_id AND b.user_id = r.user_id)
        FOR UPDATE OF r
      ), cap AS (
        -- 同 familyCap：开关开＝固定 2 位，没开＝5。和牌数无关。
        SELECT ${familyCap()}::int AS n FROM req
      ), free_slot AS (
        -- 🔴 两道一起才不漏：只数「号 ≤ 名额」会漏（名额 3、占着 2/3/4 号时 1 号空着还能进），
        --   只数「人数 < 名额」并发会一起穿过；两道都卡 + 同时来的会抢同一个最小空号（唯一索引只让一个进）。
        SELECT s AS slot FROM req, cap, generate_series(1, cap.n) s
        WHERE NOT EXISTS (SELECT 1 FROM pet_members m WHERE m.pet_id = req.pet_id AND m.status = 'active' AND m.slot = s)
          AND (SELECT count(*) FROM pet_members m WHERE m.pet_id = req.pet_id AND m.status = 'active') < cap.n
        ORDER BY s LIMIT 1
      ), ins AS (
        INSERT INTO pet_members (pet_id, user_id, label, slot, via, approved_by)
        SELECT req.pet_id, req.user_id, COALESCE(NULLIF(${override}, ''), req.label), f.slot, req.via, ${ownerId}::uuid
        FROM req, free_slot f
        ON CONFLICT DO NOTHING
        RETURNING *
      ), decided AS (
        UPDATE pet_member_requests r SET status = 'approved', decided_at = now(), decided_by = ${ownerId}::uuid
        FROM ins WHERE r.id = ${requestId}::uuid
        RETURNING r.id
      )
      SELECT ins.* FROM ins`;
    if (rows[0]) return memberView(rows[0]);

    // 没插进去：分清是哪一种，再决定报什么 / 要不要再来一次。
    const { rows: st } = await sql`
      SELECT r.status, r.pet_id, r.user_id, r.expires_at > now() AS live, p.owner_id = ${ownerId}::uuid AS mine,
        EXISTS (SELECT 1 FROM pet_member_blocks b WHERE b.pet_id = r.pet_id AND b.user_id = r.user_id) AS blocked,
        (SELECT count(*)::int FROM pet_members m WHERE m.pet_id = r.pet_id AND m.status = 'active') AS active_n,
        (SELECT m.id FROM pet_members m WHERE m.pet_id = r.pet_id AND m.user_id = r.user_id AND m.status = 'active' LIMIT 1) AS member_id
      FROM pet_member_requests r JOIN pets p ON p.id = r.pet_id
      WHERE r.id = ${requestId}::uuid LIMIT 1`;
    const s = st[0];
    if (!s || !s.mine) throw err('找不到这条申请', 404);
    if (s.status !== 'pending' || !s.live || s.blocked) throw err('这条申请已经处理过或过期了', 409);
    if (s.member_id) {
      // 同一个人早就是家人了（比如两条入口各发了一张、另一张先被同意）：这张也算同意，不重复加。
      await sql`UPDATE pet_member_requests SET status = 'approved', decided_at = now(), decided_by = ${ownerId}::uuid
                WHERE id = ${requestId}::uuid AND status = 'pending'`;
      const { rows: m } = await sql`SELECT * FROM pet_members WHERE id = ${s.member_id}::uuid`;
      return memberView(m[0]);
    }
    const cap = familyCap();
    if (s.active_n >= cap) {
      // 开关开着、2 位满了 → 第 3 位起即将开放（前端摆说明，不引导绑牌、不引导买）；到 5 位了 → 只能先移除一位。
      if (cap < MAX_MEMBERS) throw err('照顾 TA 的人已经满啦，第 3 位起的一起照顾即将开放', 409, { full: true, soon: true, max: cap });
      throw err(`已经有 ${MAX_MEMBERS} 位家人一起照顾了，先移除一位再同意`, 409, { full: true, max: cap });
    }
    // 剩下的只可能是：两个申请同时被同意，抢到了同一个空位。再来一次就会拿到下一个空位。
  }
  throw err('刚才没成，再点一次同意', 409);
}

// 拒绝；block=true 就是「拒绝，不再接收」。已经拒绝过 / 过期了的，也还能补一下拉黑。
export async function rejectRequest(requestId, ownerId, { block = false } = {}) {
  const allowed = block ? ['pending', 'rejected', 'expired'] : ['pending'];
  const { rows } = await sql`
    WITH req AS (
      SELECT r.id FROM pet_member_requests r JOIN pets p ON p.id = r.pet_id
      WHERE r.id = ${requestId}::uuid AND r.status = ANY(${allowed}::text[]) AND p.owner_id = ${ownerId}::uuid
      FOR UPDATE OF r
    ), upd AS (
      UPDATE pet_member_requests r SET status = ${block ? 'blocked' : 'rejected'}, decided_at = now(), decided_by = ${ownerId}::uuid
      FROM req WHERE r.id = req.id
      RETURNING r.*
    ), blk AS (
      INSERT INTO pet_member_blocks (pet_id, user_id, label, blocked_by)
      SELECT pet_id, user_id, label, ${ownerId}::uuid FROM upd WHERE ${block}::boolean
      ON CONFLICT (pet_id, user_id) DO NOTHING
      RETURNING id
    )
    SELECT id, pet_id FROM upd`;
  if (!rows[0]) throw err('这条申请已经处理过了', 409);
  return { id: rows[0].id, petId: rows[0].pet_id };
}

// 主人移除一位家人；block=true 就是「移除，不再接收」。对方马上什么都看不到（2c 的权限判断只认 status='active'）。
export async function removeMember(memberId, ownerId, { block = false } = {}) {
  const { rows } = await sql`
    WITH gone AS (
      UPDATE pet_members m SET status = 'removed', ended_at = now(), end_reason = 'removed_by_owner'
      FROM pets p
      WHERE m.id = ${memberId}::uuid AND m.status = 'active' AND p.id = m.pet_id AND p.owner_id = ${ownerId}::uuid
      RETURNING m.*
    ), blk AS (
      INSERT INTO pet_member_blocks (pet_id, user_id, label, blocked_by)
      SELECT pet_id, user_id, label, ${ownerId}::uuid FROM gone WHERE ${block}::boolean
      ON CONFLICT (pet_id, user_id) DO NOTHING
      RETURNING id
    )
    SELECT id, pet_id FROM gone`;
  if (!rows[0]) throw err('这位家人已经不在名单里了', 409);
  return { id: rows[0].id, petId: rows[0].pet_id };
}

export async function relabelMember(memberId, ownerId, label) {
  const l = cleanLabel(label);
  if (!l) throw err('称呼不能空着');
  const { rows } = await sql`
    UPDATE pet_members m SET label = ${l}
    FROM pets p
    WHERE m.id = ${memberId}::uuid AND m.status = 'active' AND p.id = m.pet_id AND p.owner_id = ${ownerId}::uuid
    RETURNING m.*`;
  if (!rows[0]) throw err('这位家人已经不在名单里了', 409);
  return memberView(rows[0]);
}

export async function unblock(blockId, ownerId) {
  const { rows } = await sql`
    DELETE FROM pet_member_blocks b USING pets p
    WHERE b.id = ${blockId}::uuid AND p.id = b.pet_id AND p.owner_id = ${ownerId}::uuid
    RETURNING b.id`;
  if (!rows[0]) throw err('已经放开了', 409);
  return true;
}

// 家人自己点「不再一起照顾」。
export async function leavePet(petId, userId) {
  const { rows } = await sql`
    UPDATE pet_members SET status = 'left', ended_at = now(), end_reason = 'left'
    WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'active'
    RETURNING id`;
  if (!rows[0]) throw err('你已经不在这只的家人名单里了', 409);
  return true;
}

// ── 给别处用的判断（2c 的 lib/pet-access.js 会建在这上面）──────────────
export async function activeMembership(petId, userId) {
  if (!petId || !isUuid(userId)) return null;
  const { rows } = await sql`
    SELECT id, label, created_at, prefs FROM pet_members
    WHERE pet_id = ${petId} AND user_id = ${userId}::uuid AND status = 'active' LIMIT 1`;
  const r = rows[0];
  // prefs.due：到期提醒开没开（没存＝开，见 lib/family-reminders.js）
  return r ? { id: r.id, label: r.label, since: r.created_at, dueReminders: !(r.prefs && r.prefs.due === false) } : null;
}

export async function memberPetIds(userId) {
  if (!isUuid(userId)) return [];
  const { rows } = await sql`
    SELECT pet_id FROM pet_members WHERE user_id = ${userId}::uuid AND status = 'active' ORDER BY created_at ASC`;
  return rows.map((r) => r.pet_id);
}
