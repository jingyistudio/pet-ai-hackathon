import { ensureReady } from '../../lib/init.js';
import { json, error, readJson, corsPreflight } from '../../lib/http.js';
import { requireAuth, optionalAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import * as T from '../../lib/pet-tag.js';
import { sql } from '../../lib/db.js';
import { noteServerTagScan } from '../../lib/tag-scan-echo.js';

//
// GET  /api/tag?tag=<tagId>                      公开解析。按状态返回，未绑定时不给任何宠物信息
// POST /api/tag { op:'bind',   tagId, petId }    需登录；petId 必须属于调用者；牌必须未绑定
// POST /api/tag { op:'unbind', tagId }           需登录；必须是当前主人
// POST /api/tag { op:'lost',   tagId }           需登录；必须是当前/原主人；不可逆
// POST /api/tag { op:'release', tagId }          需登录；当前主人（或解绑后只认他的原主人）说「不是我的」→ 退回出厂新牌
// GET  /api/tag?mine=1                           需登录；我名下的牌
//
// ⚠️ 本端点【只认 tag_id】，永远不接受领取码；领取卡走 /api/pet/claim。两套凭据结构性分开。

async function logEvent(name, petId, userId) {
  try {
    await sql`INSERT INTO events (event_name, pet_id, user_id, source) VALUES (${name}, ${petId}, ${userId}::uuid, 'pet_tag')`;
  } catch (e) { /* noop */ }
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') { corsPreflight(res, req); res.statusCode = 204; res.end(); return; }
  try {
    await ensureReady();

    if (req.method === 'GET') {
      // 我的牌列表（需登录）
      if (String(req.query.mine || '') === '1') {
        const { userId } = await requireAuth(req);
        json(res, 200, { tags: await T.listTagsForOwner(userId) }, req);
        return;
      }

      const tagId = String(req.query.tag || '').trim();
      if (!tagId) { json(res, 400, { error: 'tag required' }, req); return; }
      // 公开可扫，限流防被拿去枚举
      await assertRateLimit({ scope: 'tag_resolve', subject: tagId, limit: 30, windowSeconds: 60 });

      const auth = await optionalAuth(req);
      const viewerId = auth && auth.userId;
      const r = await T.resolveTag(tagId, viewerId);

      // 「不存在」与「已挂失」都只回一个停用态：不泄露这个牌是否真的存在过，
      // 也绝不带出宠物名/照片/主人任何信息。
      if (r.state === 'not_found' || r.state === 'lost') {
        json(res, 200, { state: 'inactive', message: '该身份牌已停用' }, req);
        return;
      }
      if (r.state === 'unbound') {
        json(res, 200, { state: 'unbound', canBind: r.canBind, needLogin: !viewerId }, req);
        return;
      }
      // 已绑定、扫的人不是主人：服务器自己记这次扫牌、告诉主人（排 bug 3-2 · lib/tag-scan-echo.js）。
      //   先回包再记（不让扫牌的人多等）；记的那一步自己吞错。
      if (!r.isOwner) noteServerTagScan({ petId: r.petId, viewerId, tagId, req }).catch(() => {});
      // 已绑定：只回 petId，具体展示交给公开名片页（那里已有完整的隐私 gate）
      json(res, 200, { state: 'bound', petId: r.petId, isOwner: r.isOwner }, req);
      return;
    }

    if (req.method !== 'POST') { json(res, 405, { error: 'Method Not Allowed' }, req); return; }

    const { userId } = await requireAuth(req);
    const body = await readJson(req);
    const op = String(body.op || '').trim();
    const tagId = String(body.tagId || '').trim();
    if (!tagId) { json(res, 400, { error: '缺少身份牌标识' }, req); return; }

    if (op === 'bind') {
      const petId = String(body.petId || '').trim();
      if (!petId) { json(res, 400, { error: '先选一只要绑定的宝贝', needPet: true }, req); return; }
      // 归属校验必须在这里做：lib 层的 WHERE 只保证牌的状态，不知道 petId 是谁的
      const pet = await getPetById(petId);
      if (!pet) { json(res, 404, { error: '没找到这只宝贝' }, req); return; }
      if (pet.ownerId !== userId) { json(res, 403, { error: '只能绑定自己的宝贝' }, req); return; }

      const bound = await T.bindTag(tagId, petId, userId);
      if (!bound) {
        // 分档给出确切原因
        const cur = await T.getTag(tagId);
        if (!cur || cur.status === T.LOST) { json(res, 409, { error: '该身份牌已停用', inactive: true }, req); return; }
        if (cur.status === T.BOUND) { json(res, 409, { error: '这块牌已经绑过了', alreadyBound: true }, req); return; }
        json(res, 403, { error: '这块牌只能由原主人重新绑定', notYours: true }, req); return;
      }
      await logEvent('tag_bound', petId, userId);
      json(res, 200, { ok: true, tagId: bound.tag_id, petId: bound.pet_id }, req);
      return;
    }

    if (op === 'unbind') {
      const ok = await T.unbindTag(tagId, userId);
      if (!ok) { json(res, 409, { error: '这块牌现在不能解绑' }, req); return; }
      await logEvent('tag_unbound', null, userId);
      json(res, 200, { ok: true }, req);
      return;
    }

    // 「这块牌不是我的，还回去」（2026-09-22）：绑的人自己把牌退回出厂新牌，谁扫到都能重新绑。
    //   和 unbind 的区别：unbind 之后牌只认他（防捡到的人占用）；release 之后牌和他再没关系、从他列表里消失。
    if (op === 'release') {
      const ok = await T.releaseTag(tagId, userId);
      if (!ok) { json(res, 409, { error: '这块牌现在还不回去' }, req); return; }
      await logEvent('tag_released', null, userId);
      json(res, 200, { ok: true, released: true }, req);
      return;
    }

    if (op === 'lost') {
      const ok = await T.reportTagLost(tagId, userId);
      if (!ok) { json(res, 409, { error: '这块牌现在不能挂失' }, req); return; }
      await logEvent('tag_lost', null, userId);
      json(res, 200, { ok: true }, req);
      return;
    }

    json(res, 400, { error: '不认识的操作: ' + op }, req);
  } catch (e) {
    error(res, e, req);
  }
}
