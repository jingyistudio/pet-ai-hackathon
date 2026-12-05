//
// 领取卡只负责「第一次把宠物领回家」。所有卡印同一个通用二维码，卡上各印一个一次性领取码。
// 与金属身份牌（lib/pet-tag.js）是两套完全独立的凭据，不共用表、不共用端点。
//
// ⚠️ 本仓【没有事务】（lib/db.js：每条 SQL 各走各的连接）。凡「必须一起成功」的多表写入，
//    唯一正确写法是单条 data-modifying CTE（先例 lib/pet-transfer.js completeTransfer）。
import { sql } from './db.js';
import {
  generateClaimCode, normalizeClaimCode, isWellFormedClaimCode,
  claimCodeLookup, hashClaimCode, verifyClaimCode,
} from './claim-code.js';

export const PROVISIONED = 'provisioned';

const SOFT_LOCK_AFTER = 5;     // 连错几次进冷却
const SOFT_LOCK_MINUTES = 15;  // 冷却多久自动解开（不做永久锁死，零客服成本）
const HARD_LOCK_AFTER = 10;    // 累计到几次硬锁，须内部同事解锁

// ── 发码 ────────────────────────────────────────────────────────────────
// 给一只已确认的待认领宠物发一张领取卡。返回 { code } —— 明文【只此一次】，不落库。
// 「一宠一张有效卡」由唯一索引 idx_claim_codes_one_active 在数据库层兜底；
// 冲突时 ON CONFLICT DO NOTHING 落成零行 → 返回 null → 端点回友好的 409（不抛 23505 变 500）。
export async function issueClaimCode(petId, { batch = null, issuedBy = null } = {}) {
  const code = generateClaimCode();
  const normalized = normalizeClaimCode(code);
  const { rows } = await sql`
    INSERT INTO claim_codes (code_lookup, code_hash, pet_id, status, batch, issued_by)
    VALUES (${claimCodeLookup(normalized)}, ${await hashClaimCode(normalized)}, ${petId}, 'active', ${batch}, ${issuedBy})
    ON CONFLICT DO NOTHING
    RETURNING id
  `;
  return rows[0] ? { code } : null;
}

// 换一张新码（卡印错/丢了）。旧码立即失效。同样只返回一次明文。
export async function rotateClaimCode(petId, { batch = null, issuedBy = null } = {}) {
  const voided = await voidClaimCode(petId);
  if (!voided) return null;
  return issueClaimCode(petId, { batch, issuedBy });
}

// 作废该宠物当前那张有效卡。作废后唯一索引即释放，可以补发。
export async function voidClaimCode(petId) {
  const { rows } = await sql`
    UPDATE claim_codes SET status = 'void'
    WHERE pet_id = ${petId} AND status = 'active'
    RETURNING id
  `;
  return !!rows[0];
}

// 人工解锁（顾客手滑连错太多次）
export async function unlockClaimCode(petId) {
  const { rows } = await sql`
    UPDATE claim_codes SET attempts = 0, locked_until = NULL
    WHERE pet_id = ${petId} AND status = 'active'
    RETURNING id
  `;
  return !!rows[0];
}

export async function getActiveClaimCode(petId) {
  const { rows } = await sql`
    SELECT * FROM claim_codes WHERE pet_id = ${petId} AND status = 'active' LIMIT 1
  `;
  return rows[0] || null;
}

// ── 领取 ────────────────────────────────────────────────────────────────
// 锁定状态：'infinity' 经驱动可能变成 Infinity / 'infinity' / Invalid Date，
// 一律按硬锁处理（fail-safe：宁可锁住等人工解，也不放行）。
export function lockState(row) {
  const raw = row && row.locked_until;
  if (!raw) return { locked: false, hardLocked: false, until: null };
  const d = raw instanceof Date ? raw : new Date(raw);
  if (!Number.isFinite(d.getTime())) return { locked: true, hardLocked: true, until: null };
  if (d > new Date()) return { locked: true, hardLocked: false, until: d.toISOString() };
  return { locked: false, hardLocked: false, until: null };
}

