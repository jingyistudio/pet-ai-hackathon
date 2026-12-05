// api/posts/index.js — 公开动态（真实照片社交 A-1/A-3/A-4）。
//   GET  /api/posts?tab=recommend|follow&before=<游标>  → 广场 feed（只含过审可展示的帖）
//        before = 上一页返回的 nextBefore，`ISO时间|id` 复合串，**原样送回来**（别用 createdAt 自己拼，
//        只比时间会漏掉同一微秒落库的帖，见 lib/social.js parseCursor）
//   GET  /api/posts?petId=<id>                          → 某宠物公开动态宫格（访客主页 A-4）
//   GET  /api/posts?mine=1                              → 我的动态（含审核中/未过，带状态）
//   GET  /api/posts?mine=1&ownPetId=<id>&before=<游标>   → 只取自己这一只的动态、按游标往前翻，多回 nextBefore（2026-09-19）
//        ⚠️ 参数名故意不叫 petId：线上老后端见到 petId 会先走「某宠物公开宫格」那条分支，拿回来的没有状态标签；
//        叫 ownPetId 时老后端直接忽略它、照旧回最近 30 条，新前端在老后端上最多是翻不出更多，不会显示错。
//   POST /api/posts { petId, images:[url], text, tags } → 发帖（红线：文本先过审 + 图默认隐藏待回调 pass）
//   PATCH /api/posts { id, visibility:'public'|'private' } → 独立动态的公开⟷私密切换(不重传图/不重新送审)
//   PATCH /api/posts { id, edit:true, title, text } → 作者改文字（2026-10-22 · 1.4.2；照片不动，重新过文字检测，见 lib/social.js editPostText）
//   POST /api/posts { …, visibility:'family'|'public'|'private' } → 2026-10-07 起选谁能看；不带＝老前端＝公开（要勾同意）。
//        家人（这只的 active pet_members）也能发，但只能发「家人」那档（对路人公开是主人的事）。
//   PATCH /api/posts { id, pinned:true|false }          → 主人置顶 / 取下（最多 3 条，满了 409 pin_full）
//   PATCH /api/posts { petId, strangerView:'card'|'pinned'|'all' } → 主人设「没见过 TA 的人能看多少」
//   DELETE /api/posts?id=<postId>                       → 删自己的帖（软删）；主人也能撤家人发在 TA 页上的帖（removed_by='pet_owner'）；若这条是日记公开出去的，一并撤回（清公开副本 + 日记回链）
import { ensureReady } from '../../lib/init.js';
import { optionalAuth, requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { ensureSocial, listFeed, listPetPosts, listMyPosts, createPost, deleteOwnPost, setPostVisibility, editPostText, retractLogsLinkedToPost, viewerRoleForPet, setPostPinned, setStrangerView, removePostOnMyPet } from '../../lib/social.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { sql } from '../../lib/db.js';
import { notify } from '../../lib/social-notify.js';
import { makePetReply } from '../../lib/pet-reply.js';
import { canonicalOfficialPetId } from '../../lib/official-pets.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    await ensureSocial();

    if (req.method === 'GET') {
      const auth = await optionalAuth(req);
      const viewerId = auth && auth.userId;
      const q = req.query || {};
      const petId = canonicalOfficialPetId(q.petId);
      const before = (q.before || '').toString().trim() || null;

      if (petId) {
        const data = await listPetPosts({ petId, viewerId, before });
        return json(res, 200, data, req);
      }
      if (q.mine === '1' || q.mine === 'true') {
        if (!viewerId) return json(res, 200, { items: [] }, req);
        // 「TA 的日常」翻页（2026-09-19 · social-1）：带 ownPetId 或 before 才走分页；都不带 = 老前端，行为不变。
        const ownPetId = canonicalOfficialPetId(q.ownPetId) || null;
        const paged = !!(ownPetId || before);
        const data = await listMyPosts({ viewerId, petId: ownPetId, before, paged });
        return json(res, 200, data, req);
      }
      const tab = q.tab === 'follow' ? 'follow' : 'recommend';
      const data = await listFeed({ viewerId, tab, before });
      return json(res, 200, data, req);
    }

    if (req.method === 'POST') {
      const auth = await requireAuth(req);
      const body = await readJson(req);
      const petId = canonicalOfficialPetId(body.petId);
      if (!petId) return json(res, 400, { error: '请选择这条动态是哪只宝贝的' }, req);

      // 作者必须是这只宠物的主人（发帖以自己的宠物身份）。
      const pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: '宠物不存在' }, req);
      const visibility = ['family', 'public', 'private'].includes(body.visibility) ? body.visibility : null;
      if (pet.ownerId !== auth.userId) {
        // 2026-10-07 入场券批 E：家人也能在 TA 的页上发日常，只发「家人」那档。
        const role = await viewerRoleForPet(petId, auth.userId);
        if (role !== 'member') return json(res, 403, { error: '只能以自己的宝贝发动态' }, req);
        if (visibility !== 'family') return json(res, 403, { error: '家人发的日常只给家里人看', code: 'family_only' }, req);
      }

      // 「这条是谁的」多选（2026-10-12 · 首页 F）：排第一的那只是 petId，其余几只（最多 3）必须也是这个人能发的——
      //   他自己的宝贝，或者他一起养的（家人）。不是的悄悄丢掉，不报错（多半是切换账号后本机还记着旧的）。
      const alsoPetIds = [];
      for (const raw of (Array.isArray(body.alsoPetIds) ? body.alsoPetIds : []).slice(0, 3)) {
        const id = canonicalOfficialPetId(String(raw || ''));
        if (!id || id === petId || alsoPetIds.includes(id)) continue;
        const r = await viewerRoleForPet(id, auth.userId);
        // 一起养的别人家那只（member）：和家人在 TA 的页上发日常同一条规矩——只能是「家人」档，不能借多选把帖子公开到别人家宝贝的页上。
        if (r === 'owner' || (r === 'member' && visibility === 'family')) alsoPetIds.push(id);
      }
      const result = await createPost({
        ownerId: auth.userId,
        openid: auth.openid,
        petId,
        alsoPetIds,
        title: body.title,
        images: body.images,
        text: body.text,
        tags: body.tags,
        // 合规双同意（前端已双勾，服务端兜底可审计）：公开 + 含真实照片时的敏感信息单独同意。
        agreePublic: body.agreePublic === true,
        agreeSensitive: body.agreeSensitive === true,
        visibility,
        req, // 云调用令牌随本次请求注入，内容安全检测要靠它才调得起来
      });
      // 「TA 回的一句」（2026-10-11 · lib/pet-reply.js，开关 PET_REPLY_ENABLED 默认关）：有字的日常 → 后台慢慢生成，
      //   不等它（发帖照常秒回）、出错也不影响发帖。只给主人和家人看（lib/social.js finalizeList 按 role 带出去）。
      if (result && result.id && String(body.text || '').trim()) {
        makePetReply({ postId: result.id, pet, text: body.text, authorUserId: auth.userId,
          authorIsOwner: pet.ownerId === auth.userId, openid: auth.openid, req }).catch(() => {});
      }
      // 「家人」档发出去 → 主人和其他家人的问候页各记一条（不推微信：日常不是要马上处理的事，别刷屏）。
      if (result && result.status === 'family') {
        try {
          // 多选的那几只的主人和家人也记一条（同一个人只记一次，记在他最先碰到的那只名下）。
          const sent = new Set([String(auth.userId)]);
          for (const pid of [petId, ...alsoPetIds]) {
            const p2 = pid === petId ? pet : await getPetById(pid);
            if (!p2) continue;
            const { rows: mem } = await sql`SELECT user_id FROM pet_members WHERE pet_id = ${pid} AND status = 'active'`;
            const to = [String(p2.ownerId), ...mem.map((r) => String(r.user_id))].filter((u) => u && !sent.has(u));
            for (const r of to) {
              sent.add(r);
              await notify({ targetOwnerId: r, targetPetId: pid, type: 'family_post', actorUserId: auth.userId,
                subjectId: String(result.id), dedupeKey: `family_post|${r}|${result.id}` });
            }
          }
        } catch (e) { /* 问候没记上不影响发出去 */ }
      }
      // 红线③：发帖不返回任何奖励/次数/积分/解锁——只回帖子本身 + 审核态。
      return json(res, 200, { ok: true, post: result }, req);
    }

    if (req.method === 'PATCH') {
      const auth = await requireAuth(req);
      const body = await readJson(req);
      if (body.strangerView !== undefined) {
        const petId = canonicalOfficialPetId(body.petId);
        if (!petId) return json(res, 400, { error: 'petId required' }, req);
        return json(res, 200, await setStrangerView({ petId, ownerId: auth.userId, view: String(body.strangerView) }), req);
      }
      const postId = String(body.id || '').trim();
      if (!postId) return json(res, 400, { error: 'id required' }, req);
      if (body.edit === true) {
        return json(res, 200, await editPostText({ postId, ownerId: auth.userId, openid: auth.openid, title: body.title, text: body.text, req }), req);
      }
      if (typeof body.pinned === 'boolean') {
        return json(res, 200, await setPostPinned({ postId, userId: auth.userId, on: body.pinned }), req);
      }
      const result = await setPostVisibility({ postId, ownerId: auth.userId, visibility: body.visibility });
      return json(res, 200, result, req);
    }

    if (req.method === 'DELETE') {
      const auth = await requireAuth(req);
      const postId = (req.query && req.query.id || '').toString().trim();
      if (!postId) return json(res, 400, { error: 'id required' }, req);
      const own = await deleteOwnPost({ postId, ownerId: auth.userId });
      // 不是自己写的：再看是不是发在他宠物页上的（家人发的）——主人能撤（2026-10-07 入场券批 E）。
      const ok = own || await removePostOnMyPet({ postId, userId: auth.userId });
      // 这条若是「日记公开到广场」出去的：一并撤回——删掉公开桶里的照片副本、清掉日记上的回链（2026-09-19 · social-2）。
      //   以前只软删帖：私密照片的公开副本还在网上，日记也一直标「已公开」、重新公开不了。
      //   不看 ok：修之前就删过的帖（ok=false）也借这一下把遗留的回链收掉。失败只记日志，不影响「删掉了」这个结果。
      try { await retractLogsLinkedToPost({ postId, ownerId: auth.userId }); }
      catch (e) { console.error('[posts] 删帖后撤回日记公开没做完 post=' + postId + ':', e && e.message); }
      return json(res, 200, { ok }, req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
