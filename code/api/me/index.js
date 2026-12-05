import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetsByOwner, getNfcTokensForPets, getPetById } from '../../lib/pets.js';
import { adminPresetClipsByName } from '../../lib/pet-clips.js';
import { filterUnlockedClips, canGenerateVideo, videoGenEnv } from '../../lib/pet-unlock.js';
import { entryCredential } from '../../lib/entry-ticket.js';
import { socialSlimOn } from '../../lib/social.js';
import { selfHealPetsInBackground } from '../../lib/genai/rematte.js';
import { getUserById } from '../../lib/users.js';
import { corsPreflight, json, error } from '../../lib/http.js';
import { generationQuotaFor, isQuotaAdmin } from '../../lib/quota.js';
import { reconcileOwnerPendingVideos } from '../../lib/petvideo-reconcile.js';
import { FREE_SKILL_CLIPS, animatableSkills, reconcileOwnerSkills } from '../../lib/skill-anim.js';
import { skillGenOpenFor, freeSkillClipsOf } from '../../lib/skill-gate.js';
import { clipUrlPair } from '../../lib/pet-clips.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { sql } from '../../lib/db.js';
import { countTodayByPet } from '../../lib/care-notes.js';
import { decryptToken, isTokenDigest } from '../../lib/secret-token.js';
import { familyFeature, memberPetIds, ownerPendingCount } from '../../lib/pet-members.js';
import { familyPetView } from '../../lib/pet-access.js';