// 记一次输错：原子自增 + 到阈值上锁。
// 🔴 冷却守卫必须在 SQL 的 WHERE 里：本仓没有事务，靠「先读一行再判断」在并发下会一起穿过，
//    十个请求能把 attempts 一次冲到硬锁阈值，把卡永久锁死（真主人也进不去）。
async function registerWrongCode(id) {
  const { rows } = await sql`
    UPDATE claim_codes
    SET attempts = COALESCE(attempts, 0) + 1,
        locked_until = CASE
          WHEN COALESCE(attempts, 0) + 1 >= ${HARD_LOCK_AFTER} THEN 'infinity'::timestamptz
          WHEN (COALESCE(attempts, 0) + 1) % ${SOFT_LOCK_AFTER} = 0
            THEN now() + (${SOFT_LOCK_MINUTES} || ' minutes')::interval
          ELSE locked_until END
    WHERE id = ${id}::uuid AND status = 'active'
      AND (locked_until IS NULL OR locked_until <= now())
    RETURNING attempts, locked_until
  `;
  const r = rows[0];
  if (!r) {
    // 零行 = 仍在冷却期（被守卫挡住）或卡已失效 —— 重读区分，否则冷却期会被误报成「码错、剩 0 次」
    const { rows: cur } = await sql`SELECT attempts, locked_until, status FROM claim_codes WHERE id = ${id}::uuid`;
    const c = cur[0];
    if (c && c.status === 'active') return { attempts: Number(c.attempts || 0), attemptsLeft: 0, ...lockState(c) };
    return { attempts: 0, attemptsLeft: 0, gone: true, ...lockState(null) };
  }
  const attempts = Number(r.attempts || 0);
  return {
    attempts,
    attemptsLeft: Math.max(0, SOFT_LOCK_AFTER - (attempts % SOFT_LOCK_AFTER || SOFT_LOCK_AFTER)),
    ...lockState(r),
  };
}

// 🔴 领取：单条 CTE，要么全成要么全不成。
// 依赖链 card → pet_claimed → (burn / 清关系)：宠物没真正过户成功，就绝不烧掉这张码，
// 也绝不留下「宠物已归主人、码还是 active」的半状态。
// 并发：card 上的 FOR UPDATE 是序列化点，第二个人被阻塞，赢家提交后 status 已非 active → 零行 → 409。
async function claimAtomic(codeId, userId) {
  const { rows } = await sql`
    WITH card AS (
      SELECT id, pet_id FROM claim_codes
       WHERE id = ${codeId}::uuid AND status = 'active'
       FOR UPDATE
    ), pet_claimed AS (
      UPDATE pets p
         SET owner_id = ${userId}::uuid,
             status = 'ready',
             ownership_version = COALESCE(p.ownership_version, 1) + 1,
             updated_at = now()
        FROM card c
       WHERE p.id = c.pet_id AND p.owner_id IS NULL AND p.status = ${PROVISIONED}
      RETURNING p.id AS pet_id
    ), burn AS (
      UPDATE claim_codes cc
         SET status = 'claimed', claimed_at = now(), claimed_by = ${userId}::uuid,
             attempts = 0, locked_until = NULL
        FROM pet_claimed pc, card c
       WHERE cc.id = c.id AND c.pet_id = pc.pet_id
      RETURNING cc.id
    ), drop_follows AS (
      -- 卡还在店里时被好奇的人关注/收藏过 → 领取即清空，
      -- 否则宠物卖出后这些陌生人会持续收到新主人家的公开动态。
      DELETE FROM pet_follows f USING pet_claimed pc WHERE f.pet_id = pc.pet_id RETURNING 1
    ), drop_collections AS (
      DELETE FROM card_collections cc2 USING pet_claimed pc WHERE cc2.pet_id = pc.pet_id RETURNING 1
    )
    SELECT (SELECT pet_id FROM pet_claimed) AS pet_id
  `;
  return (rows[0] && rows[0].pet_id) ? rows[0].pet_id : null;
}

