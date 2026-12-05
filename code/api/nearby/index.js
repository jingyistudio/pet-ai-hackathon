// api/nearby/index.js — 阶段3「地图·附近」：附近的宠物 + 位置/开关设置（动作按 ?action= 分流，单文件）。
//   GET  /api/nearby[?geohash=xxxx]            → 附近的公开宠物(按粗略距离排序)。缺 geohash 用库里存的粗略位置。
//   POST /api/nearby?action=location {geohash,label} → 保存本人【粗略位置】(geohash 前缀)并开启附近。
//   GET  /api/nearby?action=settings           → { enabled, hasLocation, label, updatedAt }
//   POST /api/nearby?action=settings {enabled} → 开/关附近；关=不参与匹配并清空位置(隐私红线②可关)。
// 🔒 红线：① 只收/存/回 geohash 粗网格与「粗距离」，绝不落/回精确经纬度；② 可关；③ 只回公开字段(AI形象/名字/人格/小传)，
//    不回联系方式/精确位置；④ 只有本人开启且有粗略位置才会出现在别人「附近」里。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { decodeGeohash, geohashNeighbors, haversineKm, normalizeGeohash } from '../../lib/geohash.js';
import { socialSlimOn } from '../../lib/social.js';

const MAX_RESULTS = 60;

// 粗距离(km) → 展示文案。输入来自 geohash 网格中心(粗值)，故只给分档/取整到 5km，不暗示精确点。
function distanceLabel(km) {
  if (!Number.isFinite(km)) return '附近';
  if (km <= 5) return '就在附近';
  const rounded = Math.max(5, Math.round(km / 5) * 5);
  return (km <= 12 ? '附近 · 约 ' : '同城 · 约 ') + rounded + 'km';
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const action = (req.query?.action || '').toString();

  try {
    await ensureReady();
    const auth = await requireAuth(req);

    //   界面入口都藏了，但老版本小程序照样能调这里。功能决定不做了，就不再收位置、不再用位置：
    //   · 列表一律空、带 closed:true，不报错（老版本不崩）；needLocation:false（别再引着人去授权定位）
    //   · 存位置一律不收、不落库
    //   · 设置：读回「已关闭」；本人点「关闭」照做（顺手清掉他自己存的位置——这是他自己要的）；点「开启」不收
    if (socialSlimOn()) return closedNearby(req, res, action, auth.userId);

    // ── 设置：读/写「附近」开关 ───────────────────────────────────────────────
    if (action === 'settings') {
      if (req.method === 'GET') return getSettings(res, req, auth.userId);
      if (req.method === 'POST') return setSettings(res, req, auth.userId);
      return json(res, 405, { error: 'Method not allowed' }, req);
    }

    // ── 保存本人粗略位置 ─────────────────────────────────────────────────────
    if (action === 'location') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
      return saveLocation(res, req, auth.userId);
    }

    // ── 默认：附近的宠物列表 ─────────────────────────────────────────────────
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
    return listNearby(res, req, auth.userId);
  } catch (e) {
    return error(res, e);
  }
}

async function closedNearby(req, res, action, userId) {
  if (action === 'settings') {
    if (req.method === 'GET') {
      const { rows } = await sql`SELECT location_geohash FROM users WHERE id = ${userId}::uuid LIMIT 1`;
      return json(res, 200, { enabled: false, hasLocation: !!(rows[0] && rows[0].location_geohash), label: '', updatedAt: null, closed: true }, req);
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      const wantOn = body?.enabled !== false && body?.enabled !== 'false' && body?.enabled !== 0;
      if (!wantOn) {
        await sql`
          UPDATE users
          SET nearby_enabled = false, location_geohash = NULL, location_label = NULL, location_updated_at = NULL
          WHERE id = ${userId}::uuid
        `;
      }
      return json(res, 200, { ok: true, enabled: false, closed: true }, req);
    }
    return json(res, 405, { error: 'Method not allowed' }, req);
  }
  if (action === 'location') return json(res, 200, { ok: false, closed: true }, req); // 不收、不落库
  return json(res, 200, { items: [], posts: [], needLocation: false, closed: true }, req);
}

async function getSettings(res, req, userId) {
  const { rows } = await sql`
    SELECT nearby_enabled, location_geohash, location_label, location_updated_at
    FROM users WHERE id = ${userId}::uuid LIMIT 1
  `;
  const u = rows[0] || {};
  return json(res, 200, {
    enabled: u.nearby_enabled !== false, // 默认视为开(列默认 true)；仅显式关过才是 false
    hasLocation: !!u.location_geohash,
    label: u.location_label || '',
    updatedAt: u.location_updated_at || null,
  }, req);
}

