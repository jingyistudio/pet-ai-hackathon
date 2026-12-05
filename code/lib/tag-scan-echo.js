// lib/tag-scan-echo.js — 有人扫了身份牌 → 问候页记一条 + 微信告诉主人（2026-10-13 · 排 bug 3-2 改由服务器发）
//
// 以前：路人手机上的小程序扫完牌，再自己上传一条 tag_scan 埋点（pages/claim/claim.js track），
//   api/events 收到这条才写问候、推微信——埋点攒队列、可能晚发 / 不发，时间是手机传的，后台也不核是不是真扫了。
// 现在：GET /api/tag 一判到「已绑定、扫的人不是主人」，就在这里记下、推送（时间取服务器当下）。
//   api/events 收到的 tag_scan 只留统计、不再推（两条路不会推两次；老版本 1.2.9 也调 GET /api/tag，线上直接受益）。
// 去重和以前一样：同一个人同一只一天只算一次（条目不点名，「今天 N 个人扫过」得先数清楚）；
//   微信按只限频（默认 30 分钟一条，TAG_SCAN_PUSH_WINDOW 秒可调）。全程 best-effort，绝不让扫牌页因此报错。
import { sql } from './db.js';
import { assertRateLimit } from './safety-rate-limit.js';
import { notify, cstDay, cstDayStartIso } from './social-notify.js';
import { pushTagScan, pushSighting } from './reminder-push.js';

const EVENT = 'tag_scan_server'; // 服务器自己记的那条（和手机上传的 tag_scan 分开，去重只看这条）

// sameScanWindowSec（2026-11-11 · 碰芯片落地页直接跳主页）：访客页拉公开资料（api/pet/public.js）核过牌以后也来记一次——
//   新路线（落地页 → 访客页）不再经过 GET /api/tag，只有这一处能记；
//   老路线（领取页 GET /api/tag → 访客页）两处都会到，第二处带着这个窗口：同一个人同一只、这么多秒内已经记过 → 当成同一次扫牌，
//   连事件都不多写一条（漏斗按条数数 scans，不然老路线会翻倍）。不带这个参数（GET /api/tag）行为和以前一字不差。
export async function noteServerTagScan({ petId, viewerId, tagId, req, sameScanWindowSec = 0 }) {
  if (!petId || !viewerId) return { noted: false, reason: 'anon' };
  try {
    const { rows: pets } = await sql`SELECT owner_id FROM pets WHERE id = ${petId} LIMIT 1`;
    const ownerId = pets[0] && pets[0].owner_id;
    if (!ownerId || String(ownerId) === String(viewerId)) return { noted: false, reason: 'owner' };
    const win = Math.floor(Number(sameScanWindowSec) || 0);
    if (win > 0) {
      const since = new Date(Date.now() - win * 1000).toISOString();
      const { rows: recent } = await sql`
        SELECT 1 FROM events
        WHERE event_name = ${EVENT} AND pet_id = ${petId} AND user_id = ${viewerId}::uuid AND created_at >= ${since}::timestamptz
        LIMIT 1`;
      if (recent.length) return { noted: false, reason: 'same_scan' };
    }
    const start = cstDayStartIso(cstDay());
    const { rows: seen } = await sql`
      SELECT 1 FROM events
      WHERE event_name = ${EVENT} AND pet_id = ${petId} AND user_id = ${viewerId}::uuid AND created_at >= ${start}::timestamptz
      LIMIT 1`;
    await sql`INSERT INTO events (event_name, pet_id, user_id, source, payload)
              VALUES (${EVENT}, ${petId}, ${viewerId}::uuid, 'pet_tag', ${JSON.stringify({ tagId: String(tagId || '').slice(0, 64) })}::jsonb)`;
    if (seen.length) return { noted: false, reason: 'same_person_today' };
    const notifyId = await notify({ targetOwnerId: ownerId, targetPetId: petId, type: 'tag_scan', actorUserId: viewerId });
    if (!notifyId) return { noted: false, reason: 'notify_skipped' };
    const pushed = await maybePushTagScanWeChat(ownerId, petId, req);
    return { noted: true, pushed };
  } catch (e) {
    console.warn('[tag-scan] 记扫牌 / 推送没成：', e && e.message);
    return { noted: false, reason: 'error' };
  }
}

// 「有人告诉你在哪里看到了 TA」→ 给主人推一条微信（2026-10-19）。同一只 10 分钟内只推一条（多人同时发 → 问候页里都看得到）。
//   没票 / 没配模板 / 主人没绑 openid → 只有站内。
export async function maybePushSightingWeChat(ownerId, petId, place, req) {
  try {
    await assertRateLimit({ scope: 'sighting_push', subject: petId, limit: 1, windowSeconds: 600 });
  } catch (e) { return false; }
  const { rows } = await sql`
    SELECT p.name AS name, ui.provider_uid AS openid
    FROM pets p
    LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
    WHERE p.id = ${petId} LIMIT 1`;
  const row = rows[0] || {};
  if (!row.openid) return false;
  await pushSighting(row.openid, { name: row.name, id: petId }, place, new Date(), req);
  return true;
}

// 「有人扫了身份牌」→ 给主人推一条微信（① · 2026-10-01 起；10-13 从 api/events 挪来）。
//   限频按只：同一只在窗口内只推一条（多人同时扫 → 主人收一条推送、问候页里看得到全部）。
//   没票 / 没配模板 / 主人没绑 openid → 只有站内、不推。
export async function maybePushTagScanWeChat(ownerId, petId, req) {
  try {
    await assertRateLimit({
      scope: 'tag_scan_push', subject: petId, limit: 1,
      windowSeconds: Math.max(60, Number(process.env.TAG_SCAN_PUSH_WINDOW) || 1800),
    });
  } catch (e) {
    return false; // 429＝窗口内已推过；其它异常也直接跳过推送（宁可这次不推，也不乱推）
  }
  const { rows } = await sql`
    SELECT p.name AS name, ui.provider_uid AS openid
    FROM pets p
    LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
    WHERE p.id = ${petId} LIMIT 1`;
  const row = rows[0] || {};
  if (!row.openid) return false;
  await pushTagScan(row.openid, { name: row.name, id: petId }, new Date(), req);
  return true;
}
