// Pet voice is intentionally separate from private logs. Only profile fields and
// owner-confirmed memory cards can enter a first-person conversation.
import { sql } from './db.js';

export const VOICE_CONSENT_VERSION = '2026-07-15-v1';
const STYLES = new Set(['gentle', 'playful', 'calm', 'proud', 'shy']);
const SCOPES = new Set(['owner_only', 'boarding', 'transferable']);
const TRANSFER_SCOPES = new Set(['never', 'selected_transfer']);

const str = (value, limit) => String(value == null ? '' : value).trim().slice(0, limit);
const date = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null;
function list(value, limit, itemLimit) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value
    .map((item) => str(item, itemLimit))
    .filter((item) => item && !seen.has(item) && seen.add(item))
    .slice(0, limit);
}

export function voiceFeature(auth) {
  const enabled = String(process.env.PET_VOICE_ENABLED || '').toLowerCase() === 'true';
  if (!enabled) return { available: false, reason: 'not_open' };
  const allow = new Set(String(process.env.PET_VOICE_ALLOWLIST || '').split(',').map((v) => v.trim()).filter(Boolean));
  if (!allow.size || (!allow.has(String(auth?.userId || '')) && !allow.has(String(auth?.openid || '')))) {
    return { available: false, reason: 'not_invited' };
  }
  return { available: true, reason: null };
}

export function cleanVoiceProfile(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const adultConfirmed = raw.adultConfirmed === true;
  const aiEnabled = raw.aiEnabled === true && adultConfirmed;
  return {
    selfReference: str(raw.selfReference || '我', 12) || '我',
    ownerReference: str(raw.ownerReference, 24),
    speakingStyle: STYLES.has(raw.speakingStyle) ? raw.speakingStyle : 'gentle',
    likes: str(raw.likes, 160),
    fears: str(raw.fears, 160),
    comfort: str(raw.comfort, 160),
    phrases: list(raw.phrases, 3, 36),
    boundaries: list(raw.boundaries, 8, 36),
    adultConfirmed,
    aiEnabled,
  };
}

export function rowToVoiceProfile(row) {
  if (!row) {
    return {
      selfReference: '我', ownerReference: '', speakingStyle: 'gentle', likes: '', fears: '', comfort: '',
      phrases: [], boundaries: [], aiEnabled: false, adultConfirmed: false, consentVersion: '', consentedAt: null, revision: 0,
    };
  }
  return {
    selfReference: row.self_reference || '我', ownerReference: row.owner_reference || '', speakingStyle: row.speaking_style || 'gentle',
    likes: row.likes || '', fears: row.fears || '', comfort: row.comfort || '',
    phrases: Array.isArray(row.phrases) ? row.phrases : [], boundaries: Array.isArray(row.boundaries) ? row.boundaries : [],
    aiEnabled: row.ai_enabled === true, adultConfirmed: row.adult_confirmed === true,
    consentVersion: row.consent_version || '', consentedAt: row.consented_at || null, revision: Number(row.revision || 0),
  };
}

export async function getVoiceProfile(petId, ownerId) {
  const { rows } = await sql`SELECT * FROM pet_voice_profiles WHERE pet_id = ${petId} AND owner_id = ${ownerId}::uuid LIMIT 1`;
  return rowToVoiceProfile(rows[0]);
}

export async function saveVoiceProfile(petId, ownerId, input) {
  const p = cleanVoiceProfile(input);
  const consentVersion = p.aiEnabled ? VOICE_CONSENT_VERSION : '';
  const { rows } = await sql`
    INSERT INTO pet_voice_profiles
      (pet_id, owner_id, revision, self_reference, owner_reference, speaking_style, likes, fears, comfort, phrases, boundaries, ai_enabled, adult_confirmed, consent_version, consented_at)
    VALUES
      (${petId}, ${ownerId}::uuid, 1, ${p.selfReference}, ${p.ownerReference}, ${p.speakingStyle}, ${p.likes}, ${p.fears}, ${p.comfort}, ${JSON.stringify(p.phrases)}::jsonb, ${JSON.stringify(p.boundaries)}::jsonb, ${p.aiEnabled}, ${p.adultConfirmed}, ${consentVersion}, CASE WHEN ${p.aiEnabled} THEN now() ELSE NULL END)
    ON CONFLICT (pet_id) DO UPDATE SET
      owner_id = EXCLUDED.owner_id,
      revision = pet_voice_profiles.revision + 1,
      self_reference = EXCLUDED.self_reference,
      owner_reference = EXCLUDED.owner_reference,
      speaking_style = EXCLUDED.speaking_style,
      likes = EXCLUDED.likes,
      fears = EXCLUDED.fears,
      comfort = EXCLUDED.comfort,
      phrases = EXCLUDED.phrases,
      boundaries = EXCLUDED.boundaries,
      ai_enabled = EXCLUDED.ai_enabled,
      adult_confirmed = EXCLUDED.adult_confirmed,
      consent_version = EXCLUDED.consent_version,
      consented_at = CASE WHEN EXCLUDED.ai_enabled THEN now() ELSE NULL END,
      updated_at = now()
    WHERE pet_voice_profiles.owner_id = ${ownerId}::uuid
    RETURNING *
  `;
  if (!rows.length) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return rowToVoiceProfile(rows[0]);
}

