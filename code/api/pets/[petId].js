import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById, rowToPet, deletePetForOwner } from '../../lib/pets.js';
import { cleanProfile, mergeLostForPatch, lostTextsToCheck, carryHealthBy } from '../../lib/pet-profile.js';
import { guardProfileOverwrite } from '../../lib/profile-guard.js';
import { ageAsOfToday } from '../../lib/pet-age.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { checkTexts } from '../../lib/wechat-sec.js';
import { moderatePublicImage } from '../../lib/moderation.js';
import { SKILL_LOOK_RESET, skillResetAllowed } from '../../lib/skill-anim.js';

// 2026-10-01 · 形象/会动 URL 只收自家存储（容器 /media/ 或 COS）——堵「主人 PATCH 任意外站图、绕过图审进广场/附近」那条口子。
//   公开展示闸 isPublicImageApproved 的「media_assets 无行＝放行」是给官方/历史图的豁免，不动它；在入口把外站 URL 挡住就够。
const OWN_IMG_HOSTS = [
  process.env.CONTAINER_PUBLIC_BASE || 'https://your-service.example.com',
  process.env.STORAGE_COS_PUBLIC_BASE || '',
].map((u) => { const m = /^https?:\/\/([^/]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; }).filter(Boolean);
function _imgHost(u) { const m = /^https?:\/\/([^/]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; }
function _isOwnImgUrl(u) {
  const s = String(u || '');
  if (!s) return true;                        // 空＝清空，放行
  if (!/^https?:\/\//i.test(s)) return true;  // 相对路径 / 存储 key（resolveStoredMediaUrl 认得）＝自家
  return OWN_IMG_HOSTS.includes(_imgHost(s));
}
// 只在「这次真的改成了新的外站 URL」时拦：没变（官方客户端把原值原样带回来）一律放行——既不拦海外 blob 时期的老用户保存，也不每次保存重登记。
function _changedToExternal(nv, curRaw, curResolved) {
  const s = String(nv || '');
  if (!s || !/^https?:\/\//i.test(s)) return false;
  if (s === String(curRaw || '') || s === String(curResolved || '')) return false;
  return !_isOwnImgUrl(s);
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const petId = req.query.petId;
  if (!petId) return json(res, 400, { error: 'petId required' });

  try {
    await ensureReady();

    // ⚠️ 这里【故意没有 GET】（2026-08-07 体检 P2-04 拆掉，别再加回来）：
    //   旧的 GET 无鉴权、直接吐 rowToPet 全字段，绕过 api/pet/public.js 那道
    //   isPublicImageApproved 展示闸——已判 risky/fail 的形象图照样能看到，
    //   还顺手漏了 imageUrlRaw / videoGenCount 这类内部字段。
    //   访客看名片一律走 /api/pet/public（有图审 gate + provisioned 拦截 + 字段白名单）。
    //   真要再开公开读，也只能在 public.js 那条路上加，别在这里另开一个没闸的口子。

    if (req.method === 'DELETE') {
      const auth = await requireAuth(req);
      const result = await deletePetForOwner(petId, auth.userId);
      if (result.reason === 'not_found') return json(res, 404, { error: 'Pet not found' });
      if (result.reason === 'forbidden') return json(res, 403, { error: 'Forbidden' });
      if (result.reason === 'transfer_pending') return json(res, 409, { error: '还有进行中的宠物转接，请先取消或完成后再删除 TA' });
      return json(res, 200, { ok: true, petId });
    }

    if (req.method === 'PATCH') {
      const auth = await requireAuth(req);
      const pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: 'Pet not found' });
      if (pet.ownerId !== auth.userId) {
        const err = new Error('Forbidden');
        err.status = 403;
        throw err;
      }

      const body = await readJson(req);
      const p = body.persona || {};
      const tags = p.tags || body.tags;
      const declaration = p.manifesto !== undefined ? p.manifesto : body.declaration; // 可能是 undefined(没传)/''(要清空)/文本
      // 2026-09-19 · M-DATA-OVERWRITE：老版本（1.2.2 / 1.2.1）换手机、清缓存后本机是空的，记一笔就整份推空数组上来——
      //   看着像「从空底子推上来的」就按条补回库里的，走丢那份是出厂默认就留库里的。规则和代价见 lib/profile-guard.js。
      //   新版前端真要整份覆盖时带 body.profileSync = 'authoritative'。
      //   ⚠️ 必须在 mergeLostForPatch 之前：那一步从库里补 tagCall / until，补完就认不出「出厂默认」了。
      const guarded = guardProfileOverwrite(cleanProfile(body.profile), pet.profile, { authoritative: body.profileSync === 'authoritative' });
      let profile = guarded.profile;
      // 「谁记的」(by) 只认库里的：整份写回来的条目按 id 从库里那份接回去，前端带来的 by 不认（2026-09-30 · 2a · lib/pet-profile.js carryHealthBy）
      if (profile && profile.health) profile.health = carryHealthBy(profile.health, pet.profile && pet.profile.health);
      if (guarded.guarded.length) console.warn('[pets.patch] kept server profile parts', petId, guarded.guarded.join(','));
      // 老版本小程序不认识 tagCall / until，整份推 lost 时别把新版设好的翻回默认（往「多公开」的方向错）——
      //   请求里没带的这两个键沿用库里的，规则见 lib/pet-profile.js mergeLostForPatch（2026-09-15）。
      if (profile && profile.lost) profile.lost = mergeLostForPatch(profile.lost, body.profile.lost, pet.profile && pet.profile.lost);
      // 2026-09-19 · M-AGE：年龄文字（「2 个月」）是写下那天的年龄。年龄真的变了时，服务端记下写的日子（北京时间），
      //   lib/pet-age.js 按「写下的年龄 + 过了多少天」往上长。放在服务端记，老版本前端改年龄时也会带上；
      //   同一个值重复保存不重置起点；没有这个键的老数据按建档那天算。前端改不了它（cleanProfile 不收这个键）。
      const ageText = body.age === undefined ? '' : String(body.age || '').trim();
      if (ageText && ageText !== String(pet.age || '').trim()) profile = Object.assign({}, profile || {}, { ageAsOf: ageAsOfToday() });
      const profileJson = profile ? JSON.stringify(profile) : null;

      // 🔴 §3 UGC 内容安全（2026-08-06 提审前体检堵洞）：本 PATCH 此前只检 link 块，其余全部
      //   自由文本【零检测】直接落库——建名片时 api/pets/index.js 检了，改名片却裸奔，
      //   "先填正常内容过检、建完改成违规"就能绕过整套内容安全。而这些字段全是公开面：
      //   name=广场每张卡/评论的作者名，declaration/bio/tagline/tags=公开名片与「附近」卡片，
      //   profile.lost.*=走失模式对任何扫码者公开，profile.boarding.*=凭链接对照顾者公开。
      //   与建卡口径一致：只检真实传了的用户输入（undefined/空串跳过，省 msgSecCheck 频次）。
      const patchTexts = [
        body.name, declaration, body.signatureMove, body.bio, body.breed, body.color,
        p.name || body.personaName, p.tagline || body.personaTagline,
        ...(Array.isArray(tags) ? tags : []),
        // 走丢关着时电话 / 微信 / 留言不对外，不送检（2026-09-19 · M-LOST-SYNC）：以前关的时候也检，检测服务一出错
        //   「TA 回来了」就关不上、号码一直挂着。检的是兜底合并之后真正落库的那份，规则见 lib/pet-profile.js lostTextsToCheck。
        ...(profile && profile.lost ? lostTextsToCheck(profile.lost, pet.profile && pet.profile.lost) : []),
        ...(profile && profile.boarding ? Object.values(profile.boarding).filter((v) => typeof v === 'string') : []),
        // 「怎么跟 TA 相处」主人自己写的两行（2026-09-23）：默认给朋友看，和名片上的字一样要检
        ...(profile && profile.along ? [profile.along.meet, profile.along.love] : []),
      ].filter((t) => typeof t === 'string' && t.trim());
      if (patchTexts.length) {
        const secAll = await checkTexts(patchTexts, { openid: auth.openid, scene: 1, req });
        // reason / failClosed 要带出去：检测服务不通/被限频时 checkText 同样返回 pass:false
        //   (reason:'sec_error', failClosed:true)，前端据此区分「请他改文字」还是「请他等会儿重试」。
        if (!secAll.pass) return json(res, 422, { error: '内容含违规信息，请修改后再试', code: 'content_blocked', reason: secAll.reason || '', failClosed: !!secAll.failClosed });
      }
      // 主页装修块布局：前端每次都送完整数组([]=清空)，不做增删改合并——校验类型即可，内容语义交前端拼。
      //   link(社交主页链接)块内容(platform/label/value)没有别处的"真实字段"可读、块本身就是唯一出处，故原样收下。
      const homeLayout = Array.isArray(body.homeLayout)
        ? body.homeLayout.filter((b) => b && typeof b === 'object' && b.id && b.type).map((b) => ({
            id: String(b.id), type: String(b.type), size: String(b.size || 's11'),
            ...(b.postId ? { postId: String(b.postId) } : {}),
            ...(b.type === 'link' ? {
              platform: String(b.platform || 'site').slice(0, 20),
              label: String(b.label || '').slice(0, 20),
              value: String(b.value || '').slice(0, 200),
            } : {}),
          }))
        : null;
      // §3 UGC 内容安全：link 块的标题/账号是用户自由文本、会公开给任何访客看到 → 存前过一遍 msgSecCheck（同建宠物时对齐）。
      if (homeLayout) {
        const linkTexts = homeLayout.filter((b) => b.type === 'link').flatMap((b) => [b.label, b.value]).filter(Boolean);
        if (linkTexts.length) {
          const sec = await checkTexts(linkTexts, { openid: auth.openid, scene: 1, req });
          if (!sec.pass) return json(res, 422, { error: '链接内容未通过安全检测，请修改后再试', code: 'content_blocked', reason: sec.reason || '', failClosed: !!sec.failClosed });
        }
      }
      const homeLayoutJson = homeLayout ? JSON.stringify(homeLayout) : null;
      // 换形象(更新 image_url 但本次不是回填视频结果) → 旧会动版素材作废 → 清空 idle_webp/gif/poster,
      //   避免「新形象配旧视频」(真机发现:换成狗后名片还放着旧猫在动)。前端见 idle 为空 → 显示静态新形象 + 「让 TA 动起来」可重生成。
      const clearVideo = !!(body.imageUrl || body.avatar) && !body.idleWebp;
      // 🔒 2026-10-01 图审绕过修复：imageUrl/idle* 改成外站 URL 一律拒（只在「变了」时判，不碰 isPublicImageApproved 豁免）。
      const _newImg = body.imageUrl || body.avatar || '';
      const _imgChanged = !!_newImg && _newImg !== (pet.imageUrlRaw || '') && _newImg !== (pet.imageUrl || '');
      if (_changedToExternal(_newImg, pet.imageUrlRaw, pet.imageUrl)
          || _changedToExternal(body.idleWebp, pet.idleWebp, pet.idleWebp)
          || _changedToExternal(body.idleGif, pet.idleGif, pet.idleGif)
          || _changedToExternal(body.idlePoster, pet.poster, pet.poster)) {
        return json(res, 422, { error: '形象图片只能用本站生成的，换一张再试', code: 'image_host_blocked' });
      }
      // 本领动作片：真换了图（_imgChanged）才一起作废、额度按规矩重给（排 bug 1-3 · 规矩见 lib/skill-anim.js SKILL_LOOK_RESET）。
      //   用 _imgChanged 不用 clearVideo：改资料时前端顺手带上原图，不能把 TA 学会的动作清掉。
      const clearSkill = clearVideo && _imgChanged;
      const resetSkill = clearSkill ? await skillResetAllowed(petId) : false;
      //   2026-09-19 M-LOOK-VIDEO（create-5）：同一条 UPDATE 里把还在做的那一单会动版也作废（拿旧形象派的活）：
      //   jobId 记进 stale_video_job 再清 pending_video_job——不然它做好后兜底落库会把旧样子补写到新形象上，
      //   前端还在轮询它的由 /api/genai/task 回「失败」挡住。名额不另退。规矩见 lib/petvideo-jobs.js。

      // 自由文本字段三态：字段不在 body 里=不动；传空串=真清空(存 NULL)；传了值=更新。
      //   旧写法 COALESCE(${x || null}, x) 会把「清空」当成没改，用户清宣言/招牌动作等永远清不掉。
      //   name/species 保持「空=不动」保护(名片不能没名字；编辑表单留空 species 时也不误清)。
      //   scene(背景)同样走三态：空串=存 NULL=恢复默认背景。这个状态本来就存在——
      //   api/wechat/sec-callback.js 图审不过时就是 scene=NULL 回退，只是主人自己一直清不掉(P2-03)。
      await sql`
        UPDATE pets SET
          name = COALESCE(${body.name || null}, name),
          species = COALESCE(${body.species || null}, species),
          age = CASE WHEN ${body.age === undefined} THEN age ELSE ${body.age || null} END,
          breed = CASE WHEN ${body.breed === undefined} THEN breed ELSE ${body.breed ? String(body.breed).slice(0, 30) : null} END,
          color = CASE WHEN ${body.color === undefined} THEN color ELSE ${body.color || null} END,
          mood = COALESCE(${body.mood || null}, mood),
          mood_emoji = COALESCE(${body.moodEmoji || null}, mood_emoji),
          persona_type = COALESCE(${p.code || body.personaType || null}, persona_type),
          persona_name = COALESCE(${p.name || body.personaName || null}, persona_name),
          persona_emoji = COALESCE(${p.emoji || body.personaEmoji || null}, persona_emoji),
          persona_tagline = COALESCE(${p.tagline || body.personaTagline || null}, persona_tagline),
          persona_match = COALESCE(${p.match || body.personaMatch || null}, persona_match),
          persona_stars = COALESCE(${p.stars || body.personaStars || null}, persona_stars),
          tags = COALESCE(${tags ? JSON.stringify(tags) : null}::jsonb, tags),
          declaration = CASE WHEN ${declaration === undefined} THEN declaration ELSE ${declaration || null} END,
          signature_move = CASE WHEN ${body.signatureMove === undefined} THEN signature_move ELSE ${body.signatureMove || null} END,
          bio = CASE WHEN ${body.bio === undefined} THEN bio ELSE ${body.bio || null} END,
          profile = CASE WHEN ${profileJson}::jsonb IS NULL THEN profile ELSE COALESCE(profile, '{}'::jsonb) || ${profileJson}::jsonb END,
          home_layout = CASE WHEN ${homeLayoutJson}::jsonb IS NULL THEN home_layout ELSE ${homeLayoutJson}::jsonb END,
          image_url = COALESCE(${body.imageUrl || body.avatar || null}, image_url),
          scene = CASE WHEN ${body.scene === undefined} THEN scene ELSE ${body.scene || null} END,
          idle_webp = CASE WHEN ${clearVideo} THEN NULL ELSE COALESCE(${body.idleWebp || null}, idle_webp) END,
          idle_gif = CASE WHEN ${clearVideo} THEN NULL ELSE COALESCE(${body.idleGif || null}, idle_gif) END,
          idle_poster = CASE WHEN ${clearVideo} THEN NULL ELSE COALESCE(${body.idlePoster || null}, idle_poster) END,
          stale_video_job = CASE WHEN ${clearVideo} THEN COALESCE(pending_video_job, stale_video_job) ELSE stale_video_job END,
          pending_video_job = CASE WHEN ${clearVideo} THEN NULL ELSE pending_video_job END,
          pending_video_at = CASE WHEN ${clearVideo} THEN NULL ELSE pending_video_at END,
          skill_clips = CASE WHEN ${clearSkill}::boolean THEN ${SKILL_LOOK_RESET}::jsonb ELSE skill_clips END,
          skill_gen_count = CASE WHEN NOT ${clearSkill}::boolean THEN skill_gen_count
                                 WHEN ${resetSkill}::boolean THEN 0
                                 ELSE GREATEST(COALESCE(skill_gen_count, 0) - COALESCE(pending_skill_n, 0), 0) END,
          pending_skill_job = CASE WHEN ${clearSkill}::boolean THEN NULL ELSE pending_skill_job END,
          pending_skill_at = CASE WHEN ${clearSkill}::boolean THEN NULL ELSE pending_skill_at END,
          pending_skill_n = CASE WHEN ${clearSkill}::boolean THEN 0 ELSE pending_skill_n END,
          pending_skill_list = CASE WHEN ${clearSkill}::boolean THEN NULL ELSE pending_skill_list END,
          updated_at = now()
        WHERE id = ${petId}
      `;

      // 换了形象图 → 登记图审（与 api/pets/index.js 一致），让 isPublicImageApproved 有行可判、不吃「无行＝放行」的洞。
      if (_imgChanged && _isOwnImgUrl(_newImg)) {
        try { await moderatePublicImage({ petId, ownerId: auth.userId, blobUrl: _newImg, assetType: 'generated_image', openid: auth.openid, req }); }
        catch (e) { console.warn('[pets.patch] moderatePublicImage 失败(不阻塞保存):', e && e.message); }
      }

      const updated = await getPetById(petId);
      return json(res, 200, { pet: updated });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    return error(res, e);
  }
}
