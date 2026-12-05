import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { getMediaCatalog } from '../../lib/pet-media.js';
import storage from '../../lib/storage/provider.js';
import { registerAndCheck } from '../../lib/moderation.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { privateMediaUrl, verifyPrivateMediaToken, mimeForKey } from '../../lib/private-media.js';
import { petRole, FAMILY } from '../../lib/pet-access.js';
import { SKILL_LOOK_RESET, skillResetAllowed } from '../../lib/skill-anim.js';

const IMAGE_TYPES = new Set(['avatar', 'original_photo', 'generated_image']);
const VIDEO_ACTIONS = new Set(['idle', 'nuzzle', 'bounce', 'tilt', 'signature']);

function parseDataUrl(dataUrl) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mime: match[1], buffer: Buffer.from(match[2], 'base64') };
}

function extForMime(mime) {
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('quicktime') || mime.includes('mov')) return 'mov';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('mp4')) return 'mp4';
  return 'jpg';
}

function isVideoMime(mime) {
  return mime.startsWith('video/');
}

function isVideoAssetType(assetType) {
  return assetType.endsWith('_video')
    || assetType.startsWith('video_')
    || VIDEO_ACTIONS.has(assetType);
}

function videoActionFromAssetType(assetType) {
  if (VIDEO_ACTIONS.has(assetType)) return assetType;
  if (assetType.endsWith('_video')) return assetType.replace(/_video$/, '');
  if (assetType.startsWith('video_')) return assetType.replace(/^video_/, '');
  return 'idle';
}