export function rowToMemory(row) {
  return {
    id: row.id,
    text: row.text || '',
    occurredOn: row.occurred_on ? String(row.occurred_on).slice(0, 10) : '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    aiScope: row.ai_scope || 'owner_only',
    transferScope: row.transfer_scope || 'never',
    source: row.source || 'owner',
    revision: Number(row.revision || 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function cleanMemory(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const text = str(raw.text, 360);
  if (!text) { const e = new Error('请先写下一件 TA 记得的事'); e.status = 400; throw e; }
  const aiScope = SCOPES.has(raw.aiScope) ? raw.aiScope : 'owner_only';
  return {
    text,
    occurredOn: date(raw.occurredOn),
    tags: list(raw.tags, 4, 16),
    aiScope,
    transferScope: aiScope === 'transferable' && TRANSFER_SCOPES.has(raw.transferScope) ? raw.transferScope : 'never',
  };
}

// 默认【只返回 source='owner'】——主人明确写下的记忆卡。
//   这是刻意的默认值：宠物第一人称对话/转移导出/记忆卡页三个老调用点都只能拿主人亲自写的事实，
//   加了 'chat'（聊天里自动提炼）之后它们的行为必须一个字都不变，所以要读自动记忆得【显式】传 sources。
export async function listMemories(petId, ownerId, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const sources = (Array.isArray(o.sources) && o.sources.length ? o.sources : ['owner'])
    .filter((v) => v === 'owner' || v === 'chat');
  const limit = Math.min(80, Math.max(1, parseInt(o.limit, 10) || 80));
  const { rows } = await sql`
    SELECT * FROM pet_memories
    WHERE pet_id = ${petId} AND created_by_owner_id = ${ownerId}::uuid AND deleted_at IS NULL
      AND COALESCE(source, 'owner') = ANY(${sources}::text[])
    ORDER BY occurred_on DESC NULLS LAST, created_at DESC
    LIMIT ${limit}
  `;
  return rows.map(rowToMemory);
}

// 聊天里 TA 自己记住的事（source='chat'）。文本已在调用方过完内容安全，这里只负责落库。
//   不走 cleanMemory 的「必填校验」路径：那条是给主人手填的表单用的，自动提炼为空时应当静默跳过而不是报错。
export async function createChatMemory(petId, ownerId, text) {
  const t = str(text, 120);
  if (!t) return null;
  const { rows } = await sql`
    INSERT INTO pet_memories (pet_id, created_by_owner_id, text, tags, ai_scope, transfer_scope, source)
    VALUES (${petId}, ${ownerId}::uuid, ${t}, '[]'::jsonb, 'owner_only', 'never', 'chat')
    RETURNING *
  `;
  return rowToMemory(rows[0]);
}

export async function createMemory(petId, ownerId, input) {
  const m = cleanMemory(input);
  const { rows } = await sql`
    INSERT INTO pet_memories (pet_id, created_by_owner_id, text, occurred_on, tags, ai_scope, transfer_scope)
    VALUES (${petId}, ${ownerId}::uuid, ${m.text}, ${m.occurredOn}::date, ${JSON.stringify(m.tags)}::jsonb, ${m.aiScope}, ${m.transferScope})
    RETURNING *
  `;
  return rowToMemory(rows[0]);
}

// 把已有的自动记忆改写成更详细的版本（「我肠胃弱」→「我肠胃弱，吃鸡肉会拉肚子」）。
//   🔒 WHERE 里钉死 source='chat'：主人在记忆卡里【亲手写下】的那些字，AI 一个都不许改——
export async function updateChatMemory(petId, ownerId, id, text) {
  const t = str(text, 120);
  if (!t) return null;
  const { rows } = await sql`
    UPDATE pet_memories SET text = ${t}, updated_at = now(), revision = revision + 1
    WHERE id = ${id}::uuid AND pet_id = ${petId} AND created_by_owner_id = ${ownerId}::uuid
      AND source = 'chat' AND deleted_at IS NULL
    RETURNING *
  `;
  return rows.length ? rowToMemory(rows[0]) : null;
}

export async function deleteMemory(petId, ownerId, id) {
  const { rows } = await sql`
    UPDATE pet_memories SET deleted_at = now(), updated_at = now(), revision = revision + 1
    WHERE id = ${id}::uuid AND pet_id = ${petId} AND created_by_owner_id = ${ownerId}::uuid AND deleted_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

export async function consumeVoiceUsage(petId, limit) {
  const { rows } = await sql`
    INSERT INTO pet_voice_usage (pet_id, day, count) VALUES (${petId}, CURRENT_DATE, 1)
    ON CONFLICT (pet_id, day) DO UPDATE SET count = pet_voice_usage.count + 1
    WHERE pet_voice_usage.count < ${limit}
    RETURNING count
  `;
  return rows.length > 0;
}

export async function refundVoiceUsage(petId) {
  try { await sql`UPDATE pet_voice_usage SET count = GREATEST(count - 1, 0) WHERE pet_id = ${petId} AND day = CURRENT_DATE`; } catch (e) {}
}

export function buildVoiceFacts(pet, profile, memories) {
  const facts = [];
  const add = (id, label, value) => { if (value) facts.push({ id, label, value: String(value) }); };
  add('identity:name', '名字', pet.name || 'TA');
  add('identity:persona', '性格', [pet.personaType, pet.personaName, pet.personaTagline].filter(Boolean).join('；'));
  add('voice:self', '自称', profile.selfReference);
  add('voice:owner', '对主人的称呼', profile.ownerReference);
  add('voice:style', '说话风格', profile.speakingStyle);
  add('voice:likes', '喜欢', profile.likes);
  add('voice:fears', '害怕', profile.fears);
  add('voice:comfort', '安抚方式', profile.comfort);
  add('voice:phrases', '常用小词', (profile.phrases || []).join('、'));
  add('voice:boundaries', '不提及的话题', (profile.boundaries || []).join('、'));
  for (const memory of memories || []) {
    if (memory.aiScope === 'owner_only' || memory.aiScope === 'transferable') add(`memory:${memory.id}`, '记忆', memory.text);
  }
  return facts;
}
