// api/logs.js — 宠物日记/成长记录（日记一期 · 🔒 默认私域：仅宠物主人可读写）。
//   POST  body { petId, date(YYYY-MM-DD), type, text, photos[](http url), source } → 建一条 → { ok, log }
//   PATCH body { id, petId, date, type, text, photos[], source } → 编辑/补充自己的日记 → { ok, log }
//   GET   ?petId=&page=（0 基，每页 20，倒序）→ { logs:[...], page, hasMore }
//         公开过的日记多带 publishedPostStatus（那条公开动态现在的真实状态：public/reviewing/private/removed/rejected/downgrade，2026-09-19）
//         private=主人自己在广场设为私密；downgrade=广场没开时系统压的（名片上访客照样看得到，界面别标「仅自己」）
//   DELETE ?id= → 删一条日记；若它公开过，先撤回公开（删公开桶里的照片副本 + 帖子标作者删除），再删日记本身
//   去数值化红线：只存记录本身，不存任何分数/连续天数/亲密度。
//   📷 照片=私域：库里只存 COS key（非公网直链），展示前换成临时签名 URL（前端经 media/upload 拿 key/签名 URL，不传 base64）。
import { sql } from '../lib/db.js';
import { ensureReady } from '../lib/init.js';
import { requireAuth } from '../lib/auth.js';
import { getPetById } from '../lib/pets.js';
import { corsPreflight, json, error, readJson } from '../lib/http.js';
import storage from '../lib/storage/provider.js';
import { privateMediaUrl } from '../lib/private-media.js';
import { ownerPostStatuses, retractLogPublication } from '../lib/social.js';

const PAGE_SIZE = 20;
const TYPES = new Set(['behavior', 'feeding', 'health', 'mood', 'play', 'other']);

function rowToLog(r) {
  const d = r.log_date;
  return {
    id: r.id,
    petId: r.pet_id,
    date: d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10),
    type: r.type,
    text: r.text || '',
    photos: Array.isArray(r.photos) ? r.photos : [],
    source: r.source || 'manual',
    // §6.3 回链：这条私密日记若已「公开到广场」，带上对应公开动态 id（时光轴据此显「已公开」徽章、不重复展示）。
    publishedPostId: r.published_post_id || null,
    createdAt: r.created_at,
  };
}

// 私域校验：宠物必须存在且属于当前用户，否则 403（别人看不到/写不了你的日记）。
async function requireOwnPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