async function mergePetVideoFields(petId, action, url, mime) {
  const pet = await getPetById(petId);
  if (!pet) return;
  const videos = { ...(pet.videos || {}) };
  const videoFallback = { ...(pet.videoFallback || {}) };
  const isMov = mime.includes('quicktime') || mime.includes('mov');
  if (isMov) videoFallback[action] = url;
  else videos[action] = url;
  await sql`
    UPDATE pets SET
      videos = ${JSON.stringify(videos)}::jsonb,
      video_fallback = ${JSON.stringify(videoFallback)}::jsonb,
      updated_at = now()
    WHERE id = ${petId}
  `;
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (req.method === 'GET') {
    // 私图代理鉴权流式(?p=key&e=exp&s=sig)：校验我们自己签的短时 token → storage.get 读私有对象 → 流式返回。
    //   给私密日记照片的 <image> 用(不依赖 COS 预签名)。不碰 DB、不需登录(HMAC token 即授权)。
    if (req.query && req.query.p) {
      const key = verifyPrivateMediaToken(req.query);
      if (!key) { res.statusCode = 403; return res.end('forbidden'); }
      try {
        const buf = await storage.get(key);
        if (!buf) { res.statusCode = 404; return res.end('not found'); }
        res.statusCode = 200;
        res.setHeader('Content-Type', mimeForKey(key));
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('Access-Control-Allow-Origin', '*');
        return res.end(buf);
      } catch (e) { res.statusCode = 500; return res.end('read error'); }
    }
    const catalog = getMediaCatalog();
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return json(res, 200, catalog);
  }

  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const petId = (body.petId || '').trim();
    const dataUrl = body.dataUrl || body.avatar || body.videoDataUrl || '';
    const assetType = body.assetType || 'original_photo';

    if (!petId || !dataUrl) {
      return json(res, 400, { error: 'petId and dataUrl required' });
    }
    if (dataUrl.length > 25_000_000) {
      return json(res, 413, { error: 'File too large; compress before upload' });
    }

    const pet = await getPetById(petId);
    if (!pet) return json(res, 404, { error: 'Pet not found' });
    // 家人一起养（2026-09-30 · 2c）：家人只能传私密照片（diary_photo 那一类，给便便记录用），
    //   换形象 / 公开图 / 主页背景 / 视频一律只有主人——那些要么对外、要么花主人的额度。
    //   排 bug 4-8 / 5-11（2026-10-13）：家人带照片发「家人可见」日常一律失败（Forbidden）——日常配图是 post_image。
    //   放这一种：照常公开前缀 + 送内容安全；发出去只能是「家人」档（发帖接口管：一起养的那只只能家人档）。
    //   换形象（avatar / original_photo / generated_image）、主页背景、视频照旧只有主人。
    const role = await petRole(pet, auth.userId);
    if (!role || (role === FAMILY && assetType !== 'diary_photo' && assetType !== 'post_image')) {
      const err = new Error('Forbidden');
      err.status = 403;
      throw err;
    }

    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return json(res, 400, { error: 'Invalid dataUrl' });

    const { mime, buffer } = parsed;
    const ext = extForMime(mime);
    const video = isVideoMime(mime) || isVideoAssetType(assetType);
    if (video && role === FAMILY) return json(res, 403, { error: 'Forbidden' });
    // isAvatarImage = 公开图且【是宠物的「脸」】(avatar/original_photo/generated_image) → 会更新 pets.image_url。
    // post_image = 公开动态配图(真实照片社交)：同样公开 + 送内容安全，但【绝不改宠物头像】(头像仍是 AI 形象)。
    // home_bg   = 主人自定义的宠物首页/名片背景图：也公开(访客名片同背景) + 送内容安全，但【绝不改宠物头像】。
    //   背景图存哪由前端 PATCH 写进 pets.scene(存公网 url)；这里只负责传图 + 触发审核；
    //   若审核不过，回调 api/wechat/sec-callback.js 会把该图从对应宠物的 scene 回退成默认(杜绝违规背景对外)。
    const isAvatarImage = IMAGE_TYPES.has(assetType) || assetType === 'avatar';
    const isPublic = isAvatarImage || assetType === 'post_image' || assetType === 'home_bg';
    // 非视频、非公开图(如日记真实照片 diary_photo) = 私域：落 /private/ 前缀 + 私有 ACL，库存 key、展示走签名 URL。
    const isPrivateImg = !video && !isPublic;
    const prefix = isPrivateImg ? `pets/${petId}/private`
      : (isPublic || !video ? `pets/${petId}` : `pets/${petId}/videos`);
    //   为什么必须抠：舞台上 AI 那张是透明的，用户传的照片是不透明矩形，直接放上去就是
    //   一块方的贴在渐变背景上，跟旁边完全不是一个观感。
    //   只对 generated_image 生效（＝「换成 TA 的样子」这条路）。avatar/original_photo 是圆头像与
    //   原始照片，本来就该保持原样，不抠。
    //   ⚠️ 不会重复抠：AI 出图走的是 lib/genai/persist.js 的 persistAndMatte + storage.put 直接落库，
    //      根本不经过本接口（2026-08-10 全仓核对：前端此前没有任何地方用 generated_image 上传）。
    //   ⚠️ 全程 fail-open：抠图服务没配 / 抠失败 / 抠出来不是 AI 结果，一律退回原图存下去，
    //      绝不能因为抠不动就让用户换不了形象。
    let outBuf = buffer, outMime = mime, outExt = ext, matted = false;
    if (assetType === 'generated_image' && process.env.IMAGE_REMBG_URL) {
      try {
        const m = await import('../../lib/image-matte.js');
        const cut = await m.matteCharacterImage(buffer);
        const tag = (cut && cut.matte) || '';
        // 只接受 AI 抠图结果：色键/漫填那几种是给蓝幕用的，拿来抠真实照片会把宠物啃掉
        const clean = cut && cut.buffer && cut.buffer.length && !/chroma|flood|hsv/i.test(tag);
        // 主结果被拒时退用 alt=纯 AI 抠图结果，别一路掉到白底方块（三条抠图路同规则：
        //   本文件 / lib/genai/persist.js / lib/genai/rematte.js，改一处必须改三处，否则产物会分叉）
        const pick = clean ? cut.buffer : (cut && cut.alt && cut.alt.length ? cut.alt : null);
        if (pick) {
          outBuf = await m.tightSquareCharacter(pick);
          outMime = 'image/png'; outExt = 'png'; matted = true;
          console.log('[media/upload] 用户自传形象已抠图 →', clean ? tag : `${cut.altMatte || 'rembg'}(边缘不足,用纯AI版)`);
        } else if (tag) {
          console.error('[media/upload] ⚠️ 抠图非 AI 结果(', tag, ')，存原图（用户会看到方块底）');
        }
      } catch (e) {
        console.error('[media/upload] ⚠️ 抠图失败，存原图:', (e && e.message) || e);
      }
    }
    // 存储键带 -a/-raw 标记：以后从 URL 一眼看出这张抠没抠成，不用翻日志（沿用 persist.js 的约定）
    const blobPath = `${prefix}/${assetType}-${Date.now()}${assetType === 'generated_image' ? (matted ? '-a' : '-raw') : ''}.${outExt}`;

    // 走存储抽象（境内 STORAGE_PROVIDER=cos → 腾讯云 COS；不再直连 Vercel Blob 海外）
    const blob = await storage.put(blobPath, outBuf, { contentType: outMime, private: isPrivateImg });
    // 私域图：入库存 key(不存公网直链=杜绝拿 URL 直接打开)，返回临时签名 URL 给前端展示；公开图维持公网 url。
    const storedUrl = isPrivateImg ? blobPath : blob.url;
    // 私域图 displayUrl = 后端代理短时 URL(同步·不依赖 COS 预签名·绝不阻塞/hang——旧版 await signedUrl 在
    //   云托管临时令牌下会签不出甚至卡住、拖垮上传把照片丢掉)；公开图维持公网 url。前端仍优先用 key 落库。
    const displayUrl = isPrivateImg ? privateMediaUrl(blobPath) : blob.url;

    // §3 UGC 内容安全（2026-08-04 提审整改）：**所有图片**（公开图 + 私密日记照）一律送微信检测，
    //   并把行 id 当 checkId 回给前端 → 前端凭它轮询 GET /api/media/check，判定违规就当场提示用户、
    //   不让这张图发出去（微信审核 3.2 要求「任意发布场景生效」+「提示用户内容含违规信息」）。
    //   此前只有公开图送检、私域图完全不检，且是 fire-and-forget 拿不到结果 → 用户端毫无感知 = 被驳回的根因。
    //   私域图存的是 COS key、没有公网直链 → 给微信抓取用后端代理短时 URL(privateMediaUrl)。
    //   视频不检（media_check_async 只支持图片/音频）。
    const moderate = !video;
    let checkId = '';
    let checkStatus = 'skip';
    let checkReason = '';
    if (moderate) {
      const r = await registerAndCheck({
        petId,
        ownerId: auth.userId,
        assetType,
        blobUrl: storedUrl,
        checkUrl: isPrivateImg ? privateMediaUrl(blobPath) : blob.url,
        isPublic,
        openid: auth.openid,
        req,
      });
      checkId = r.checkId || '';
      checkStatus = r.status;
      checkReason = r.reason || '';
    } else {
      await sql`
        INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
        VALUES (${petId}, ${auth.userId}::uuid, ${assetType}, ${storedUrl}, true, NULL)
      `;
    }

    if (video) {
      const action = videoActionFromAssetType(assetType);
      await mergePetVideoFields(petId, action, blob.url, mime);
    } else if (isAvatarImage) {
      // 只有「脸」类公开图更新头像；post_image(动态配图)不动头像。
      // 🔴 2026-09-19 M-LOOK-VIDEO（petroom-3）：换了脸，旧的会动版要在同一条 UPDATE 里一起清掉——
      //   原来这里只改 image_url：宠物房「用我自己的图」传完提示「换好啦」，舞台上还是旧那只在动
      //   （底图用的是旧首帧 idle_poster），朋友那边也照旧放旧的；确认框却明明说「会动的效果都会被替换掉」。
      //   口径和 PATCH 换图（api/pets/[petId].js clearVideo）一致：只清会动版，次数不动。
      //   还在做的那一单也一并作废（记进 stale_video_job 再清 pending_video_job），不然它做好后兜底落库
      //   （lib/petvideo-jobs.js settleSucceededJob「idle_webp 为空就写」）会把旧样子补写到新图上；
      //   前端还在轮询它的，/api/genai/task 见到 stale_video_job 回「失败」。名额不另退（那一单的活照样花了钱）。
      // 本领动作片也一起作废、额度按规矩重给（排 bug 1-3 · 规矩见 lib/skill-anim.js SKILL_LOOK_RESET）
      const resetSkill = await skillResetAllowed(petId);
      await sql`
        UPDATE pets SET image_url = ${blob.url},
          idle_webp = NULL, idle_gif = NULL, idle_poster = NULL,
          stale_video_job = COALESCE(pending_video_job, stale_video_job),
          pending_video_job = NULL, pending_video_at = NULL,
          skill_clips = ${SKILL_LOOK_RESET}::jsonb,
          skill_gen_count = CASE WHEN ${resetSkill}::boolean THEN 0 ELSE GREATEST(COALESCE(skill_gen_count, 0) - COALESCE(pending_skill_n, 0), 0) END,
          pending_skill_job = NULL, pending_skill_at = NULL, pending_skill_n = 0, pending_skill_list = NULL,
          updated_at = now() WHERE id = ${petId}
      `;
    }

    // 🔑 必须回传 key(=storedUrl：私域图为 COS key/blobPath，公开图为公网 url)。
    //   私域日记照片：前端优先用 key 落库(见 post-new uploadDiaryPhotos 的 r.key||r.url)。
    //   之前只回 url、私域图的 url=签名 URL，一旦签名在云托管临时令牌下签不出(返回空)，前端拿到空串→照片被过滤→
    //   整条私密动态只存了文字、照片丢了(用户端表现=时间轴卡片显便签占位、没照片)。回传 key 后即便签名失败，
    //   key 也一定落库，展示由 GET /api/logs 再签一次兜底。(修 2026-07-07 私密照片不显示 root cause)
    return json(res, 200, {
      url: displayUrl,
      key: storedUrl,
      private: isPrivateImg,
      assetType,
      action: video ? videoActionFromAssetType(assetType) : null,
      // 内容安全：checkId=凭它轮询 /api/media/check；checkStatus='skip' 表示这张不用等（检测没能触发）。
      checkId,
      checkStatus,
      // 没检上时的原因码(不含任何令牌)：没有容器日志权限时靠它判断是缺令牌还是接口报错。
      checkReason,
    });
  } catch (e) {
    return error(res, e);
  }
}
