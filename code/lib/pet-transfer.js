// Permanent pet handoff. This is deliberately independent from boarding links:
// a transfer needs two authenticated confirmations (the owner sends, the new owner
// accepts), a narrow data snapshot, and a server-side audit trail before ownership
// can change.
//   → 新版小程序发出的邀请带 scope.instant=true：对方长按接下＝当场交接完成，原主人不再做第三下。
//   老版本发出的邀请（没有 instant）照旧走「接下 → 原主人最后确认」，因为老界面上跟原主人许诺过
//   「确认之前你随时能收回」——同一张邀请的规则只由发起那一刻的界面决定，不因后台升级而变。
import crypto from 'node:crypto';
import { sql } from './db.js';
import { decryptToken, encryptToken, tokenDigest } from './secret-token.js';

const DAY = 24 * 60 * 60 * 1000;
const INVITE_DAYS = Math.max(1, Math.min(14, parseInt(process.env.PET_TRANSFER_INVITE_DAYS, 10) || 7));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVE = ['invited', 'accepted', 'cooling_off'];

function err(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function clone(value) {
  return JSON.parse(JSON.stringify(value == null ? {} : value));
}

function activeStatus(value) {
  return ACTIVE.includes(String(value || ''));
}

function nextInviteToken() {
  return crypto.randomBytes(24).toString('base64url');
}

// 2026-08-13：白名单不再是【商家卖宠】这条路的门。
//   原设计是「主人之间转让」的灰度：一个环境变量里逗号分隔的账号清单。
//   用在商家上不成立——每加一个商家就要①拿到他账号的内部编号（用户自己拿不到）
//
//   改成【宠物自己就是凭据】：这只宠物身上有没有 provision.forMerchant。
//   那个标记只有管理接口发卡时打得上（api/admin/pet-provision.js 的 mint），
//   也就是说「谁是商家」由我们发卡时决定，不由一份要部署才能改的名单决定。
//   → 加新商家＝给他发一张标记过的卡，**零配置、零部署**。
//   主开关 PET_TRANSFER_ENABLED 保留，当总闸/急停用（配一次，以后不用再动）。
//
//   → 白名单整条拿掉，人人都能用；只剩总闸 PET_TRANSFER_ENABLED 当急停。
//   这不等于门变大了：发起 / 收回 / 确认交出仍然只有这只宠物【现在的主人】做得了
//   （api/pet/transfer.js requireOwnedPet、cancelTransfer / completeTransfer 的 SQL 条件），
//   接下仍然要拿着一张有效邀请。PET_TRANSFER_ALLOWLIST 这个环境变量从此不再被读。
export function transferFeature() {
  if (String(process.env.PET_TRANSFER_ENABLED || '').toLowerCase() !== 'true') return { available: false, reason: 'not_open' };
  return { available: true, reason: null };
}

// The current first release deliberately has a small scope. It never transfers an
// original owner's diary, expenses, walks, address, contacts, boarding card, or chat.
// 2026-08-13：新增【卖宠转让】场景 merchantSale。
//   由来：犬舍先持有做好的宠物（直播间能举起来），卖出去后转给买家。
//   它和「主人把宠物送给另一个人」在两点上要求相反，所以必须是一个显式场景，不是一堆散落的开关：
//     ① 健康记录【强制跟着走】——原设计里 health 要发起方勾选，商家忘勾＝买家拿不到疫苗史，
//        而疫苗史正是这只狗最该跟着走的东西（买家办犬证、续针都要）。
//     ② 【没有冷静期】——一手交钱一手交狗，当场就要给。
//        2026-09-23 起，普通主人之间的转让也统一改成没有冷静期了（见 acceptTransfer 的注释），
//        所以这一条已经不是 merchantSale 独有的差异，两种场景在「等待时长」上其实一样了——
//        merchantSale 仍然保留【健康记录强制跟着走】这一条差异，见①。
//   ⚠️ merchantSale 只能由服务端按「这只宠物是不是商家待售持有」判定，
//      **绝不能由客户端传进来**（否则任何人都能替自己的转让冒充卖宠场景，强制拿走对方没打算给的健康记录）。见 api/pet/transfer.js。
export function cleanTransferScope(input) {
  const raw = object(input);
  const memoryIds = Array.isArray(raw.memoryIds) ? raw.memoryIds : [];
  const seen = new Set();
  const merchantSale = raw.merchantSale === true;
  return {
    merchantSale,
    // 2026-09-28：新版小程序发出的邀请＝对方长按接下就当场完成（见文件头）。只认严格 true。
    //   由发起方的客户端带上来是可以的：它只决定【发起方自己】要不要保留最后确认那一下，碰不到别人的东西。
    instant: raw.instant === true,
    health: merchantSale ? true : raw.health === true,
    voiceProfile: raw.voiceProfile === true,
    memoryIds: memoryIds.map((id) => String(id || '').trim()).filter((id) => UUID_RE.test(id) && !seen.has(id) && seen.add(id)).slice(0, 30),
  };
}

function transferProfile(profile, includeHealth) {
  const source = object(profile);
  const out = {};
  // These are pet identity facts, not details about the original household.
  for (const key of ['birthday', 'sex', 'sterilized', 'chipId']) {
    if (source[key] !== undefined && source[key] !== null && source[key] !== '') out[key] = source[key];
  }
  if (!includeHealth) return out;
  const health = object(source.health);
  const selected = {};
  // 键名清单要跟 lib/pet-profile.js cleanHealth 一起加（2026-08-09）：漏一类＝那类记录转接时被落下。
  for (const key of ['vaccines', 'deworming', 'cares', 'symptoms', 'medications', 'weights', 'allergies', 'history', 'vetName', 'vetPhone']) {
    if (health[key] !== undefined && health[key] !== null) selected[key] = clone(health[key]);
  }
  if (Object.keys(selected).length) out.health = selected;
  // Older builds keep these health facts at the top level. They are only retained
  // when the originating owner has explicitly included health data.
  for (const key of ['vaccine', 'allergies', 'medication', 'history', 'vet']) {
    if (source[key] !== undefined && source[key] !== null && source[key] !== '') out[key] = clone(source[key]);
  }
  return out;
}

function voiceSnapshot(profile) {
  const p = object(profile);
  return {
    selfReference: String(p.selfReference || '我').slice(0, 12),
    speakingStyle: String(p.speakingStyle || 'gentle').slice(0, 20),
    likes: String(p.likes || '').slice(0, 160),
    fears: String(p.fears || '').slice(0, 160),
    comfort: String(p.comfort || '').slice(0, 160),
    phrases: Array.isArray(p.phrases) ? p.phrases.slice(0, 3).map((v) => String(v || '').slice(0, 36)).filter(Boolean) : [],
    boundaries: Array.isArray(p.boundaries) ? p.boundaries.slice(0, 8).map((v) => String(v || '').slice(0, 36)).filter(Boolean) : [],
  };
}

export function buildTransferSnapshot(pet, scope, voiceProfile, memories) {
  return {
    version: 1,
    profile: transferProfile(pet && pet.profile, scope.health),
    includeVoiceProfile: scope.voiceProfile === true,
    voiceProfile: scope.voiceProfile ? voiceSnapshot(voiceProfile) : null,
    // Text is retained in the protected transfer record only until handoff. It is
    // never returned to an invite holder before completion or put into audit logs.
    memories: (memories || []).map((m) => ({
      source_id: String(m.id), text: String(m.text || '').slice(0, 360),
      occurred_on: m.occurredOn || null, tags: Array.isArray(m.tags) ? m.tags.slice(0, 4) : [],
    })),
  };
}

export async function selectedMemories(petId, ownerId, ids) {
  if (!ids || !ids.length) return [];
  const { rows } = await sql`
    SELECT id, text, occurred_on, tags FROM pet_memories
    WHERE pet_id = ${petId} AND created_by_owner_id = ${ownerId}::uuid
      AND deleted_at IS NULL AND id = ANY(${ids}::uuid[])
  `;
  if (rows.length !== ids.length) throw err('有些记忆已不存在或不属于这只宠物', 409);
  return rows.map((row) => ({ id: row.id, text: row.text || '', occurredOn: row.occurred_on ? String(row.occurred_on).slice(0, 10) : '', tags: Array.isArray(row.tags) ? row.tags : [] }));
}

export async function createTransfer({ pet, fromOwnerId, recipientUserId, scope, snapshot }) {
  if (recipientUserId && !UUID_RE.test(recipientUserId)) throw err('接收人的交接码无效');
  if (recipientUserId && recipientUserId === fromOwnerId) throw err('不能把 TA 转接给自己');
  await sql`
    UPDATE pet_transfers SET status = 'cancelled', cancelled_at = now(), cancellation_reason = 'superseded', updated_at = now()
    WHERE pet_id = ${pet.id} AND from_owner_id = ${fromOwnerId}::uuid
      AND status = ANY(${ACTIVE}::text[])
  `;
  const token = nextInviteToken();
  const tokenHash = tokenDigest(token);
  const expiresAt = new Date(Date.now() + INVITE_DAYS * DAY).toISOString();
  const { rows } = await sql`
    INSERT INTO pet_transfers
      (pet_id, from_owner_id, recipient_user_id, status, invitation_token_hash, invitation_token_ciphertext, selected_scope, scope_snapshot, source_ownership_version, expires_at)
    VALUES
      (${pet.id}, ${fromOwnerId}::uuid, ${recipientUserId || null}::uuid, 'invited', ${tokenHash}, ${encryptToken(token)}, ${JSON.stringify(scope)}::jsonb, ${JSON.stringify(snapshot)}::jsonb, ${Number(pet.ownershipVersion || 1)}, ${expiresAt}::timestamptz)
    RETURNING *
  `;
  const transfer = rows[0];
  await Promise.all([
    sql`INSERT INTO pet_transfer_audit (transfer_id, actor_id, action, metadata) VALUES (${transfer.id}::uuid, ${fromOwnerId}::uuid, 'created', ${JSON.stringify({ health: scope.health, voiceProfile: scope.voiceProfile, memoryCount: scope.memoryIds.length })}::jsonb)`,
    ...scope.memoryIds.map((id) => sql`INSERT INTO pet_transfer_assets (transfer_id, asset_type, source_id, included_by_owner) VALUES (${transfer.id}::uuid, 'memory', ${id}, true)`),
  ]);
  return { transfer, token };
}

async function expireStaleTransfers(petId) {
  await sql`
    UPDATE pet_transfers SET status = 'expired', updated_at = now()
    WHERE status = 'invited' AND expires_at <= now()
      AND (${petId || null}::text IS NULL OR pet_id = ${petId || null})
  `;
}

async function rowByToken(token) {
  const hash = tokenDigest(token);
  const { rows } = await sql`SELECT * FROM pet_transfers WHERE invitation_token_hash = ${hash} LIMIT 1`;
  return rows[0] || null;
}

export function transferSummary(row, opts = {}) {
  if (!row) return null;
  const scope = object(row.selected_scope);
  const snapshot = object(row.scope_snapshot);
  const result = {
    id: row.id, petId: row.pet_id, status: row.status, expiresAt: row.expires_at,
    acceptedAt: row.accepted_at || null, coolingUntil: row.cooling_until || null,
    completedAt: row.completed_at || null, cancelledAt: row.cancelled_at || null,
    scope: {
      instant: scope.instant === true,
      health: scope.health === true,
      voiceProfile: scope.voiceProfile === true,
      memoryCount: Number(snapshot.memoryCount || (Array.isArray(snapshot.memories) ? snapshot.memories.length : 0)),
    },
  };
  if (opts.owner) {
    result.recipientBound = !!row.recipient_user_id;
    result.recipientAccepted = !!row.to_owner_id;
    result.cancellationReason = row.cancellation_reason || null;
    if (activeStatus(row.status) && row.invitation_token_ciphertext) {
      try { result.invitationToken = decryptToken(row.invitation_token_ciphertext); } catch (e) { result.invitationToken = null; }
    }
  }
  return result;
}

export async function previewTransfer(token, viewerId) {
  await expireStaleTransfers(null);
  const row = await rowByToken(token);
  if (!row) return null;
  const isRecipientInCoolingOff = row.status === 'cooling_off' && row.to_owner_id === viewerId;
  if ((!isRecipientInCoolingOff && row.status !== 'invited') || (row.status === 'invited' && new Date(row.expires_at).getTime() <= Date.now())) return null;
  if (row.from_owner_id === viewerId) throw err('原主人不能接受自己的转接邀请', 403);
  if (row.recipient_user_id && row.recipient_user_id !== viewerId) throw err('这张邀请只发给指定的新主人', 403);
  return row;
}

export async function acceptTransfer(token, userId) {
  const hash = tokenDigest(token);
  //   cooling_until 直接给 now()，completeTransfer 的 `cooling_until <= now()` 当场就成立。
  //   刻意【不新增状态】——状态机仍是 invited→cooling_off→completed，只是这一档的等待时长
  //   对所有场景都是 0，审计记录、取消路径、并发保护全部照旧生效。
  //   真正的防误触/防被骗保护不是靠等一天，是靠"两个人都要主动点一下"这个结构本身没变：
  //   原主人建邀请+转发（第一下）→ 新家人点接受（第二下）→ 原主人做最后确认（第三下，现在
  //   不用再等，接受完就能立刻点）。三次主动动作里少一次都转不成。
  const { rows } = await sql`
    UPDATE pet_transfers t SET
      to_owner_id = ${userId}::uuid,
      status = 'cooling_off',
      accepted_at = now(),
      cooling_until = now(),
      updated_at = now()
    WHERE t.invitation_token_hash = ${hash}
      AND t.status = 'invited' AND t.expires_at > now()
      AND t.from_owner_id <> ${userId}::uuid
      AND (t.recipient_user_id IS NULL OR t.recipient_user_id = ${userId}::uuid)
      AND EXISTS (SELECT 1 FROM pets p WHERE p.id = t.pet_id AND p.owner_id = t.from_owner_id)
    RETURNING t.*
  `;
  const transfer = rows[0];
  if (!transfer) throw err('这张转接邀请已失效、被收回或不属于你', 409);
  await sql`INSERT INTO pet_transfer_audit (transfer_id, actor_id, action, metadata) VALUES (${transfer.id}::uuid, ${userId}::uuid, 'accepted', '{}'::jsonb)`;
  if (object(transfer.selected_scope).instant !== true) return transfer;
  //   ⚠️ 本仓没有跨语句事务（见 lib/db.js），所以是「接下」「交完」两条语句：
  //      交完那条失败（名下有没走完的订单 / 这期间原主人收回了 / 宠物换了主人），
  //      就把这张邀请退回「等人接下」，对方处理好之后还能再长按一次——绝不留一张卡在半路的单子。
  try {
    return await completeTransfer(transfer.id, transfer.from_owner_id, userId);
  } catch (e) {
    const { rows: back } = await sql`
      UPDATE pet_transfers SET status = 'invited', to_owner_id = NULL, accepted_at = NULL, cooling_until = NULL, updated_at = now()
      WHERE id = ${transfer.id}::uuid AND status = 'cooling_off' AND to_owner_id = ${userId}::uuid
      RETURNING id
    `;
    if (back[0]) await sql`INSERT INTO pet_transfer_audit (transfer_id, actor_id, action, metadata) VALUES (${transfer.id}::uuid, ${userId}::uuid, 'accept_reverted', '{}'::jsonb)`;
    const busyOrder = back[0] && await petHasOpenOrders(transfer.pet_id);
    throw err(busyOrder
      ? '这会儿还交不过来：TA 名下还有一笔订单没走完。等原来的家人处理好，再长按一次就行'
      : '这张转接邀请已失效、被收回或不属于你', 409);
  }
}

// TA 名下有没有还没走完的订单（没付款 / 没送到 / 在退款）——和 completeTransfer 里挡住交接的是同一个条件。
//   发起交接时先查一遍：让原主人在发出去之前就知道，而不是等对方长按了才碰壁。
export async function petHasOpenOrders(petId) {
  const { rows } = await sql`
    SELECT 1 FROM orders WHERE pet_id = ${petId} AND status NOT IN ('delivered', 'refunded', 'canceled') LIMIT 1`;
  return rows.length > 0;
}

// 这个人是不是刚把这只交出去了：原主人开着交接页等对方长按，交完之后页面要认得出「已经到新家了」，
//   而不是冷冰冰一句「TA 现在不在你名下」。
export async function handedOffTransfer(petId, fromOwnerId) {
  const { rows } = await sql`
    SELECT * FROM pet_transfers
    WHERE pet_id = ${petId} AND from_owner_id = ${fromOwnerId}::uuid AND status = 'completed'
    ORDER BY completed_at DESC NULLS LAST LIMIT 1`;
  return rows[0] || null;
}

export async function cancelTransfer(transferId, actorId, reason = 'cancelled') {
  const { rows } = await sql`
    UPDATE pet_transfers SET status = 'cancelled', cancelled_at = now(), cancellation_reason = ${String(reason || 'cancelled').slice(0, 80)}, updated_at = now()
    WHERE id = ${transferId}::uuid AND status = ANY(${ACTIVE}::text[])
      AND (from_owner_id = ${actorId}::uuid OR to_owner_id = ${actorId}::uuid)
    RETURNING *
  `;
  const transfer = rows[0];
  if (!transfer) throw err('这张转接已经无法取消', 409);
  await sql`INSERT INTO pet_transfer_audit (transfer_id, actor_id, action, metadata) VALUES (${transfer.id}::uuid, ${actorId}::uuid, 'cancelled', ${JSON.stringify({ reason: String(reason || 'cancelled').slice(0, 80) })}::jsonb)`;
  return transfer;
}

// One SQL statement keeps the ownership switch and all immediately affected
// credentials together. A fulfilled order remains with the original purchaser;
// any pending fulfillment blocks completion rather than being moved by surprise.
// actorId：谁按下的这一下（审计用）。老流程是原主人自己确认；新流程由新主人长按接下时顺带完成。
export async function completeTransfer(transferId, fromOwnerId, actorId = fromOwnerId) {
  // 下面那条语句要动 pet_posts（hide_family_posts · 排 bug 5-3）：日常表是社交模块懒建的，先保证它在（线上早就有，这里是 no-op）。
  try { const { ensureSocial } = await import('./social.js'); await ensureSocial(); } catch (e) { /* 建不了就让下面那条语句自己报错 */ }
  const { rows } = await sql`
    WITH candidate AS (
      SELECT * FROM pet_transfers
      WHERE id = ${transferId}::uuid AND from_owner_id = ${fromOwnerId}::uuid
        AND status = 'cooling_off' AND cooling_until <= now() AND to_owner_id IS NOT NULL
      FOR UPDATE
    ), pet_changed AS (
      UPDATE pets p SET
        owner_id = c.to_owner_id,
        ownership_version = COALESCE(p.ownership_version, 1) + 1,
        profile = COALESCE(c.scope_snapshot->'profile', '{}'::jsonb),
        -- These fields can contain the original household's private timeline or
        -- point at original-owner social links / in-flight work. A new owner starts
        -- with a clean private surface instead of inheriting them by accident.
        ai_recap = NULL,
        ai_recap_at = NULL,
        home_layout = '[]'::jsonb,
        pending_video_job = NULL,
        pending_video_at = NULL,
        -- 🔴 2026-08-13：转出即摘掉「商家待售持有」标记。
        --   这个标记的作用是让每日提醒扫描跳过商家名下没卖出去的狗（否则 40 只未售＝每天 40 条推送）。
        --   一旦转到买家手上，它就必须消失——不清的话，买家的狗从此永远收不到疫苗/成长提醒，
        --   而且**没有任何报错**，是那种半年后才会有人发现的静默失效。
        provision = CASE WHEN p.provision ? 'forMerchant'
                         THEN (p.provision - 'forMerchant') || jsonb_build_object('soldAt', to_jsonb(now()))
                         ELSE p.provision END,
        updated_at = now()
      FROM candidate c
      WHERE p.id = c.pet_id AND p.owner_id = c.from_owner_id
        AND COALESCE(p.ownership_version, 1) = c.source_ownership_version
        AND NOT EXISTS (
          SELECT 1 FROM orders o WHERE o.pet_id = p.id
            AND o.status NOT IN ('delivered', 'refunded', 'canceled')
        )
      RETURNING p.id AS pet_id, c.id AS transfer_id, c.to_owner_id, c.scope_snapshot AS delivery_snapshot
    ), done AS (
      UPDATE pet_transfers t SET
        status = 'completed', completed_at = now(), updated_at = now(),
        -- The detailed delivery snapshot is needed only inside this statement. Once
        -- copied, retain a non-sensitive receipt rather than memory text or health
        -- content in the transfer record.
        scope_snapshot = jsonb_build_object(
          'version', COALESCE(p.delivery_snapshot->'version', '1'::jsonb),
          'includeVoiceProfile', COALESCE(p.delivery_snapshot->'includeVoiceProfile', 'false'::jsonb),
          'memoryCount', jsonb_array_length(COALESCE(p.delivery_snapshot->'memories', '[]'::jsonb))
        )
      FROM pet_changed p WHERE t.id = p.transfer_id
      RETURNING t.*, p.delivery_snapshot
    ), revoke_boarding AS (
      UPDATE boarding_tokens b SET status = 'revoked'
      FROM done d WHERE b.pet_id = d.pet_id AND b.status = 'active'
      RETURNING b.token
    ), move_nfc AS (
      UPDATE nfc_tokens n SET owner_id = d.to_owner_id
      FROM done d WHERE n.pet_id = d.pet_id AND n.status = 'active'
      RETURNING n.token
    ), move_tags AS (
      -- 🔴 实体身份牌（二维码方牌）跟着宠物走（项目负责人 2026-08-09 拍板；审计 P2-36 / 7-8）。
      --   在此之前只转了 nfc_tokens，pet_tags 留在旧主人名下，而交接页上却白纸黑字写着
      --   「贴在 TA 身上的卡片会转到新家人名下」——界面在承诺一件没做的事。
      --   后果不是"少转一张表"这么轻：牌物理上挂在猫脖子上跟去了新家，旧主人却仍能对它挂失，
      --   一挂 status='lost' / pet_id=NULL，新家人手里那块牌【当场变废铁】，且完全不知道为什么。
      -- ⚠️ last_owner_id 必须一并清空，只改 owner_id 不够：
      --   lib/pet-tag.js reportTagLost 的权限判定是「owner_id = 我 OR last_owner_id = 我」，
      --   留着 last_owner_id，旧主人照样挂得掉新主人的牌——等于这条修了个寂寞。
      --   清空的副作用是这块牌从旧主人的「我的身份牌」列表里消失（listTagsForOwner 查的正是这两列），
      --   而这恰恰是对的：牌已经不是他的了。
      UPDATE pet_tags g SET owner_id = d.to_owner_id, last_owner_id = NULL
      FROM done d WHERE g.pet_id = d.pet_id AND g.status = 'bound'
      RETURNING g.tag_id
    ), end_family AS (
      -- 「家人一起养」（2026-09-30 · 第二期 2b）：交给新主人＝原来这家的家人全部移出，
      --   没处理的申请作废、邀请链接收回、原主人拉黑的名单清掉（那是原主人的决定，新主人不知道）。
      --   新主人要家人，自己重新邀请。和换主人放在同一条语句里：不会出现「主人换了、老家人还看得到」的那一刻。
      UPDATE pet_members m SET status = 'removed', ended_at = now(), end_reason = 'transferred'
      FROM done d WHERE m.pet_id = d.pet_id AND m.status = 'active'
      RETURNING m.id
    ), hide_family_posts AS (
      -- 排 bug 5-3（2026-10-13）：原来那家的「家人可见」日常，交接后改成只有作者自己看得到。
      --   以前不动 pet_posts → 新主人在 TA 的日常里看得到原来那家所有家人帖和评论（那是原来那家人之间说的话）。
      --   同一条语句里做，和移出家人同一刻生效；作者自己（原主人 / 原家人）在「我的」里照样看得到自己写的。
      UPDATE pet_posts p SET visibility = 'private', private_reason = 'user'
      FROM done d WHERE (p.pet_id = d.pet_id OR p.also_pet_ids @> ARRAY[d.pet_id]::text[]) AND p.visibility = 'family'
      RETURNING p.id
    ), end_family_requests AS (
      UPDATE pet_member_requests r SET status = 'cancelled', decided_at = now()
      FROM done d WHERE r.pet_id = d.pet_id AND r.status = 'pending'
      RETURNING r.id
    ), end_family_invites AS (
      UPDATE pet_member_invites i SET status = 'revoked', revoked_at = now()
      FROM done d WHERE i.pet_id = d.pet_id AND i.status = 'active'
      RETURNING i.id
    ), end_family_blocks AS (
      DELETE FROM pet_member_blocks b USING done d WHERE b.pet_id = d.pet_id
      RETURNING b.id
    ), reset_voice_usage AS (
      DELETE FROM pet_voice_usage u USING done d WHERE u.pet_id = d.pet_id
      RETURNING u.pet_id
    ), keep_voice AS (
      INSERT INTO pet_voice_profiles
        (pet_id, owner_id, revision, self_reference, owner_reference, speaking_style, likes, fears, comfort, phrases, boundaries, ai_enabled, adult_confirmed, consent_version, consented_at)
      SELECT
        d.pet_id, d.to_owner_id, 1,
        COALESCE(d.delivery_snapshot->'voiceProfile'->>'selfReference', '我'), '',
        COALESCE(d.delivery_snapshot->'voiceProfile'->>'speakingStyle', 'gentle'),
        COALESCE(d.delivery_snapshot->'voiceProfile'->>'likes', ''),
        COALESCE(d.delivery_snapshot->'voiceProfile'->>'fears', ''),
        COALESCE(d.delivery_snapshot->'voiceProfile'->>'comfort', ''),
        COALESCE(d.delivery_snapshot->'voiceProfile'->'phrases', '[]'::jsonb),
        COALESCE(d.delivery_snapshot->'voiceProfile'->'boundaries', '[]'::jsonb),
        false, false, '', NULL
      FROM done d WHERE COALESCE((d.delivery_snapshot->>'includeVoiceProfile')::boolean, false)
      ON CONFLICT (pet_id) DO UPDATE SET
        owner_id = EXCLUDED.owner_id, revision = pet_voice_profiles.revision + 1,
        self_reference = EXCLUDED.self_reference, owner_reference = '', speaking_style = EXCLUDED.speaking_style,
        likes = EXCLUDED.likes, fears = EXCLUDED.fears, comfort = EXCLUDED.comfort,
        phrases = EXCLUDED.phrases, boundaries = EXCLUDED.boundaries,
        ai_enabled = false, adult_confirmed = false, consent_version = '', consented_at = NULL, updated_at = now()
      RETURNING pet_id
    ), remove_voice AS (
      DELETE FROM pet_voice_profiles vp USING done d
      WHERE vp.pet_id = d.pet_id AND NOT COALESCE((d.delivery_snapshot->>'includeVoiceProfile')::boolean, false)
      RETURNING vp.pet_id
    ), copied_memories AS (
      INSERT INTO pet_memories (pet_id, created_by_owner_id, text, occurred_on, tags, ai_scope, transfer_scope)
      SELECT d.pet_id, d.to_owner_id, m.text, m.occurred_on::date, COALESCE(m.tags, '[]'::jsonb), 'owner_only', 'never'
      FROM done d
      CROSS JOIN LATERAL jsonb_to_recordset(COALESCE(d.delivery_snapshot->'memories', '[]'::jsonb))
        AS m(text TEXT, occurred_on TEXT, tags JSONB)
      RETURNING id
    ), asset_done AS (
      UPDATE pet_transfer_assets a SET delivered_at = now()
      FROM done d WHERE a.transfer_id = d.id RETURNING a.id
    ), audited AS (
      INSERT INTO pet_transfer_audit (transfer_id, actor_id, action, metadata)
      SELECT d.id, ${actorId}::uuid, 'completed', '{}'::jsonb FROM done d
      RETURNING transfer_id
    )
    SELECT * FROM done
  `;
  const transfer = rows[0];
  if (!transfer) throw err('还不能完成转接：请确认对方已经接下、没有待处理订单，且当前主人未改变', 409);
  return transfer;
}

export async function ownerTransfers(petId, ownerId) {
  await expireStaleTransfers(petId);
  const { rows } = await sql`
    SELECT * FROM pet_transfers WHERE pet_id = ${petId} AND from_owner_id = ${ownerId}::uuid
    ORDER BY created_at DESC LIMIT 20
  `;
  return rows.map((row) => transferSummary(row, { owner: true }));
}

export async function pendingTransferCount(userId) {
  const { rows } = await sql`
    SELECT count(*)::int AS count FROM pet_transfers
    WHERE status = ANY(${ACTIVE}::text[])
      AND (from_owner_id = ${userId}::uuid OR to_owner_id = ${userId}::uuid OR recipient_user_id = ${userId}::uuid)
  `;
  return Number(rows[0]?.count || 0);
}