// 私照存 COS key（非公网直链）。入库前 url→key 归一；展示前 key→临时签名 URL。
function toKey(s) {
  if (typeof s !== 'string' || !s) return '';
  let v = s;
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      // 自家私图【代理展示地址】/api/media/upload?p=<COS key> —— 真 key 埋在 p= 查询串里,
      //   pathname 会丢掉它。先抠回来,否则前端若发的是展示地址,合法私照会被下面的前缀校验静默剔除→丢图。
      const p = u.searchParams.get('p');
      if (p) return decodeURIComponent(p).replace(/^\/+/, '');
      v = u.pathname; // 普通公网直链 → 取路径当 key
    } catch (e) { return ''; }
  }
  return v.replace(/^\/+/, '');
}
function toDisplay(s) {
  if (typeof s !== 'string' || !s) return '';
  if (/^https?:\/\//i.test(s)) return s; // 历史公开 url 原样返回
  // 私照(COS key) → 后端代理鉴权流式短时 URL(不依赖 COS 预签名·云托管临时令牌下签名不可靠→曾一直显便签占位)。
  return privateMediaUrl(s);
}
async function withDisplayPhotos(log) {
  log.photos = (log.photos || []).map(toDisplay).filter(Boolean);
  return log;
}

// 给公开过的日记带上那条公开动态的真实状态（2026-09-19 · social-1/2）。
// 为什么要有：以前前端拿「最近 30 条我的动态」去对回链，帖子被挤出 30 条、被作者在广场删掉、被设为私密，
//   日记上都一律标「已公开」。这里按回链 id 直接查。
// 回链指着一条【作者已删 / 已不存在】的帖 → 顺手撤回（清公开副本 + 清回链，修之前留下的老数据就在这儿被收掉），
//   这一页里就按「没公开过」返回。一次最多撤 5 条，别让一次翻页拖太久；剩下的下次再收。
// 任何一步查不到 / 失败 → 不带 publishedPostStatus，前端退回老办法，不影响日记本身显示。
async function attachPublishedStatus(logs, ownerId) {
  const linked = logs.filter((l) => l.publishedPostId);
  if (!linked.length) return;
  let statuses = null;
  try { statuses = await ownerPostStatuses({ ownerId, postIds: linked.map((l) => l.publishedPostId) }); }
  catch (e) { console.warn('[logs] 查公开动态状态失败（这页按老办法显示）:', e && e.message); return; }
  let healed = 0;
  for (const l of linked) {
    const st = statuses[String(l.publishedPostId).toLowerCase()] || 'deleted';
    if (st !== 'deleted') { l.publishedPostStatus = st; continue; }
    if (healed >= 5) continue; // 超出本次上限的：照旧只给回链、不带状态，下次翻到再收
    healed += 1;
    try {
      const r = await retractLogPublication({ logId: l.id, ownerId, onlyIfPostId: l.publishedPostId });
      if (r.retracted) l.publishedPostId = null;
    } catch (e) {
      console.warn('[logs] 撤回死回链失败 log=' + l.id + ':', e && e.message);
    }
  }
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      const petId = String(req.query.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      await requireOwnPet(petId, auth.userId);
      const page = Math.max(0, parseInt(req.query.page, 10) || 0);
      // id DESC 兜底：同一天同一时刻的两条（批量补同步会这样）排序要稳定，否则按页翻时会一页重复、一页漏掉。
      const { rows } = await sql`
        SELECT * FROM pet_logs
        WHERE pet_id = ${petId} AND owner_id = ${auth.userId}::uuid
        ORDER BY log_date DESC, created_at DESC, id DESC
        LIMIT ${PAGE_SIZE + 1} OFFSET ${page * PAGE_SIZE}
      `;
      const hasMore = rows.length > PAGE_SIZE;
      const logs = await Promise.all(rows.slice(0, PAGE_SIZE).map((r) => withDisplayPhotos(rowToLog(r))));
      await attachPublishedStatus(logs, auth.userId);
      return json(res, 200, { logs, page, hasMore }, req);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const petId = String(body.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      await requireOwnPet(petId, auth.userId);
      const type = TYPES.has(body.type) ? body.type : 'other';
      const text = String(body.text || '').slice(0, 2000);
      // 照片归一成 COS key（私照入库存 key、不存公网直链）；只收【本宠物前缀】，杜绝越权引用他人私照。
      const ownPrefix = `pets/${petId}/`;
      const photos = (Array.isArray(body.photos) ? body.photos : [])
        .map(toKey).filter((k) => k && k.startsWith(ownPrefix)).slice(0, 6);
      if (!text.trim() && !photos.length) return json(res, 400, { error: '空日记' }, req);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : new Date().toISOString().slice(0, 10);
      const source = body.source === 'ai' ? 'ai' : 'manual';
      const { rows } = await sql`
        INSERT INTO pet_logs (pet_id, owner_id, log_date, type, text, photos, source)
        VALUES (${petId}, ${auth.userId}::uuid, ${date}::date, ${type}, ${text}, ${JSON.stringify(photos)}::jsonb, ${source})
        RETURNING *
      `;
      return json(res, 200, { ok: true, log: await withDisplayPhotos(rowToLog(rows[0])) }, req);
    }

    if (req.method === 'PATCH') {
      const body = await readJson(req);
      const id = String(body.id || '').trim();
      const petId = String(body.petId || '').trim();
      if (!id) return json(res, 400, { error: 'id required' }, req);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return json(res, 400, { error: 'invalid id' }, req);
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      await requireOwnPet(petId, auth.userId);
      const type = TYPES.has(body.type) ? body.type : 'other';
      const text = String(body.text || '').slice(0, 2000);
      const ownPrefix = `pets/${petId}/`;
      const photos = (Array.isArray(body.photos) ? body.photos : [])
        .map(toKey).filter((k) => k && k.startsWith(ownPrefix)).slice(0, 6);
      if (!text.trim() && !photos.length) return json(res, 400, { error: '空日记' }, req);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : new Date().toISOString().slice(0, 10);
      const source = body.source === 'ai' ? 'ai' : 'manual';
      const cur = await sql`
        SELECT photos FROM pet_logs
        WHERE id = ${id}::uuid AND pet_id = ${petId} AND owner_id = ${auth.userId}::uuid
        LIMIT 1
      `;
      if (!cur.rows.length) return json(res, 404, { error: 'Log not found' }, req);
      const { rows } = await sql`
        UPDATE pet_logs SET
          log_date = ${date}::date,
          type = ${type},
          text = ${text},
          photos = ${JSON.stringify(photos)}::jsonb,
          source = ${source}
        WHERE id = ${id}::uuid AND pet_id = ${petId} AND owner_id = ${auth.userId}::uuid
        RETURNING *
      `;
      const kept = new Set(photos);
      const oldKeys = Array.isArray(cur.rows[0].photos) ? cur.rows[0].photos : [];
      await Promise.all(oldKeys.map(toKey).filter((k) => k && k.startsWith(ownPrefix) && !kept.has(k)).map((k) => storage.del(k).catch(() => {})));
      return json(res, 200, { ok: true, log: await withDisplayPhotos(rowToLog(rows[0])) }, req);
    }

    if (req.method === 'DELETE') {
      const id = String((req.query && req.query.id) || '').trim();
      if (!id) return json(res, 400, { error: 'id required' }, req);
      // 非 UUID = 本地未同步条目（后端无此行），前端自行删 → 直接回 ok。
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return json(res, 200, { ok: true, deleted: 0 }, req);
      // 公开过的日记：先撤回公开再删（2026-09-19 · social-2）。以前只删日记行和私密原图——
      //   当初复制到公开桶里的那份照片没人管，拿到过链接的人照样打得开，而界面说的是「你和朋友都看不到了」。
      //   撤回失败只记日志、不挡删除：用户要删的是日记，不能因为清副本的一步失败就删不掉。
      try { await retractLogPublication({ logId: id, ownerId: auth.userId }); }
      catch (e) { console.error('[logs] 删日记前撤回公开没做完 log=' + id + ':', e && e.message); }
      // owner_id 匹配 → 私域：只能删自己的日记。RETURNING 取回照片 key，顺手清掉该条私照（best-effort、不阻塞）。
      const { rows } = await sql`DELETE FROM pet_logs WHERE id = ${id}::uuid AND owner_id = ${auth.userId}::uuid RETURNING photos`;
      const keys = (rows[0] && Array.isArray(rows[0].photos)) ? rows[0].photos : [];
      await Promise.all(keys.map(toKey).filter((k) => k && k.startsWith('pets/')).map((k) => storage.del(k).catch(() => {})));
      return json(res, 200, { ok: true, deleted: rows.length }, req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
