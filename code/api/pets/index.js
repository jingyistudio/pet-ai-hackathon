import { nanoid } from 'nanoid';
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById, getPetsByOwner, rowToPet } from '../../lib/pets.js';
import { cleanProfile } from '../../lib/pet-profile.js';
import { getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { checkTexts } from '../../lib/wechat-sec.js';
import { moderatePublicImage } from '../../lib/moderation.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { selfHealPetsInBackground, sweepRawPets } from '../../lib/genai/rematte.js';
import { isAdminRequest } from '../../lib/admin-auth.js';
// personaFromBody 已抽到 lib/pet-persona.js（2026-07-28 T-HANDOFF）：商家录入端点建宠物时共用同一套归一规则。
import { personaFromBody } from '../../lib/pet-persona.js';
import { entryCredential, ENTRY_REQUIRED, TAG_TAKEN } from '../../lib/entry-ticket.js';
import { SKILL_LOOK_RESET, skillResetAllowed } from '../../lib/skill-anim.js';
import { settleInviteOnFirstPet } from '../../lib/invite-settle.js';
import { claimTagGift } from '../../lib/pet-tag.js';

// 「是不是换了一张形象」只看图片本体，**不看 ?查询串 / #锚点**。
//   踩过的坑（2026-08-07 体检 P1-1）：候选页重试会给同一张图拼 ?t=<时间戳>
//   （miniprogram/pages/candidate/candidate.js），按整串比就成了「每次重试都算换了新形象」——
//   普通用户会在毫不知情的情况下把付费的会动版次数清掉；手动拼 ?x=1/2/3… 更是能无限重置最贵的那档额度。
function imageIdentity(u) {
  const s = String(u == null ? '' : u).trim();
  const cut = s.search(/[?#]/);
  return cut < 0 ? s : s.slice(0, cut);
}

// 「换形象 → 会动版次数清零」的终身天花板（按这只宠物历史上出现过的不同形象图张数算）。
//   为什么需要它：清零 = 白送一次最贵的 Seedance 视频额度，而 body.imageUrl 是【前端任意字符串】，
//   后端此刻无从证明这张图真是我们刚给他生成的（出图产物在挂到宠物身上之前根本不落库）。
//   在补上「出图产物登记」之前，先用这个天花板把损失封顶：伪造 URL 最多白拿这么多段视频，不再是无限。
//   12 张远高于任何一档正常用户能生成的图数（免费档 3+2、default 6、vip 10，见 lib/quota.js），正常人碰不到。
const VIDEO_RESET_MAX_IMAGES = 12;

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const userId = auth.userId;

    if (req.method === 'GET') {
      //   数据本来就有：每次接受一张形象，moderatePublicImage 都会在 media_assets 记一行
      //   （asset_type='generated_image'），图也一直在 COS 上，只是从来没人读。
      //   ⚠️ 挂在 /api/pets 的 GET 上而不是新开一个路由文件——新端点必须在 server.js STATIC_ROUTES
      //      登记，漏登记会在云托管 404（本仓踩过，曾一次漏 5 个）。挂现有路由零登记风险。
      //   ⚠️ 只回这只宠物的、且必须属于当前用户（pet_id + owner_id 双条件），别让人拿别人的 petId 翻图。
      //   ⚠️ 审核不通过的不回：moderation_status 命中 fail/risky 的图不能再放出来。
      const histPetId = req.query && req.query.history;
      if (histPetId) {
        const own = await getPetsByOwner(userId);
        if (!own.some((p) => p.id === histPetId)) return json(res, 200, { images: [] });
        const { rows } = await sql`
          SELECT DISTINCT ON (blob_url) blob_url, created_at
          FROM media_assets
          WHERE pet_id = ${histPetId} AND owner_id = ${userId}::uuid
            AND asset_type = 'generated_image'
            AND (moderation_status IS NULL OR moderation_status NOT IN ('fail', 'risky'))
          ORDER BY blob_url, created_at DESC
        `;
        // 按时间新→旧给前端；上限 12 张（再多选择器就成相册了，不是这一刀要解决的事）
        const images = rows
          .sort((x, y) => new Date(y.created_at) - new Date(x.created_at))
          .slice(0, 12)
          .map((r) => r.blob_url);
        return json(res, 200, { images });
      }
      // ?rematte=sweep（管理员）→ 把存量「抠图没抠成」的白底图一次性补抠掉，
      //   不用等每个用户自己打开小程序。部署完先手动调一次，之后靠下面的自愈兜住。
      if (req.query && req.query.rematte === 'sweep') {
        if (!isAdminRequest(req)) return error(res, 403, 'forbidden');
        const r = await sweepRawPets(Number(req.query.limit) || 30);
        return json(res, 200, r);
      }
      const pets = await getPetsByOwner(userId);
      // 自愈：这一批里若有「抠图没抠成的白底图」(存储键 -raw)，后台悄悄补抠、写回 image_url。
      //   fire-and-forget，绝不拖慢这次响应——用户这次看到的还是白底，下次刷新就是透明的。
      //   为什么挂在这里：这是「用户看自己宠物」必经的路，天然把活跃用户排在前面，
      selfHealPetsInBackground(pets);
      return json(res, 200, { pet: pets[0] || null, pets });
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const ownPets = await getPetsByOwner(userId); // 取该用户全部宠物(后端已支持多只)
      // 多宠物「重新画一版」要改对那一只：前端带 body.id=当前在玩的那只 → 改它；不带 → 沿用第一只(单宠物行为不变)。
      // 🔴 2026-09-19 create-1：带了 id、这只却已经不在他名下（刚转走 / 刚删掉）→ 直接说清楚，
      //   绝不再回落到 ownPets[0]——原来会把新形象盖到第一只身上、顺手清掉第一只的会动版。
      //   回 200 不回 404：老前端（candidate.js _savePetThenGo）见非 2xx 会进「没保存上 · 再试一次」的死循环，
      //   见到 r.error 只弹这一句再进宠物房。createNew 那条路本来就不看 id 找谁，不受影响。
      if (body.id && !body.createNew && !ownPets.some((p) => p.id === body.id)) {
        return json(res, 200, { error: '这只宠物已经不在你这里啦', code: 'pet_not_found' });
      }
      const existing = (body.id ? ownPets.find((p) => p.id === body.id) : null) || ownPets[0] || null;
      // 多宠物：默认(不传 createNew)沿用「重新生成=覆盖那一只」——现有前端零改动、行为完全不变(向后兼容)。
      //   只有【显式 body.createNew】时才走下面的「新建一只」(留着旧的)，供「添加新宠物」入口用。
      if (existing && !body.createNew) {
        // 已有这只：若带了新形象图（用户重新生成）→ 更新形象，否则原样返回。
        // 不然「重新生成」永远改不动已存的那张图（createPet 原本一次性，只认第一张）。
        const newImg = body.imageUrl || body.avatar;
        if (newImg && imageIdentity(newImg) !== imageIdentity(existing.imageUrl)) {
          // 重新生成形象（尤其换了物种）→ 连同清掉旧的「会动版」(idle_webp/gif/poster) 并把会动版次数清零：
          //   ① 不清的话，新形象(如猫)会配着上一只(如狗)的会动版——名片是新形象、中间大图却是旧的那只，看着像 bug；
          //   ② 旧 idle 还在会让「让 TA 动起来」按钮(条件 !pet.idleAnim)一直隐藏，用户无法给新形象生成会动版。
          //   video_gen_count 清零是因为计数本就只对「当前这张形象」有意义；换了形象=当前形象 0 个会动版，理应可重新生成。
          //   ⚠️ 但清零要封顶(VIDEO_RESET_MAX_IMAGES)：见文件抬头。数的是 media_assets 里这只宠物历史上
          //   出现过的【不同形象图】张数——每次建卡/换形象下面都会 moderatePublicImage 记一行，天然就是这只的形象履历。
          let resetVideo = true;
          let resetGuard = 'ok';
          try {
            const { rows: hist } = await sql`
              SELECT COUNT(DISTINCT blob_url)::int AS n FROM media_assets
              WHERE pet_id = ${existing.id} AND asset_type = 'generated_image'
            `;
            const seen = Number((hist[0] && hist[0].n) || 0);
            resetVideo = seen < VIDEO_RESET_MAX_IMAGES;
            if (!resetVideo) resetGuard = 'image_history_cap';
          } catch (e) {
            // 查不到形象履历时放行清零（宁可少拦一次，也不能让正常用户换了形象却做不了会动版）。
            //   但**不能只写日志吞掉**：把 reason 一并带回响应，免得这条闸门哪天悄悄失灵没人知道。
            resetGuard = 'history_query_failed:' + ((e && e.message) || 'unknown');
            console.warn('[pets] 形象履历查询失败，本次放行会动版次数清零:', e && e.message);
          }
          // 🔴 2026-09-19 M-LOOK-VIDEO（create-5）：同一条 UPDATE 里把「还在做的那一单会动版」一起作废——
          //   那一单是拿旧形象派的活，不清的话几分钟后它做好了，兜底落库（lib/petvideo-jobs.js settleSucceededJob
          //   「idle_webp 为空就写」）会把旧样子的会动版贴到新形象上；再点「让 TA 动起来」还会直接接回旧那单。
          //   作废的 jobId 记进 stale_video_job：前端（含 1.2.2 / 1.2.3）自己还在轮询那一单时，
          //   /api/genai/task 据此回「失败」，前端就不会把旧结果存回来。名额不另退：上面已按规矩清零（封顶见文件抬头）。
          //   ⚠️ SET 里读到的 pending_video_job 都是改之前的值（Postgres 同一条 UPDATE 的语义），所以先记后清是对的。
          // 本领动作片也一起作废、额度按规矩重给（排 bug 1-3 · 规矩见 lib/skill-anim.js SKILL_LOOK_RESET）
          const resetSkill = await skillResetAllowed(existing.id);
          await sql`UPDATE pets SET image_url = ${newImg}, idle_webp = NULL, idle_gif = NULL, idle_poster = NULL,
            video_gen_count = CASE WHEN ${resetVideo}::boolean THEN 0 ELSE COALESCE(video_gen_count, 0) END,
            stale_video_job = COALESCE(pending_video_job, stale_video_job),
            pending_video_job = NULL, pending_video_at = NULL,
            skill_clips = ${SKILL_LOOK_RESET}::jsonb,
            skill_gen_count = CASE WHEN ${resetSkill}::boolean THEN 0 ELSE GREATEST(COALESCE(skill_gen_count, 0) - COALESCE(pending_skill_n, 0), 0) END,
            pending_skill_job = NULL, pending_skill_at = NULL, pending_skill_n = 0, pending_skill_list = NULL,
            updated_at = now()
            WHERE id = ${existing.id} AND owner_id = ${userId}::uuid`;
          // §3 UGC fail-closed：换新形象图也送审；登记 pending(默认隐藏)，回调 pass 后公开展示才放行。
          await moderatePublicImage({ petId: existing.id, ownerId: userId, blobUrl: newImg, assetType: 'generated_image', openid: auth.openid, req });
          // 🔴 2026-09-19 create-1：回【刚改的这一只】。原来是 getPetByOwner(userId)＝按建档时间最早的第一只，
          //   多宠家庭给第二只重画后，前端拿到第一只的 id → 落到第一只的主页、「再认识 TA 一下」补的资料
          //   （连物种）也写进了第一只。部署后 1.2.2 / 1.2.3 老前端不用发版也跟着好。
          const updated = await getPetById(existing.id);
          // videoQuotaReset/videoQuotaGuard 是给排查用的事实字段，不是给用户看的文案（前端忽略未知字段无影响）。
          return json(res, 200, { pet: updated, created: false, updated: true, videoQuotaReset: resetVideo, videoQuotaGuard: resetGuard });
        }
        return json(res, 200, { pet: existing, created: false });
      }

      // 新建一只：用户的第一只，或 createNew=显式再养一只（多宠物入口）。
      // 安全护栏：每个用户最多养 MAX_PETS 只，防异常批量刷（出图额度已间接约束自带形象的只数；此处兜底默认头像的情况）。可调。
      const MAX_PETS = 12;
      if (ownPets.length >= MAX_PETS) {
        return json(res, 200, { error: `最多养 ${MAX_PETS} 只宠物哦`, code: 'pet_limit' });
      }

      // 🔴 入场券（2026-10-07 · lib/entry-ticket.js，规则只写在那边）：只闸「新建」，上面的「重新画一版」不闸。
      //   开关没开 → entry.allowed=true、via='off'，下面一切和以前一模一样。
      //   带了 entryTagId（扫空白牌进来的）→ 不管开关开没开，都走「建档＋绑这块牌」一步完成（下面 INSERT 那里）。
      //   回 200 + {error, code}，不回 4xx：非 2xx 会让候选页进「没保存上 · 再试一次」死循环（同 pet_limit 的口径）。
      const entryTagId = typeof body.entryTagId === 'string' ? body.entryTagId.trim().slice(0, 64) : '';
      const entry = await entryCredential({ userId, openid: auth.openid });
      if (!entry.allowed && !entryTagId) return json(res, 200, ENTRY_REQUIRED);

      const petId = body.id || `pet_${nanoid(10)}`;
      const persona = personaFromBody(body);
      const p0 = body.persona || {};
      const profile = cleanProfile(body.profile) || {};
      // 🔴 §3 UGC 内容安全（2026-08-07 补漏 P2-25）：本处此前只检 4 个字段，而 bio(灵魂小传)/breed/color/
      //   personaTagline 以及 profile.lost.* / profile.boarding.* 是零检测直接落库的——bio 是【公开名片】上
      //   最显眼的一段自由文本，lost.* 对任何扫码者公开、boarding.* 对拿到链接的照顾者公开。
      //   建卡漏检、改卡(api/pets/[petId].js PATCH)检得齐，等于「建的时候塞违规内容」就能整套绕开。
      //   口径与 PATCH 一致：只检真实传了的用户输入（undefined/空串跳过，省 msgSecCheck 频次）。
      const createTexts = [
        // 不含 signatureMove：POST 压根不落这个字段（只有 PATCH 存），检了只会平白多一次误拦风险。
        body.name, body.declaration || p0.manifesto,
        body.bio, body.breed, body.color,
        p0.name || body.personaName, p0.tagline || body.personaTagline,
        ...(Array.isArray(p0.tags) ? p0.tags : []),
        ...(profile.lost ? [profile.lost.note, profile.lost.phone, profile.lost.wechat] : []),
        ...(profile.boarding ? Object.values(profile.boarding).filter((v) => typeof v === 'string') : []),
        ...(profile.along ? [profile.along.meet, profile.along.love] : []), // 同 PATCH（2026-09-23）
      ].filter((t) => typeof t === 'string' && t.trim());
      if (createTexts.length) {
        const sec = await checkTexts(createTexts, { openid: auth.openid, scene: 1, req });
        // 文案与 PATCH 统一：只说「含违规信息」，不暴露检测机制。
        // reason / failClosed 必须带出去：checkText 对「检测服务不通/被微信限频」返回的也是 pass:false
        //   (reason:'sec_error', failClosed:true)，前端若分不清这两种，会把服务抖动的用户也请去改名字，
        //   而他的名字根本没问题、改成什么都存不上。candidate.js 靠这两个字段决定「请他改名」还是「请他重试」。
        if (!sec.pass) return json(res, 422, { error: '内容含违规信息，请修改后再试', code: 'content_blocked', reason: sec.reason || '', failClosed: !!sec.failClosed });
      }
      const userImage = body.imageUrl || body.avatar || null; // 用户自带形象图(AI生成/上传)；默认头像不送审
      const imageUrl = userImage || getDefaultAvatarUrl() || null;
      const defaultVideos = body.videos || {};
      const defaultFallback = body.videoFallback || {};

      // 扫空白牌建档：建这一只 ＋ 把牌绑给它，一条 CTE 一起成或一起不成（本仓没有事务）。
      //   t 段 FOR UPDATE 先锁住这块牌：两个人同时拿同一块牌建档，第二个会等第一个写完，
      //   再按新版本重判 status='unbound' → 判不过 → t 为空 → 一只宠物都不插（不会留下没牌的「孤儿」宠物）。
      //   🔴 同一条语句里各段看的是同一个快照，所以绑牌那段直接 JOIN 插入段的 RETURNING，别再去 pets 里查刚插的那行。
      //   参数都写明类型：INSERT … SELECT 里的参数不像 VALUES 那样能从列上推出类型。
      let tagBound = false;
      let tagResult = '';
      if (entryTagId) {
        const { rows: made } = await sql`
          WITH t AS (
            SELECT tag_id FROM pet_tags
            WHERE tag_id = ${entryTagId} AND status = 'unbound'
              AND (last_owner_id IS NULL OR last_owner_id = ${userId}::uuid)
              -- 入场券开着、他又没有别的凭据时：一块牌只能建一次档（排 bug 3-5 · 解绑再拿它建第二只不行）
              AND (entry_used_at IS NULL OR ${entry.allowed}::boolean)
            FOR UPDATE
          ), ins AS (
            INSERT INTO pets (
              id, owner_id, name, species, age, breed, color, mood, mood_emoji,
              persona_type, persona_name, persona_emoji, persona_tagline, persona_match,
              persona_stars, tags, declaration, bio, profile, image_url, videos, video_fallback, scene, status
            )
            SELECT
              ${petId}::text, ${userId}::uuid, ${body.name || '咪咪'}::text, ${body.species || 'cat'}::text,
              ${body.age || ''}::text, ${body.breed || ''}::text, ${body.color || ''}::text,
              ${body.mood || '开心'}::text, ${body.moodEmoji || '😊'}::text,
              ${persona.personaType}::text, ${persona.personaName}::text, ${persona.personaEmoji}::text,
              ${persona.personaTagline}::text, ${persona.personaMatch}::text, ${persona.personaStars}::int,
              ${JSON.stringify(persona.tags)}::jsonb, ${persona.declaration}::text, ${body.bio || ''}::text,
              ${JSON.stringify(profile)}::jsonb, ${imageUrl}::text,
              ${JSON.stringify(body.videos || defaultVideos)}::jsonb,
              ${JSON.stringify(body.videoFallback || defaultFallback)}::jsonb,
              ${body.scene || null}::text, 'ready'
            FROM t
            RETURNING id
          ), b AS (
            UPDATE pet_tags g
            SET pet_id = ins.id, owner_id = ${userId}::uuid, status = 'bound', bound_at = now(), unbound_at = NULL,
                entry_used_at = COALESCE(g.entry_used_at, now())
            FROM ins
            WHERE g.tag_id = ${entryTagId}
            RETURNING g.tag_id
          )
          SELECT (SELECT id FROM ins) AS pet_id, (SELECT tag_id FROM b) AS tag_id
        `;
        tagBound = !!(made[0] && made[0].pet_id && made[0].tag_id);
        // 扫空白牌建档＝绑上了 → 挂牌送的那份记给这只（牌、宠物都没领过才送 · 排 bug 3-5）
        if (tagBound) { try { await claimTagGift(entryTagId, made[0].pet_id); } catch (e) { /* 记不上不影响建档 */ } }
        if (!tagBound) {
          //   第一次请求其实建好也绑好了，只是回包没送到，他点「再试一次」——候选页新建不带 id、每次都是新 petId，
          //   牌已经 bound 了，CTE 一只都不插。这时绝不能说「这块牌已经有主人了」（主人就是他），
          //   10 分钟内绑上的就当这一次的结果，原样把那只回给他（和正常建好同一个形状），库里还是只有一只。
          const { rows: mine } = await sql`
            SELECT g.pet_id, (g.bound_at > now() - interval '10 minutes') AS recent
            FROM pet_tags g JOIN pets p ON p.id = g.pet_id
            WHERE g.tag_id = ${entryTagId} AND g.status = 'bound'
              AND g.owner_id = ${userId}::uuid AND p.owner_id = ${userId}::uuid
            LIMIT 1
          `;
          if (mine[0] && mine[0].recent) {
            const { rows: tok } = await sql`SELECT token FROM nfc_tokens WHERE pet_id = ${mine[0].pet_id} ORDER BY created_at ASC LIMIT 1`;
            return json(res, 201, {
              pet: await getPetById(mine[0].pet_id),
              nfcToken: (tok[0] && tok[0].token) || null,
              created: true, tagBound: true, tagResult: 'already_mine',
            });
          }
          // 早就绑在他家另一只身上的牌：说清楚是他自己的，别说「有主人了」。
          if (mine[0] && !entry.allowed) {
            return json(res, 200, { error: '这块牌已经挂在你家宝贝身上啦', code: 'tag_mine', petId: mine[0].pet_id });
          }
          // 牌被别人先绑走了 / 不是出厂新牌也不是他上次解绑的。没别的凭据 → 说清楚；有（老用户 / 开关没开）→ 照常建，只是不绑。
          if (!entry.allowed) return json(res, 200, TAG_TAKEN);
          tagResult = mine[0] ? 'tag_mine' : 'tag_taken';
        }
      }

      if (!tagBound) await sql`
        INSERT INTO pets (
          id, owner_id, name, species, age, breed, color, mood, mood_emoji,
          persona_type, persona_name, persona_emoji, persona_tagline, persona_match,
          persona_stars, tags, declaration, bio, profile, image_url, videos, video_fallback, scene, status
        ) VALUES (
          ${petId},
          ${userId}::uuid,
          ${body.name || '咪咪'},
          ${body.species || 'cat'},
          ${body.age || ''},
          ${body.breed || ''},
          ${body.color || ''},
          ${body.mood || '开心'},
          ${body.moodEmoji || '😊'},
          ${persona.personaType},
          ${persona.personaName},
          ${persona.personaEmoji},
          ${persona.personaTagline},
          ${persona.personaMatch},
          ${persona.personaStars},
          ${JSON.stringify(persona.tags)},
          ${persona.declaration},
          ${body.bio || ''},
          ${JSON.stringify(profile)}::jsonb,
          ${imageUrl},
          ${JSON.stringify(body.videos || defaultVideos)},
          ${JSON.stringify(body.videoFallback || defaultFallback)},
          ${body.scene || null},
          'ready'
        )
      `;

      const nfcToken = body.nfcToken || `${petId.slice(-8)}-${nanoid(6)}`;
      await sql`
        INSERT INTO nfc_tokens (token, pet_id, owner_id, status, token_type)
        VALUES (${nfcToken}, ${petId}, ${userId}::uuid, 'active', 'pet_tag')
        ON CONFLICT (token) DO NOTHING
      `;

      // §3 UGC fail-closed：用户自带形象图送内容安全；登记 pending(默认隐藏)，回调 pass 才公开展示。
      if (userImage) {
        await moderatePublicImage({ petId, ownerId: userId, blobUrl: userImage, assetType: 'generated_image', openid: auth.openid, req });
      }

      // 他的第一只建好了 → 邀请他进来的那位这时才扣名额、才算「带进来一位」（排 bug 2-6 · lib/invite-settle.js）。best-effort。
      if (!ownPets.length) { try { await settleInviteOnFirstPet(userId); } catch (e) { /* 记不上不影响建档 */ } }
      const { rows } = await sql`SELECT * FROM pets WHERE id = ${petId} LIMIT 1`;
      return json(res, 201, {
        // 扫牌建档的那只要带上「绑着牌」（getPetById 会顺手查 tag_bound → animUnlocked），前端好直接露「让 TA 动起来」。
        pet: tagBound ? await getPetById(petId) : rowToPet(rows[0]),
        nfcToken,
        created: true,
        // 只在带了 entryTagId 时才有：tagBound=true 建好也绑好了；tagResult='tag_taken' 建好了但这块牌没绑上（被人先绑走了）。
        ...(entryTagId ? { tagBound, tagResult } : {}),
      });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    return error(res, e);
  }
}
