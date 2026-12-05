//
// 流程：路人扫了身份牌 → 宠物页点「在地图上选位置」→ 自己在微信地图上选一个点（wx.chooseLocation）→ 确认发送 →
//   这里记下来 → 只告诉这只宠物的主人：问候页一条 + 订阅了再推一条微信。
//
//   · 路人不点就不取位置；只取这一次（前端 chooseLocation 是路人自己在地图上选，不是后台定位）；
//   · 不显示路人是谁：问候页那条不点名（actor 不写），主人看的列表里也没有任何发送人信息；
//     reporter_id 只用来限频（防一个人刷屏），绝不出接口；
//   · 位置只给主人一个人看：不进公开主页、不进动态、不给家人以外的任何人（这一版只给主人）；
//     没同意过当前这一版 → 428 consent_required，前端弹同意半屏；同意记录在 user_consents（kind=sighting_location）。DATA_RESIDENCY=cn 时不用（存在境内）。
//   · 只有拿着牌扫进来的人能发：要带牌号（tag）或 NFC 凭据，后端核对「这块牌绑的就是这一只」——
//     否则任何人知道 petId 就能给别人家的主人狂发假位置。
import { sql } from './db.js';
import { assertRateLimit } from './safety-rate-limit.js';
import { notify } from './social-notify.js';
import { resolveTag } from './pet-tag.js';
import { getPetById, getNfcToken } from './pets.js';
import { KIND_SIGHTING, SIGHTING_RETAIN_DAYS, hasConsentFor, consentRequiredErrorFor } from './consent.js';

export const RETAIN_DAYS = SIGHTING_RETAIN_DAYS;
export const LIST_LIMIT = 10;    // 主人看「最近几条」