async function setSettings(res, req, userId) {
  const body = await readJson(req);
  const enabled = body?.enabled !== false && body?.enabled !== 'false' && body?.enabled !== 0;
  if (enabled) {
    await sql`UPDATE users SET nearby_enabled = true WHERE id = ${userId}::uuid`;
  } else {
    // 关掉 = 不参与匹配 + 停止存位置：清空 geohash/label(隐私红线②：关了就别继续存位置)
    await sql`
      UPDATE users
      SET nearby_enabled = false, location_geohash = NULL, location_label = NULL, location_updated_at = NULL
      WHERE id = ${userId}::uuid
    `;
  }
  return json(res, 200, { ok: true, enabled }, req);
}

async function saveLocation(res, req, userId) {
  const body = await readJson(req);
  // 只接受 geohash(客户端已粗化)；即便传来更长也会被 normalize 截断到 5 位，绝不落精确点。
  const gh = normalizeGeohash(body?.geohash);
  if (!gh) return json(res, 400, { error: '位置无效' }, req);
  const label = (body?.label || '').toString().slice(0, 40) || null;
  // 主动上报位置 = 开启附近(opt-in)
  await sql`
    UPDATE users
    SET location_geohash = ${gh}, location_label = ${label}, location_updated_at = now(), nearby_enabled = true
    WHERE id = ${userId}::uuid
  `;
  return json(res, 200, { ok: true, geohash: gh, label }, req);
}

async function listNearby(res, req, userId) {
  // 优先用请求带的粗略位置(页面刚定位到的最新值)；没有则用库里存的。
  let gh = normalizeGeohash((req.query?.geohash || '').toString());
  let selfEnabled = true;
  if (!gh) {
    const { rows } = await sql`
      SELECT location_geohash, nearby_enabled FROM users WHERE id = ${userId}::uuid LIMIT 1
    `;
    gh = rows[0]?.location_geohash || '';
    selfEnabled = rows[0]?.nearby_enabled !== false;
  }
  if (!gh) {
    // 还没有粗略位置 → 让前端提示授权/手选城市
    return json(res, 200, { items: [], posts: [], needLocation: true }, req);
  }

  const center = decodeGeohash(gh);
  const cells = geohashNeighbors(gh); // 自身 + 8 相邻网格

  // 附近的公开宠物：主人已开启附近、有粗略位置且落在相邻网格内、排除自己的宠物、只取就绪且有形象的。
  const { rows } = await sql`
    SELECT p.id, p.name, p.persona_type, p.persona_name, p.persona_emoji, p.image_url, p.bio,
           u.location_geohash, u.location_label,
           (SELECT count(*)::int FROM pet_follows ff WHERE ff.pet_id = p.id) AS followers,
           (SELECT count(*)::int FROM card_collections cc WHERE cc.pet_id = p.id) AS collected
    FROM pets p
    JOIN users u ON u.id = p.owner_id
    WHERE u.nearby_enabled IS NOT FALSE
      AND u.location_geohash = ANY(${cells})
      AND p.owner_id <> ${userId}::uuid
      AND p.status = 'ready'
      AND p.image_url IS NOT NULL
      AND p.hidden_at IS NULL -- 管理员藏起来的不出现在附近（2026-09-14 · api/admin/pet-hide.js）
    ORDER BY p.updated_at DESC
    LIMIT ${MAX_RESULTS}
  `;

  const items = await Promise.all(rows.map(async (r) => {
    const petCenter = decodeGeohash(r.location_geohash);
    const km = petCenter && center ? haversineKm(center.lat, center.lng, petCenter.lat, petCenter.lng) : Infinity;
    // §3 UGC fail-closed：公开面——形象未过内容安全则回退默认头像。
    const approved = await isPublicImageApproved(r.id, r.image_url);
    // persona 只用「四字母 · 人格名」，不带 persona_emoji —— 全 App 去 emoji（UI_ICON_PLAYBOOK 2026-07-01 加强版）。
      const persona = [r.persona_type, r.persona_name].filter(Boolean).join(' · ');
    return {
      petId: r.id,
      name: r.name || '这位朋友',
      persona: persona || '公开名片',
      bio: r.bio || '',
      image: approved ? (resolveStoredMediaUrl(r.image_url) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
      distanceLabel: distanceLabel(km),        // 只回粗距离文案，不回精确点/经纬度
      cityLabel: r.location_label || '',       // 主人手选的城市文案(可空)
      followers: r.followers || 0,
      collected: r.collected || 0,
      _km: Number.isFinite(km) ? km : 9999,    // 仅用于本次排序，下方剔除后不返回
    };
  }));

  items.sort((a, b) => a._km - b._km);
  items.forEach((it) => { delete it._km; });

  // posts：与执行端 A 的公开动态打通。A 的 pet_posts / api/posts 就绪后在此按 geohash 合并附近公开帖；
  //   现阶段先只返回附近宠物名片，posts 保持空数组(前端已按空处理)。
  return json(res, 200, { items, posts: [], needLocation: false, selfEnabled }, req);
}