// 校验并领取。返回分档结果，端点照着回。
// 🔒 「码不存在」与「码错误」返回同一个 code（wrong_code），不给攻击者预言机。
export async function redeemClaimCode(rawCode, userId) {
  if (!rawCode) return { ok: false, code: 'need_code' };
  if (!isWellFormedClaimCode(rawCode)) return { ok: false, code: 'malformed' }; // 格式错不烧次数
  const normalized = normalizeClaimCode(rawCode);

  const { rows } = await sql`
    SELECT c.*, p.owner_id AS pet_owner_id, p.status AS pet_status
    FROM claim_codes c LEFT JOIN pets p ON p.id = c.pet_id
    WHERE c.code_lookup = ${claimCodeLookup(normalized)} LIMIT 1
  `;
  const row = rows[0];
  // 查不到 → 与「码错了」同样的回应（不暴露这个码是否存在）
  if (!row) return { ok: false, code: 'wrong_code', attemptsLeft: null };
  // 🔴 2026-09-19 visitor-2：自己领过的码再输一次 → 告诉他「这只已经在你这儿了」，而不是「已经被领取了」。
  //   常见触发：第一次提交服务端其实成功了、手机端超时报错，主人再输一次；或几天后又从商家那条消息点进来。
  //   以前一律回 already_claimed，听起来像宝贝被别人领走了（alreadyMine 只在下面「并发输了」那一支才出现）。
  //   · 用 pet_owner_id（现在的主人）判断，不用 claimed_by：宠物后来交接给别人了，就不该再对原领取人回 ok。
  //   · code_lookup 是整码的 HMAC，能查到这一行码就是对的；再过一遍 code_hash 做纵深防御，但不计入尝试次数。
  //   · 只认 status='claimed'：作废 / 换过的旧码照旧回 already_claimed。
  if (row.status === 'claimed' && row.pet_owner_id && row.pet_owner_id === userId
      && (await verifyClaimCode(normalized, row.code_hash))) {
    return { ok: true, petId: row.pet_id, alreadyMine: true };
  }
  if (row.status !== 'active') return { ok: false, code: 'already_claimed' };
  if (row.pet_owner_id !== null || row.pet_status !== PROVISIONED) return { ok: false, code: 'already_claimed' };

  const lock = lockState(row);
  if (lock.hardLocked) return { ok: false, code: 'hard_locked' };
  if (lock.locked) return { ok: false, code: 'locked', lockedUntil: lock.until };

  if (!(await verifyClaimCode(normalized, row.code_hash))) {
    const s = await registerWrongCode(row.id);
    if (s.hardLocked) return { ok: false, code: 'hard_locked' };
    if (s.locked) return { ok: false, code: 'locked', lockedUntil: s.until };
    return { ok: false, code: 'wrong_code', attemptsLeft: s.attemptsLeft };
  }

  const petId = await claimAtomic(row.id, userId);
  if (!petId) {
    // 并发里输了，或状态在这一瞬变了 —— 重读给出确切答案
    const { rows: now } = await sql`
      SELECT c.status, p.owner_id FROM claim_codes c LEFT JOIN pets p ON p.id = c.pet_id WHERE c.id = ${row.id}::uuid
    `;
    if (now[0] && now[0].owner_id === userId) return { ok: true, petId: row.pet_id, alreadyMine: true };
    return { ok: false, code: 'already_claimed' };
  }
  return { ok: true, petId };
}

// ── 批次视图（内部对账用；绝不回认领人身份）────────────────────────────
export async function listClaimBatch(batch) {
  const { rows } = await sql`
    SELECT p.id AS pet_id, p.name, p.species, p.image_url, p.status, p.provision,
           c.status AS code_status, c.claimed_at, c.attempts, c.locked_until, c.created_at AS code_created_at
    FROM pets p
    LEFT JOIN LATERAL (
      SELECT * FROM claim_codes c2 WHERE c2.pet_id = p.id
      ORDER BY (c2.status = 'claimed') DESC, (c2.status = 'active') DESC, c2.created_at DESC
      LIMIT 1
    ) c ON true
    WHERE p.provision->>'batch' = ${batch}
    ORDER BY p.created_at ASC
  `;
  return rows;
}

export const LIMITS = { SOFT_LOCK_AFTER, SOFT_LOCK_MINUTES, HARD_LOCK_AFTER };