let ready = false;
export async function ensureSightingSchema() {
  if (ready) return;
  await sql.query(`
    CREATE TABLE IF NOT EXISTS pet_sightings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL,
      owner_id UUID NOT NULL,
      reporter_id UUID,
      latitude DOUBLE PRECISION NOT NULL,
      longitude DOUBLE PRECISION NOT NULL,
      place_name TEXT,
      place_address TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await sql.query('CREATE INDEX IF NOT EXISTS idx_pet_sightings_pet ON pet_sightings(pet_id, created_at DESC)');
  await sql.query('CREATE INDEX IF NOT EXISTS idx_pet_sightings_created ON pet_sightings(created_at)');
  ready = true;
}

function sightingError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  throw e;
}
// 地图选点给的地点名 / 地址：去控制字符、压空白、截长度（这两段来自微信地图，不是路人随手打的字）
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : NaN; }

// 手里真拿着牌：牌号（pet_tags，已绑这一只）或 NFC 凭据（nfc_tokens，指向这一只）。核不过一律当没拿牌。
async function holdsTagFor(petId, { tagId, nfcToken }) {
  try {
    if (tagId) {
      const t = await resolveTag(String(tagId).trim(), null);
      if (t && t.state === 'bound' && t.petId && String(t.petId) === String(petId)) return true;
    }
    if (nfcToken) {
      const tok = await getNfcToken(String(nfcToken).trim());
      if (tok && String(tok.pet_id) === String(petId)) return true;
    }
  } catch (e) { /* 查不到＝没拿牌 */ }
  return false;
}

function rowOut(r) {
  return {
    id: r.id,
    latitude: Number(r.latitude), longitude: Number(r.longitude),
    name: r.place_name || '', address: r.place_address || '',
    at: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
  };
}

// 路人发一条。返回 { ok, id, ownerId, petName }（给调用方推微信用）；不合规就抛带 status 的错（文案给路人看，写人话）。
export async function createSighting({ petId, reporterId, tagId, nfcToken, latitude, longitude, name, address }) {
  await ensureSightingSchema();
  const pid = String(petId || '').trim();
  if (!pid) sightingError('少了是哪一只');
  const lat = num(latitude); const lng = num(longitude);
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) || (lat === 0 && lng === 0)) sightingError('这个位置好像不太对，再选一次试试');
  const pet = await getPetById(pid);
  if (!pet || !pet.ownerId) sightingError('没找到这只宠物', 404);
  const { rows: st } = await sql`SELECT status FROM pets WHERE id = ${pid} LIMIT 1`;
  if (st[0] && st[0].status === 'provisioned') sightingError('没找到这只宠物', 404); // 商家预置、还没领走的：对外当不存在
  if (reporterId && String(reporterId) === String(pet.ownerId)) sightingError('这是你自己的宠物，不用告诉自己啦', 409);
  if (!(await holdsTagFor(pid, { tagId, nfcToken }))) sightingError('扫了 TA 身上的牌才能告诉主人', 403);
  // 单独同意（位置存在境外）：放在限频前面，没同意的那一下不占发送次数
  if (process.env.DATA_RESIDENCY !== 'cn' && !(await hasConsentFor(KIND_SIGHTING, reporterId))) throw consentRequiredErrorFor(KIND_SIGHTING);
  // 限频：同一个人对同一只一小时最多 3 条；同一只一小时最多 20 条（防有人刷屏吓主人）
  await assertRateLimit({ scope: 'pet_sighting_person', subject: `${reporterId || 'anon'}|${pid}`, limit: 3, windowSeconds: 3600 });
  await assertRateLimit({ scope: 'pet_sighting_pet', subject: pid, limit: 20, windowSeconds: 3600 });
  const n = cleanText(name, 60);
  const a = cleanText(address, 120);
  const { rows } = await sql`
    INSERT INTO pet_sightings (pet_id, owner_id, reporter_id, latitude, longitude, place_name, place_address)
    VALUES (${pid}, ${pet.ownerId}::uuid, ${reporterId || null}::uuid, ${lat}, ${lng}, ${n || null}, ${a || null})
    RETURNING id
  `;
  const id = rows[0] && rows[0].id;
  // 问候页一条：不点名（actor 不写），一条位置一条问候（dedupe 用这条的 id，不按天合并——每个位置都要看得到）
  try {
    await notify({ targetOwnerId: pet.ownerId, targetPetId: pid, type: 'sighting', subjectId: String(id), dedupeKey: `sighting|${id}` });
  } catch (e) { console.warn('[sighting] 问候页没写上：', e && e.message); }
  return { ok: true, id, ownerId: String(pet.ownerId), petName: pet.name || '', placeName: n || a };
}

// 主人看最近几条（只主人；家人这一版不给）。
export async function listSightingsForOwner(petId, userId, { limit = LIST_LIMIT } = {}) {
  await ensureSightingSchema();
  const pet = await getPetById(String(petId || '').trim());
  if (!pet || String(pet.ownerId) !== String(userId)) sightingError('没找到这只宠物', 404);
  const lim = Math.min(Math.max(Number(limit) || LIST_LIMIT, 1), 50);
  const { rows } = await sql`
    SELECT id, latitude, longitude, place_name, place_address, created_at FROM pet_sightings
    WHERE pet_id = ${pet.id} AND owner_id = ${userId}::uuid
      AND created_at > now() - (${RETAIN_DAYS}::int * INTERVAL '1 day')
    ORDER BY created_at DESC LIMIT ${lim}
  `;
  return rows.map(rowOut);
}

// 问候页用：按 id 批量取（只取收件人自己的；过期删掉的自然取不到）。
export async function sightingsByIds(ids, ownerId) {
  const list = (Array.isArray(ids) ? ids : []).filter((x) => /^[0-9a-f-]{36}$/i.test(String(x)));
  if (!list.length || !ownerId) return {};
  await ensureSightingSchema();
  const { rows } = await sql`
    SELECT id, latitude, longitude, place_name, place_address, created_at FROM pet_sightings
    WHERE id = ANY(${list}::uuid[]) AND owner_id = ${ownerId}::uuid
  `;
  const out = {};
  for (const r of rows) out[String(r.id)] = rowOut(r);
  return out;
}

// 定时任务：到期删（连发送人 id 一起删掉）。返回删了几条。
export async function purgeOldSightings({ days = RETAIN_DAYS } = {}) {
  await ensureSightingSchema();
  const d = Math.max(1, Math.floor(Number(days) || RETAIN_DAYS));
  const { rows } = await sql`
    DELETE FROM pet_sightings WHERE created_at <= now() - (${d}::int * INTERVAL '1 day') RETURNING id
  `;
  return rows.length;
}
