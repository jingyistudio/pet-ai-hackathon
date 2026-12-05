// api/pet/reminders.js — 主人端「豆豆的提醒」（路由 /api/pet/reminders）。
//   引擎=lib/reminders（算年龄→到哪档→去重）；文案=lib/reminder-copy（豆包用宠物口吻讲，过内容安全）。
//
//   GET  { petId } → 结算(materialize) + 返回该宠物已生成的提醒列表（新→旧）+ 未读数。
//       结算＝把「已达到、还没生成过」的里程碑档，用宠物口吻生成一条、落库缓存（同一档只生成一次，
//             一只宠物一辈子也就跨几档，豆包调用量极小）。站内列表当天即可用，不依赖微信推送。
//   POST { petId, action:'read' } → 把该宠物的提醒全部标记已读。
//
//   🔒 红线：仅宠物主人可调(requireOwnPet)；文案只提醒不诊断、结尾引导咨询兽医（在 reminder-copy 的 prompt 里）。
//     lib/reminder-copy + lib/wx-subscribe 下发。本接口只管站内生成与展示，先让功能跑起来、可被真机看到。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { pendingReminders } from '../../lib/reminders.js';
import { reminderOpenerSafe } from '../../lib/reminder-copy.js';

const MAX_NEW_PER_CALL = 2;   // 单次请求最多结算生成 2 条新提醒（护栏：避免老宠首次打开一次生成一堆）
const LIST_LIMIT = 30;

// 懒建表（不动 init.js，同 assistant_usage 先例）。owner_id=uuid、pet_id=nanoid 文本；(pet_id,dedupe_key) 唯一去重。
let _tableReady = false;
async function ensureTable() {
  if (_tableReady) return;
  await sql`CREATE TABLE IF NOT EXISTS pet_reminders (
    id BIGSERIAL PRIMARY KEY,
    pet_id TEXT NOT NULL,
    owner_id UUID NOT NULL,
    dedupe_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    topics JSONB DEFAULT '[]'::jsonb,
    page TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    read_at TIMESTAMPTZ,
    pushed_at TIMESTAMPTZ,
    push_channel TEXT,
    UNIQUE (pet_id, dedupe_key)
  )`;
  // 防御：若早期版本已建过没有 topics 列的表，补上（幂等）。
  await sql`ALTER TABLE pet_reminders ADD COLUMN IF NOT EXISTS topics JSONB DEFAULT '[]'::jsonb`;
  await sql`CREATE INDEX IF NOT EXISTS pet_reminders_pet_idx ON pet_reminders (pet_id, created_at DESC)`;
  _tableReady = true;
}

async function requireOwnPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

// 结算：算出待推里程碑（排除库里已有的 dedupeKey）→ 生成口吻文案 → 落库。返回新生成条数。
async function materialize(pet, openid) {
  const today = new Date().toISOString().slice(0, 10);
  // 已生成过的去重键
  const { rows: existing } = await sql`SELECT dedupe_key FROM pet_reminders WHERE pet_id = ${pet.id}`;
  const sent = new Set(existing.map((r) => r.dedupe_key));
  // v1：只算成长（不传 weatherEvent）
  const pending = pendingReminders(pet, { today, sentKeys: sent });
  let made = 0;
  for (const r of pending) {
    if (made >= MAX_NEW_PER_CALL) break;
    const body = await reminderOpenerSafe(pet, r, { openid }); // 只存一句短招呼（分段引导式）
    const topics = JSON.stringify(Array.isArray(r.topics) ? r.topics : []);
    const page = `pkg-social/assistant/assistant?petId=${encodeURIComponent(pet.id)}&reminder=1`; // 点提醒→进对话页
    try {
      await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
        VALUES (${pet.id}, ${pet.ownerId}::uuid, ${r.dedupeKey}, ${r.type}, ${r.title}, ${body}, ${topics}::jsonb, ${page})
        ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
      made += 1;
    } catch (e) { /* 并发下唯一冲突忽略 */ }
  }
  return made;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    await ensureTable();
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      const petId = String((req.query && req.query.petId) || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const pet = await requireOwnPet(petId, auth.userId);
      // 结算（生成新到期的成长提醒；豆包不可用时用兜底文案，不阻塞）
      try { await materialize(pet, auth.openid); } catch (e) { console.warn('[reminders] materialize:', e && e.message); }
      const { rows } = await sql`
        SELECT id, dedupe_key, kind, title, body, topics, page, created_at, read_at
        FROM pet_reminders WHERE pet_id = ${petId}
        ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`;
      const items = rows.map((r) => ({
        id: String(r.id),
        dedupeKey: r.dedupe_key, // 前端据此知道是哪一档里程碑（如 growth:dog-6m），用来标记主页气泡「已知晓」
        kind: r.kind,
        title: r.title,
        body: r.body,
        // topics = 引导按钮 [{chip,q}]（JSONB 直接是数组；老行可能为 null）
        topics: Array.isArray(r.topics) ? r.topics : [],
        page: r.page,
        createdAt: r.created_at,
        read: !!r.read_at,
      }));
      const unread = items.filter((i) => !i.read).length;
      return json(res, 200, { ok: true, items, unread }, req);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const petId = String(body.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      await requireOwnPet(petId, auth.userId);
      if (body.action === 'read') {
        await sql`UPDATE pet_reminders SET read_at = now() WHERE pet_id = ${petId} AND read_at IS NULL`;
        return json(res, 200, { ok: true }, req);
      }
      return json(res, 400, { error: 'unknown action' }, req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
