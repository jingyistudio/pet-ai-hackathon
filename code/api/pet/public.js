// GET /api/pet/public?petId=<id>  或  ?nfcToken=<token>
// 公开名片（访客/NFC 打开，无需登录）。返回 visitor 页消费的字段形状。
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { getPetById, getNfcToken } from '../../lib/pets.js';
import { getOwnerContact } from '../../lib/owner.js';
import { resolveContactExposure } from '../../lib/pet-contact.js';
import { resolveTag } from '../../lib/pet-tag.js';
import { noteServerTagScan } from '../../lib/tag-scan-echo.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { getCardPhotos } from '../../lib/social.js';
import { sql } from '../../lib/db.js';
import { ensureSocial, socialSlimOn } from '../../lib/social.js';
import { canonicalOfficialPetId, isOfficialPetId } from '../../lib/official-pets.js';
import { corsPreflight, json, error } from '../../lib/http.js';
import { isAdminRequest } from '../../lib/admin-auth.js';
import { publicAgeText } from '../../lib/pet-age.js';
import { cleanSkills } from '../../lib/pet-skills.js';
import { publicAlong } from '../../lib/pet-along.js';
import { shopNameForPet } from '../../lib/tag-shop.js';

// 装修块的 photo 类型只存 postId，这里按「该宠物自己的帖 + 图过内容安全审核」白名单解析成真实图 URL——
//   绝不直接信任前端传来的图片地址，杜绝装修区变成绕过内容安全审核的第二条曝光通道。
//   ⚠️ 名片照与「社交广场是否开放」解耦(getCardPhotos)：只认「图是否过审」，不受 visibility private 广场门影响——
//      主人明确摆上公开名片的照片=有意公开，过审即对打开名片的朋友显示；未过审仍 fail-closed(块悄悄消失)。
async function resolveHomeLayout(pet) {
  const layout = Array.isArray(pet.homeLayout) ? pet.homeLayout : [];
  if (!layout.length) return [];
  const postIds = layout.filter((b) => b && b.type === 'photo' && b.postId).map((b) => b.postId);
  const photoById = postIds.length ? await getCardPhotos(pet.id, postIds) : {};
  return layout
    .map((b) => {
      if (!b || !b.id || !b.type) return null;
      if (b.type === 'photo') {
        const photo = photoById[b.postId];
        const img = photo && photo.img;
        if (!img) return null; // 帖子已下架/未过审/不属于该宠物 → 这个块悄悄消失，不露旧图/不报错（fail-closed）
        return { id: b.id, type: 'photo', size: b.size || 's11', img };
      }
      // link(社交主页链接)：内容存在块自己身上(建/改时已过 msgSecCheck)，没有白名单顾虑，原样透传给访客。
      if (b.type === 'link') {
        if (!b.value) return null; // 还没填账号/网址 → 悄悄消失，不给访客看半成品
        return { id: b.id, type: 'link', size: b.size || 's11', platform: b.platform || '', label: b.label || '', value: b.value };
      }
      return { id: b.id, type: b.type, size: b.size || 's11' };
    })
    .filter(Boolean);
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  try {
    await ensureReady();
    await ensureSocial();
    const petId = canonicalOfficialPetId(req.query?.petId);
    const nfcToken = (req.query?.nfcToken || '').trim();
    // 防丢牌（金属/硅胶牌）的 tag_id。⚠️ 跟 nfcToken 是**两套互不相通的凭据**：
    //   nfcToken → nfc_tokens 表（主人自己买的 NFC 分享卡）；tagId → pet_tags 表（在卖的那块防丢牌）。
    //   两条都算「手里真拿着牌」，所以都要认；见 api/tag/index.js 头部的凭据隔离说明。
    const tagId = (req.query?.tag || '').trim();
    // 「这个人手里真有那块牌」——只有凭据查库验过才置 true，见下方联系方式门控注释。
    let viaTag = false;
    // 其中「防丢牌 tag 查库验过」这一种（不含 nfcToken 那套分享卡）——下面据此补记「有人扫了 TA」。
    let viaPetTag = false;

    let pet = null;
    if (petId) {
      pet = await getPetById(petId);
    } else if (nfcToken) {
      const tok = await getNfcToken(nfcToken);
      if (tok) { pet = await getPetById(tok.pet_id); viaTag = true; }
    }
    if (!pet) return json(res, 404, { error: 'Pet not found' });

    // 防丢牌凭据校验（放在拿到 pet 之后，因为必须核对「这块牌绑的就是这一只」）。
    // 🔴 不核对归属 = 任何人拿自己那块牌，就能把 petId 换成别人的宠物去读人家的手机号。
    //    校验失败一律静默按「没拿牌」处理：不报错、不提示，免得把这个接口变成一台
    //    "帮你判断这串 tag 是真是假 / 绑在谁身上" 的探测器。
    if (tagId && !viaTag) {
      try {
        await assertRateLimit({ scope: 'tag_contact', subject: tagId, limit: 30, windowSeconds: 60 });
        const t = await resolveTag(tagId, null);
        if (t && t.state === 'bound' && t.petId && String(t.petId) === String(pet.id)) { viaTag = true; viaPetTag = true; }
      } catch (e) { /* 限流/查询失败 → 按没拿牌处理，主页照常显示 */ }
    }
    // 商家预置、还没被主人领走的宠物不是公开名片：在领取前对外一律当作不存在
    // （否则卡还在店里时，任何人扫一下就能看到它的资料）。T-HANDOFF。
    if (pet.status === 'provisioned') return json(res, 404, { error: 'Pet not found' });

    //   朋友打开主页能看到「来自 ××」——犬舍的名字跟着每一次分享走，这是他们肯进货的理由之一。
    //   店名是录入台建档时存的（pets.provision.merchant.name，领走时这一列原样保留）。
    //   🔴 只取店名这一个字段：provision 里还有商家联系方式、录入人尾号、商家原图、出图记录，一样都不许顺出去。
    //   🔴 前端只写「来自 ××」、不加「合作」「认证」「官方」这类背书词——资质（营业执照含活体销售 +
    //      动物防疫条件合格证）拿到之前不许出现带背书的说法（B2B_QRCODE_PARTNERSHIP_PLAN §8.2）。
    //   门店买断的牌（2026-11-17 · lib/tag-shop.js）：宝贝自己有店名 → 用自己的，不多查；
    //   才去查「这只现在绑着的、标了店的牌」里最早绑的那块。解绑后自然查不到。总开关 TAG_SHOP_FROM=0 时不查牌。
    let fromName = '';
    try {
      const { rows: fr } = await sql`SELECT provision->'merchant'->>'name' AS n, COALESCE(provision ? 'fromHidden', false) AS h FROM pets WHERE id = ${pet.id} LIMIT 1`;
      fromName = String((fr[0] && fr[0].n) || '').trim().slice(0, 20);
      if (!fromName && !(fr[0] && fr[0].h)) fromName = await shopNameForPet(pet.id);
    } catch (e) { fromName = ''; }

    const auth = await optionalAuth(req);
    const viewerId = auth && auth.userId;
    // 有人扫了防丢牌 → 告诉主人（2026-11-11 · 碰芯片 / 相机扫码的落地页改成直接跳访客页，不再经过领取页的 GET /api/tag）：
    //   牌查库验过绑的就是这一只（viaPetTag）、看的人登录了 → 记一次。不是主人、一天只提醒一次都在 noteServerTagScan 里判。
    //   老路线（领取页 → 访客页）GET /api/tag 已经记过：带 120 秒「同一次扫牌」窗口，这里不重复记、不重复提醒。
    //   不等它（先回包）；它自己吞错。藏起来的宠物照样记（跟 GET /api/tag 一样，那边不看藏没藏）。
    if (viaPetTag && viewerId) noteServerTagScan({ petId: pet.id, viewerId, tagId, req, sameScanWindowSec: 120 }).catch(() => {});
    //   不告诉对方「被藏了」）；主人自己照常看得到（他的东西一样不删）；管理员也看得到，才能在这页点「恢复展示」。
    const viewerIsAdmin = isAdminRequest(req);
    if (pet.hiddenAt && pet.ownerId !== viewerId && !viewerIsAdmin) {
      //   现在：手里真拿着这块牌（viaTag 查库验过）、或者主人开着走丢求助 → 只回「联系主人」那一块——
      //   名字给（捡到的人要知道是谁家的），照片、简介、性格、日常、本领一样都不给；其它人照旧当它不存在。
      //   字段名和平时一样、值都是空的：老版本朋友主页按老样子渲染，不会因为少字段报错。
      const lostRaw0 = (pet.profile && pet.profile.lost) || null;
      const oc = (viaTag && pet.ownerId) ? await getOwnerContact(pet.ownerId).catch(() => null) : null;
      const ex = resolveContactExposure({
        lost: lostRaw0, viaTag, ownerPhone: oc && oc.phone,
        hasChip: !!String((pet.profile && pet.profile.chipId) || '').trim(),
      });
      if (!ex.lost && !ex.tagContact) return json(res, 404, { error: 'Pet not found' });
      return json(res, 200, {
        id: pet.id, name: pet.name || '这位朋友', type: '', identity: { line: '' }, quote: '', bio: '',
        avatar: getDefaultAvatarUrl(), idleWebp: '', idleGif: '',
        persona: { type: '', name: '', emoji: '', tagline: '', match: '', tags: [] },
        skills: [], skillClips: null, along: { rows: {}, hidden: [] },
        stats: { collected: 0, followers: 0, following: 0 }, relationship: { isFollowing: false, canFollow: false },
        socialSlim: socialSlimOn(), official: false, fromName: '', isOwner: false, tagged: false, hidden: false, canModerate: false,
        today: { moodWord: '', mood: '', note: '' }, scene: null, homeBlocks: [], contactOnly: true,
        ...(ex.lost ? { lost: ex.lost } : {}),
        ...(ex.tagContact ? { tagContact: ex.tagContact } : {}),
      });
    }
    const { rows } = await sql`
      SELECT
        (SELECT count(*)::int FROM card_collections WHERE pet_id = ${pet.id}) AS collected,
        (SELECT count(*)::int FROM pet_follows WHERE pet_id = ${pet.id}) AS followers,
        (SELECT count(*)::int FROM pet_follows WHERE follower_id = ${pet.ownerId || null}::uuid) AS following,
        (SELECT count(*)::int FROM pet_follows WHERE pet_id = ${pet.id} AND follower_id = ${viewerId || null}::uuid) AS is_following
    `;
    const social = rows[0] || {};
    // §3 UGC fail-closed：访客名片是公开面——形象图未过内容安全(pending/未过/命中)则隐藏，回退默认头像。
    const approved = await isPublicImageApproved(pet.id, pet.imageUrlRaw);
    const avatar = approved ? (resolveStoredMediaUrl(pet.imageUrl) || getDefaultAvatarUrl()) : getDefaultAvatarUrl();
    // 自定义上传背景(scene 存公网 url)是公开面 → 同样过内容安全 gate：未过审则隐藏、回退默认(null)。
    //   预设场景 key(home/park/…)/纯色渐变('grad:')是内置安全资源，不 gate，原样返回。
    const sceneRaw = pet.scene || null;
    const sceneOut = (sceneRaw && /^https?:\/\//i.test(sceneRaw) && !(await isPublicImageApproved(pet.id, sceneRaw)))
      ? null : sceneRaw;
    const homeBlocks = await resolveHomeLayout(pet);

    // ── 外人能不能联系上主人 ──────────────────────────────────────────────
    //   判断本身全在 lib/pet-contact.js（纯函数、有安全用例兜着）；这里只负责把料备齐：
    //   viaTag = 这次请求带的 nfcToken 查库验过（真拿着牌），号码优先取【主人信息】——
    //   那是「填一次到处带」的唯一真相源，主人换号后交接卡和身份牌一起跟新。
    //   🔴 只在 viaTag 时才去查主人信息：常规分享链接根本不该碰这张表。
    const lostRaw = (pet.profile && pet.profile.lost) || null;
    const ownerContact = (viaTag && pet.ownerId) ? await getOwnerContact(pet.ownerId).catch(() => null) : null;
    const { lost, tagContact } = resolveContactExposure({
      lost: lostRaw,
      viaTag,
      ownerPhone: ownerContact && ownerContact.phone,
      hasChip: !!String((pet.profile && pet.profile.chipId) || '').trim(),
    });

    return json(res, 200, {
      id: pet.id,
      name: pet.name || '这位朋友',
      type: [pet.personaType, pet.personaName].filter(Boolean).join(' · '),
      //   字段沿用 identity.line——小程序朋友主页早就从这里抠年龄（visitor.js _whoLine），后台一上，线上老版本也显示。
      identity: { line: publicAgeText(pet) },
      quote: pet.declaration || '',
      bio: pet.bio || '', // P0-4 灵魂小传：访客名片展示（主人手填或 AI 生成）
      avatar,
      // 会动名片：主人做过「会动版」→ 分享/访客名片也显示会动的 TA（不是静态图）。过内容安全 gate 才给；
      //   前端 pickAnim 按平台选 webp(iOS)/gif(安卓)，加载失败回退静态 avatar。没做会动版则为空、显示静态。
      idleWebp: approved ? (pet.idleWebp || '') : '',
      idleGif: approved ? (pet.idleGif || '') : '',
      // §7.3 名片人格卡：返回 emoji/tagline/match（库里本就有这几列），访客页可直接显示完整人格。
      persona: {
        type: pet.personaType || '', name: pet.personaName || '',
        emoji: pet.personaEmoji || '', tagline: pet.personaTagline || '',
        match: pet.personaMatch || '', tags: pet.tags || [],
      },
      //   主人自己挑、只会是清单里的词（lib/pet-skills.js cleanSkills）。没挑＝空数组。profile 另外只出下面 along 那五行。
      skills: cleanSkills(pet.profile && pet.profile.skills),
      //   目前只有 lib/pet-clips.js PRESET 里配过的那几只有（我们自己出片流水线做的素材，放在 media/ 下）。
      //   跟会动版同一道闸（approved）：形象没过公开审核的宠物，朋友那边连动作也不给。老版本小程序不认这个字段，照旧蹦一下。
      // 2026-10-04「会动按绑定解锁」：改用 getPetById 已过闸的 pet.skillClips（绑了牌 + 物种能做 + 切片在），
      //   不再在这里直连预置表——原来这行绕过了所有闸。形象没过审照旧一个都不给。
      skillClips: approved ? (pet.skillClips || null) : null,
      //   { rows: {meet/habit/fears/love/signature: 主人写的字}, hidden: [关掉的行] }——关掉的行连字都不出后台。
      //   只含这五行：照护卡上的电话、千万别喂、怎么安抚、用药、近况等一个字都不出（规则见 lib/pet-along.js）。
      along: publicAlong(pet),
      stats: {
        collected: social.collected || 0,
        followers: social.followers || 0,
        following: social.following || 0,
      },
      relationship: {
        isFollowing: !!social.is_following,
        canFollow: !!viewerId && (!pet.ownerId || pet.ownerId !== viewerId) && !socialSlimOn(), // 社交减法开着：不给关注
      },
      // 社交减法开没开（2026-10-11）：扫牌 / 点链接进来的路人多半没拉过 /api/me，访客页靠这一个字段藏「关注」那几处。
      socialSlim: socialSlimOn(),
      // 「官方伙伴」只认显式白名单，绝不用「没有主人」来推断——商家预置的宠物同样没有主人，
      // 用旧判据会把合作方还没卖出去的小狗标成官方伙伴。T-HANDOFF。
      official: isOfficialPetId(pet.id),
      // 犬舍署名（见上方取值处的说明）。不是犬舍交的＝空串，前端整行不渲染。
      fromName,
      isOwner: !!viewerId && pet.ownerId === viewerId,
      //   不带牌号、不带任何联系方式（联系方式照旧只走下面 lost / tagContact 两道门；scripts/test-public-tagged.mjs 守着）。
      tagged: pet.animUnlocked === true,
      // 访客页底部那颗「藏起这只 / 恢复展示」只给管理员（2026-09-14）；hidden 只有主人和管理员能看到这一页时才会是 true
      hidden: !!pet.hiddenAt,
      canModerate: viewerIsAdmin,
      // ⚠️ 不兜底成「开朗」（2026-08-08）：主人从没选过心情时，兜底会让朋友在名片上读到
      //    「今天 · 开朗」——一句主人没说过的话。空串＝前端那颗心情 chip 整个不出现。
      today: { moodWord: pet.mood || '', mood: '', note: '' },
      scene: sceneOut, // 主人选的空间场景 key 或自定义上传背景 url（后者未过审则已 gate 成 null）；访客名片按此渲染背景
      homeBlocks, // 主人装修的主页块(顺序/尺寸已定，photo 已解析成真实过审图 URL)
      ...(lost ? { lost } : {}),               // 走失开启且未过期才带整份联系方式；否则字段不存在
      ...(tagContact ? { tagContact } : {}),   // 只有拿着实体牌扫码的人才有；分享链接永远拿不到
    });
  } catch (e) {
    return error(res, e);
  }
}