// Infinity（dev 档）不能进 JSON → 用一个足够大的数表示「无限」，前端按 >= 此值视作不限。
const UNLIMITED = 9999;
const toJsonLimit = (n) => (Number.isFinite(n) ? n : UNLIMITED);

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });

  try {
    await ensureReady();
    const auth = await requireAuth(req);
    // 会动版兜底落库：用户重开 App 拉 /api/me 时，把【已完成但前端没接住(关 App 了)】的会动版结果补存回宠物。
    //   放在取宠物列表之前 → 下面 getPetsByOwner 读到的就是补存后的最新状态(进房直接显示会动的，不丢)。失败静默、不阻断。
    await reconcileOwnerPendingVideos(auth.userId);
    const rawPets = await getPetsByOwner(auth.userId);
    // 自愈：这一批里若有「抠图没抠成的白底图」(存储键 -raw)，后台悄悄补抠、写回 image_url。
    //   🔴 必须挂在这里：宠物主页(pages/pet)拿宠物走的是 /api/me，【不是】/api/pets——
    //   第一版只挂了 /api/pets，结果补抠一次都没被触发过，用户主页照旧是白方块
    //   教训：挂自愈钩子前先确认【用户真正走的是哪条路】，别照着"看起来该走哪条"挂。
    //   fire-and-forget，绝不拖慢这次响应——用户这次看到的还是白底，下次进来就是透明的。
    selfHealPetsInBackground(rawPets);
    const nfcByPet = await getNfcTokensForPets(rawPets.map((p) => p.id));
    //   🔴 为什么挂在这里、不挂在 rowToPet：rowToPet 拿不到调用者是谁，而这条路要求【调用方是管理员】。
    //      限定管理员之后，名字重了也不会串到别人身上。
    //   ⚠️ 主人自己生成过会动版就用他自己的，预置的只在【还没有】时顶上。
    const isAdmin = isQuotaAdmin(auth.openid);
    const pets = rawPets.map((p) => {
      const base = { ...p, nfcToken: nfcByPet[p.id] || null };
      // 2026-10-04「会动按绑定解锁」：这条按名字的兜底也要过同一道闸（绑了牌 + 物种能做），否则管理员这边会漏出锁着的动作。
      //   以前 p.skillClips 一有就整条不走预置，管理员的 72 号 / 豆丁丁这类演示宠物自己做成一段，预置的就没了。
      const preset = !p.animUnlocked ? null : adminPresetClipsByName(isAdmin, p.name);
      if (!preset) return base;
      const presetClips = filterUnlockedClips(preset.skills, p.species, p.animUnlocked);
      return {
        ...base,
        skillClips: (base.skillClips || presetClips) ? Object.assign({}, presetClips || {}, base.skillClips || {}) : null,
        idleWebp: base.idleWebp || (preset.idle && preset.idle.webp) || null,
        idleGif: base.idleGif || (preset.idle && preset.idle.gif) || null,
      };
    });
    const pet = pets[0] || null;
    const user = await getUserById(auth.userId);
    const nfcToken = pet?.nfcToken || null;

    // 按内测码分级的「重新生成」额度（后端权威，单一事实来源 lib/quota.js）：
    //   候选页据 imageRerollLeft 显示「剩 N 次」、宠物房据 videoGenLimit 决定会动版按钮隐藏/可用。
    //   ⚠️ 必须走 generationQuotaFor（而不是直接读 beta_code）——没兑过码的新朋友是 free 档、老伙伴有豁免、
    //   管理员无限、调试码还要对人名单，判定规则只有一份，界面显示的剩余次数才不会和真实闸门对不上。
    const q = generationQuotaFor(user, auth.openid);
    const imageGenCount = Number(user?.image_gen_count || 0);
    const imageGenLimit = toJsonLimit(q.image);
    const videoGenLimit = toJsonLimit(q.video);
    //   真正的拦截闸在 api/genai/video.js（那里是单一权威，读同一个 USER_VIDEO_GEN_ENABLED）；这里只管入口显隐。
    //   管理员 / dev（额度无限）始终为 true，做 demo 看得到入口；env 设成 1 即对所有人恢复，无需重新提审。
    // 2026-10-04 改成【按宠物】：每只 pet.videoGenOpen＝这只现在能不能生成（绑了金属牌 / 全员放开 / 管理员），
    //   规则只认 lib/pet-unlock.js canGenerateVideo（和视频接口的闸同一个函数）。userVideoGen 留作账号级「全员放开或管理员」，
    //   videoGenKill＝总闸开着（这时前端连「绑牌解锁」的引导也别摆——绑了也解不开，摆了就是做不到的承诺）。
    const videoUnlimited = !Number.isFinite(q.video);
    const vEnv = videoGenEnv();
    const userVideoGen = videoUnlimited || (vEnv.openAll && !vEnv.kill);
    const videoGenKill = vEnv.kill && !videoUnlimited;
    for (const p of pets) p.videoGenOpen = canGenerateVideo({ unlimited: videoUnlimited, unlocked: p.animUnlocked && p.giftClaimed !== false });
    // 本领动作片（2026-10-08 技能动画批 · lib/skill-anim.js）：每只 skillGen＝能不能做、能做哪几样、还剩几段、有没有在飞的单。
    //   null＝这只做不了（没绑牌 / 非猫狗）→ 前端不摆「把本领做成动作」。
    //   真单超 3 小时 → 整单退、清标记，同一次响应里就干净），再对真单号去问加工厂结账（不等它，超时 3 秒）。规矩见 lib/skill-anim.js reapStaleSkill。
    try {
      const sk = await reconcileOwnerSkills(auth.userId, clipUrlPair);
      const byId = {}; for (const r of sk) byId[r.id] = r;
      // 这一次顺手结掉、真写进了片的（超过 3 小时才有人打开、先问结局那条，2026-10-19）：同一次响应里就把片给到，
      //   不然问候里说「学会了」、首页却要等下一次 /api/me（前端还有 60 秒缓存）才看得到。
      for (const id of (sk.lateClips || [])) {
        try {
          const fresh = await getPetById(id);
          const p = pets.find((x) => x.id === id);
          if (fresh && p) p.skillClips = fresh.skillClips;
        } catch (e) { /* 拿不到就等下一次 */ }
      }
      // 做成动作这会儿给不给这个人用（10-19 起默认只给管理员；SKILL_GEN_OPEN=1 放给所有人；SKILL_GEN_KILL=1 谁都停）——见 lib/skill-gate.js
      const skillOff = !skillGenOpenFor({ admin: isAdmin });
      for (const p of pets) {
        const r = byId[p.id];
        const can = animatableSkills(p.species, { admin: isAdmin }); // 转圈先不给普通用户（lib/skill-gate.js skillSpinOpenFor）
        // 🔴 2026-10-12（首页 F 九）：还要 p.animUnlocked（＝绑了牌）。videoGenOpen 对管理员不看牌（unlimited），
        //   以前管理员没绑牌的宠物也拿到 skillGen → 本领列摆「做成动作」、做出来的片子又被 filterUnlockedClips 按没绑牌藏掉。
        p.skillGen = (r && p.videoGenOpen && p.animUnlocked && can.length) ? {
          animatable: can,
          // 送几段按这只领的那一刻记的（10-19 起新领 2、之前领的 3，lib/skill-gate.js freeSkillClipsOf）
          left: videoUnlimited ? FREE_SKILL_CLIPS : Math.max(0, freeSkillClipsOf(r) - Number(r.used || 0)),
          pending: !!r.pending_skill_job,
          needIdle: !p.idleWebp,
          // 首页 E7 E③（2026-10-11）：正在学哪几样（舞台右排那几颗「学着呢」）+ 这一单的任务号（重开 App 也能接着问做好没）。
          //   占位还没换成真单号（~s: 开头）时不给任务号，前端只显示在学、等下次进来再问。
          learning: (r.pending_skill_job && Array.isArray(r.pending_skill_list)) ? r.pending_skill_list : [],
          task: (r.pending_skill_job && !String(r.pending_skill_job).startsWith('~s:')) ? ('skill:' + r.pending_skill_job) : '',
        } : null;
        // 这个人这会儿用不了做成动作：不给 null（会让前端退回本机记录、继续显示「学着呢」），给一个「没得做、没在学」的样子 → 入口自己消失。
        //   在飞的单照常在后台结账（上面 reconcileOwnerSkills 已经跑过），做完了问候里照样说一声。
        if (skillOff && p.skillGen) Object.assign(p.skillGen, { left: 0, pending: false, learning: [], task: '', needIdle: false });
      }
    } catch (e) { /* 拿不到就不摆入口，下次再说 */ }
    const imageRerollLeft = Number.isFinite(q.image) ? Math.max(0, q.image - imageGenCount) : UNLIMITED;
    // 入场券（2026-10-07 · lib/entry-ticket.js）：canCreatePet=false → 前端点「建档」先去「建档需要一块身份牌」说明页。
    //   只管入口显隐；真闸在 /api/pets POST 和出图「新宠物第一张」。开关没开 → 永远 true，和以前一样。查不动就按 true（别把人锁外面，后端闸兜底）。
    let canCreatePet = true;
    try { canCreatePet = (await entryCredential({ userId: auth.userId, openid: auth.openid })).allowed; } catch (e) { /* 按 true */ }

    // 邀请制(冷启动 §A)：名额剩余 + 已邀请数——给「XX 已加入」的社交反馈用，跟生成额度无关（红线，见 lib/quota.js）。
    let inviteQuotaLeft = Number(user?.invite_quota ?? 5);
    let invitedCount = 0;
    try {
      const { rows } = await sql`SELECT count(*)::int AS c FROM invites WHERE inviter_id = ${auth.userId}::uuid AND counted = true`; // 建好第一只才算（排 bug 2-6）
      invitedCount = Number(rows[0]?.c || 0);
    } catch (e) { /* 表还没懒建 → 视作 0，不阻断 /api/me 主链路 */ }

    // 「我帮看的」临时货架(NEXT-2)：寄养人帮朋友看的宠物(纯引用)。
    //   ⚠️ 独立顶层字段 watching，【绝不并进 pets[]】(否则污染 activePetId 切换器/stats.pets 计数/建宠上限)。
    //   ⚠️ 必须 JOIN boarding_tokens 实时判活：token 作废(status≠active)/过期(expires_at<=now) 或已移除(removed_at)
    //      → 直接不进数组 = 作废即失效(不靠缓存、不靠 CASCADE，因 revoke 只 UPDATE status 不删行)。
    //   头像走图审 fail-closed，未过审回退默认头像(不返回裸未审图)。仿 invites try/catch：查失败静默退空数组、不阻断主链。
    // 「托人照看中」：我自己发出去、现在还开着的照护卡（2026-08-09 新增）。
    //   🔴 为什么必须有：卡发出去之后，全 App 没有任何地方能看到它还开着、还剩几天——
    //      而这张卡对任何拿到链接的人都开着，且带主人电话。主人唯一的知情方式是自己想起来
    //      去养宠数据→档案→寄养卡里翻。默认 7 天（lib/boarding.js DEFAULT_DAYS），
    //      真实寄养 2–3 天，多出来的日子是纯裸奔期。
    //   与 watching 共用同一张表、同一次往返；查失败静默退空数组，绝不阻断 /api/me 主链路。
    let boardingOut = [];
    try {
      const { rows } = await sql`
        SELECT t.pet_id, t.expires_at, p.name AS pet_name
        FROM boarding_tokens t
        JOIN pets p ON t.pet_id = p.id
        WHERE t.owner_id = ${auth.userId}::uuid
          AND t.status = 'active' AND t.expires_at > now()
        ORDER BY t.expires_at ASC
      `;
      // 🔴 2026-09-15：这里 08-09 写进来时 'active' 和 '宝贝' 两对引号丢了——JS 照样合法（中文能当变量名），
      //   SQL 每次报「没有 active 这一列」又被下面的 catch 吞成空数组，「托人照看中」五周一次都没显示过。
      //   自测 scripts/test-me-boarding-out.mjs 真跑这条查询；catch 里也改成留一行日志，别再静默。
      boardingOut = rows.map((r) => ({
        petId: r.pet_id,
        name: r.pet_name || '宝贝',
        expiresAt: r.expires_at,
        // 天数在后端算：客户端时钟不可信，而"还有几天"这句话必须和真正的失效时刻一致。
        //   向上取整＝还剩不到一天也说「还有 1 天」，不说「还有 0 天」（那读起来像已经失效了）。
        daysLeft: Math.max(1, Math.ceil((new Date(r.expires_at) - Date.now()) / 86400000)),
      }));
    } catch (e) { console.warn('[me] 托人照看中 查询失败，这一行先不显示:', e && e.message); boardingOut = []; }
    //   单独 try：数不出来就都当 0，不影响这一行本身显示。
    if (boardingOut.length) {
      try {
        const counts = await countTodayByPet(auth.userId, boardingOut.map((b) => b.petId));
        boardingOut = boardingOut.map((b) => Object.assign(b, { notesToday: counts[b.petId] || 0 }));
      } catch (e) {
        console.warn('[me] 今天记了几笔 数不出来，先按 0:', e && e.message);
        boardingOut = boardingOut.map((b) => Object.assign(b, { notesToday: 0 }));
      }
    }

    let watching = [];
    try {
      const { rows } = await sql`
        SELECT w.token, w.pet_id, w.added_at, t.token_ciphertext,
               p.name AS pet_name, p.image_url AS pet_image, p.owner_id,
               t.expires_at, ou.display_name AS owner_name
        FROM boarding_watchers w
        JOIN boarding_tokens t ON w.token = t.token
        JOIN pets p ON w.pet_id = p.id
        LEFT JOIN users ou ON p.owner_id = ou.id
        WHERE w.watcher_id = ${auth.userId}::uuid
          AND w.removed_at IS NULL
          AND t.status = 'active' AND t.expires_at > now()
          AND p.owner_id <> ${auth.userId}::uuid
        ORDER BY w.added_at DESC
      `;
      // 🔴 2026-09-19 care-1：货架里存的是卡的【摘要】（api/pet/watch.js 写的是 resolved.tokenKey＝'h1_'+sha256），
      //   07-13 起这里原样把摘要当 token 回给前端 → 点进去 resolveBoardingToken 再算一次摘要对不上 →「这张照护卡已经收回啦」，
      //   「我帮看的」点哪只都打不开。改成：有密文就解出原文回给这位帮看的人（他当初就是拿着这个原文把卡加进来的，没有新暴露）；
      //   没密文＝还没升级的老卡，存的本来就是原文。解不出来 / 只剩摘要 → 这一行先不显示并留日志，
      //   绝不回摘要（一定打不开），也绝不让 resolveBoardingToken 认摘要（那等于把库里的摘要变成能开门的钥匙）。
      const openable = [];
      for (const r of rows) {
        let token = '';
        try {
          token = r.token_ciphertext ? decryptToken(r.token_ciphertext) : String(r.token || '');
        } catch (e) { console.warn('[me] 我帮看的：这张卡的钥匙解不出来，这一行先不显示:', e && e.message); continue; }
        if (!token || isTokenDigest(token)) { console.warn('[me] 我帮看的：这张卡只剩摘要、打不开，这一行先不显示'); continue; }
        openable.push(Object.assign({}, r, { token }));
      }
      watching = await Promise.all(openable.map(async (r) => {
        let avatar;
        try {
          const approved = await isPublicImageApproved(r.pet_id, r.pet_image);
          avatar = approved ? (resolveStoredMediaUrl(r.pet_image) || getDefaultAvatarUrl()) : getDefaultAvatarUrl();
        } catch (e) { avatar = getDefaultAvatarUrl(); }
        return {
          petId: r.pet_id,
          name: r.pet_name || 'TA',
          avatar,
          ownerName: r.owner_name || '朋友',
          token: r.token,
          expiresAt: r.expires_at,
        };
      }));
    } catch (e) { /* 表还没懒建/查询失败 → 空货架，不阻断 /api/me 主链路 */ watching = []; }

    // 「一起养的」（家人一起养 第二期 2c · 2026-09-30）：我是家人的那几只 + 我名下还有几张家人申请没处理。
    //   ⚠️ 独立顶层字段 sharedPets，【绝不并进 pets[]】——和 watching 同一个理由：并进去会污染当前宠物切换、
    //      建宠上限、出图额度（额度按主人算）。每只是 familyPetView 那一份（没有开销、私密动态、主人联系方式）。
    //   单独 try：查不出来就当没有，不阻断 /api/me 主链路。
    let sharedPets = [];
    let familyRequests = 0;
    if (familyFeature()) {
      try {
        const ids = await memberPetIds(auth.userId);
        if (ids.length) sharedPets = (await Promise.all(ids.map((id) => getPetById(id)))).filter(Boolean).map(familyPetView);
      } catch (e) { console.warn('[me] 一起养的 查询失败，这一块先不显示:', e && e.message); sharedPets = []; }
      try { familyRequests = await ownerPendingCount(auth.userId); } catch (e) { familyRequests = 0; }
    }

    return json(res, 200, {
      userId: auth.userId,
      // 仅返回调用者自己的 openid（requireAuth 已把身份锁死在这个请求发起人）——
      openid: auth.openid || null,
      email: user?.email || null,
      displayName: user?.display_name || null,
      pet,
      pets,
      nfcToken,
      nfcTokens: nfcByPet,
      // 额度（前端同步显示/隐藏用；真正的拦截在出图/视频接口后端）
      imageGenCount,
      imageGenLimit,
      imageRerollLeft,
      videoGenLimit,
      userVideoGen,
      videoGenKill,
      canCreatePet,
      // 社交减法开没开（2026-10-11）：开着时前端藏广场 / 附近 / 关注 / 名片夹的入口（utils/social-slim.js）。不开＝一切照旧。
      socialSlim: socialSlimOn(),
      // 阶段3「附近」开关状态（前端「我的」入口显示开/关；真正过滤在 api/nearby）：
      //   enabled 默认视为开(列默认 true)，仅显式关过才 false；hasLocation=是否已上报过粗略位置。
      nearbyEnabled: user?.nearby_enabled !== false && !socialSlimOn(), // 社交减法开着：附近整个关了（api/nearby）
      nearbyHasLocation: !!user?.location_geohash,
      inviteQuotaLeft,
      invitedCount,
      // 「我帮看的」货架(NEXT-2)：独立顶层，绝不并进 pets[]。空数组=没帮人看/表未建。
      watching,
      boardingOut, // 我发出去、还开着的照护卡（profile「托人照看中」那一行用；空数组＝整块不渲染）
      sharedPets, // 「一起养的」：我是家人的那几只（独立顶层，绝不并进 pets[]）
      familyRequests, // 我名下所有宠物还没处理的家人申请张数（小红点用）
    });
  } catch (e) {
    return error(res, e);
  }
}
