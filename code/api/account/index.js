// api/account/index.js — 账号注销 / 数据删除权（PIPL §15/§47，SOCIAL_LEGAL_RISK_MEMO §B4 / §四）。
//   DELETE /api/account → 注销当前账号：删掉本人在库里的个人数据，并把对应的对象存储文件一起清掉。
// 不可逆：前端已二次确认。仅删本人数据（按登录态 userId），绝不动他人。
//
// ── 为什么这一版把范围铺开（2026-08-07 提审前体检 P2-01）────────────────────────────────
// 旧实现只碰了十来张表里的六张，界面却承诺「全部数据永久删除」：评论的昵称/头像/正文原样留在
// 别人的帖子下；意向登记、线索、埋点一条不动；对象存储一张不删（AI 形象图、名片背景、动态配图
// 是公开读，注销之后 URL 照样打得开）；身份牌因为外键是 ON DELETE SET NULL 会卡成
// 「状态=已绑定但宠物为空、主人也没了」的僵尸态，而牌已经印出去在用户手上、没人救得回来。
// 承诺与事实对不上，就是合规上的硬伤，所以这里按「逐表比对 lib/db.js 建表清单」重做一遍。
//
// ── 逐表决定（依据 lib/db.js ensureSchema + lib/social.js / lib/owner.js / api 里几张懒建表）──
//   【删】users、user_identities(随 users CASCADE)、pets、media_assets、pet_logs、pet_posts、
//        post_likes、post_favs、pet_follows、card_collections、leads(含联系方式/地址)、events(埋点)、
//        social_notifications(「最近的问候」·⚠️ 没有外键，两侧都要删：收件人是我的 + 我做的动作产生的)、
//        pet_follow_blocks(拉黑名单·⚠️ 同样没有外键，我拉黑别人的 + 别人拉黑我的两侧都删)、
//        merch_interest(按 user_id + openid 两条路都删)、boarding_tokens、owner_contacts、
//        pet_reminders(⚠️ 没有外键，不删就永远留着)、nfc_tokens、invites(随 users CASCADE)、
//        assistant_usage / boarding_assistant_usage(本人宠物与交接卡的计数，同样没有外键)、
//        pet_voice_profiles / pet_memories / pet_voice_usage / boarding_watchers(随宠物或用户 CASCADE)、
//        safety_rate_limits 里以 userId / openid 为主体的那几行。
//   【匿名化】删掉会破坏别人的内容 → 保留结构、抹掉可识别信息：
//        · post_comments：清昵称、清头像、断作者外键，正文保留。
//            （真要全删，随时能再删一遍；删掉了就补不回来），而且不会让别人的帖子突然少一段对话。
//        · post_reports：只摘掉举报人。举报本身是风控证据，要留。
//   【解绑】pet_tags：牌是实体物件、已经在用户手上 → 退回「可重新领取」的干净状态（见下方 §身份牌）。
//   【先别删，请用户处理完再来】在途宠物转接、已付款未结清的订单 → 409。
//   【保留】orders / payments：交易凭证有法定留存要求（《电子商务法》三年）。
//        ⚠️ 已知缺口：它们的外键写的是 ON DELETE CASCADE，删 users 会把订单和支付记录一并带走。
//          要真正做到「脱敏留档」得把外键改成 SET NULL —— 那是 lib/db.js 的 schema 变更，本文件动不了。
//          这一版先用「有未结订单不让注销」把口子堵住，并在放行时把带过款的订单号打进日志留线索。
//        safety_rate_limits 里 IP / 令牌形态的主体：本就是不可反查的哈希，且一天内自然过期。
//
// ── 零事务下怎么保证「中途断了、重跑一次能接着删」──────────────────────────────────────
//   ① users 行【最后】才删：中途任何一步炸了，用户仍然登得进来、可以再点一次注销；
//   ② 每一步都是「按 uid 删 / 改」，重跑命中零行也算成功 —— 天然幂等；
//   ③ 「删了就再也找不到线索」的排最前：先删对象存储（键就存在 pets / pet_logs / pet_posts 这些行里，
//      行一没，文件就成了谁也找不到的孤儿），再删只认 openid 的表；
//   ④ 任何一步失败都不吞：落 console.error + 汇总进响应 failed[]，并且【不再往下删 users】，
//      让这次注销明确地失败掉、可以重来，绝不出现「界面说删干净了、其实没有」。
import crypto from 'node:crypto';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { ensureSocial } from '../../lib/social.js';
import { sql } from '../../lib/db.js';
import { pendingTransferCount } from '../../lib/pet-transfer.js';
import storage from '../../lib/storage/provider.js';
import { corsPreflight, json, error } from '../../lib/http.js';

// 懒建的小表（owner_contacts / pet_reminders / assistant_usage / boarding_watchers /
// boarding_assistant_usage）在没被用过的库里压根不存在 —— 那等于「这个用户本来就没有这类数据」，
// 不是错误。42P01 = undefined_table。
function isMissingTable(e) {
  const code = e && e.code;
  return code === '42P01' || /relation .* does not exist/i.test((e && e.message) || '');
}

// 公网 URL / 代理展示地址 → 对象存储的真实 key。
// 归一逻辑与 api/logs.js 的 toKey 同源（私照存的是 key 不是 URL，且自家私图的展示地址把真 key
// 埋在 ?p= 里，pathname 会丢掉它）；这里多做一步：先按 storage.publicUrl('') 的前缀剥，
// 这样即使公开域名带路径前缀也不会把前缀当成 key 的一部分。
const PUBLIC_BASE = (() => { try { return storage.publicUrl(''); } catch (e) { return ''; } })();
function toKey(v) {
  if (typeof v !== 'string' || !v.trim()) return '';
  let s = v.trim();
  if (PUBLIC_BASE && s.startsWith(PUBLIC_BASE)) s = s.slice(PUBLIC_BASE.length);
  else if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const p = u.searchParams.get('p');
      s = p ? decodeURIComponent(p) : decodeURIComponent(u.pathname);
    } catch (e) { return ''; }
  }
  s = s.replace(/^\/+/, '');
  // 目录穿越一律丢弃；官方素材(media/seed、assets/…)不在对象存储里，也不该被任何人删。
  if (!s || s.includes('..')) return '';
  return s;
}
const jsonValues = (v) => (v && typeof v === 'object' ? Object.values(v) : []);
const jsonArray = (v) => (Array.isArray(v) ? v : []);
const sha256 = (v) => crypto.createHash('sha256').update(String(v || '')).digest('hex');

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'DELETE' && req.method !== 'POST') {
    return json(res, 405, { error: 'Method not allowed' }, req);
  }
  try {
    await ensureReady();
    await ensureSocial();
    const auth = await requireAuth(req);
    const uid = auth.userId;

    // A live two-party handoff must not become an unexplained orphan while the
    // other side is waiting. Ask the owner to explicitly cancel or complete it.
    if (await pendingTransferCount(uid)) {
      const e = new Error('还有进行中的宠物转接，请先取消或完成后再注销账号');
      e.status = 409;
      throw e;
    }

    // §订单：付过钱、还没走完的单子不能被一键抹掉 —— 对用户是权益（货和退款还在路上），
    //   对我们是凭证（orders/payments 是 CASCADE，删 users 会连支付记录一起带走）。
    //   pending_pay 且分文未付的单子不拦：那种放着就过期了，不该挡住用户注销。
    const { rows: openOrders } = await sql`
      SELECT count(*)::int AS n FROM orders
      WHERE user_id = ${uid}::uuid
        AND (status IN ('paid', 'shipped', 'refunding')
             OR (amount_paid_cents > 0 AND status = 'pending_pay'))
    `;
    if (Number(openOrders[0] && openOrders[0].n) > 0) {
      const e = new Error('还有一笔订单正在处理中，等它完成或退款结束后就能注销了');
      e.status = 409;
      throw e;
    }
    // 已经结清的订单里若有真实付过款的，注销会随 users 级联删掉 —— 在删之前把单号留进日志，
    //   万一日后要对账/被追溯，至少还有线索可查（不打任何联系方式/地址等个人信息）。
    try {
      const { rows: paidRows } = await sql`
        SELECT order_no FROM orders
        WHERE user_id = ${uid}::uuid AND amount_paid_cents > 0
        ORDER BY created_at ASC LIMIT 50
      `;
      if (paidRows.length) {
        console.error('[account.delete] 注销将级联删除已结清订单（凭证留档缺口 P2-01）uid=' + uid
          + ' orders=' + paidRows.map((r) => r.order_no).join(','));
      }
    } catch (e) { /* 留痕失败不该挡住用户注销 */ }

    // 即使数据库级联最终会删 token，也要先显式撤销：并发中的寄养页/AI 请求
    // 会在下一次实时校验时马上失效，不会等到整段删除流程结束。
    await sql`
      UPDATE boarding_tokens SET status = 'revoked'
      WHERE owner_id = ${uid}::uuid AND status = 'active'
    `;

    // ── 阶段一：先把对象存储里的文件删掉（必须在删 pets / pet_logs / pet_posts 之前）──────
    // 顺序不能反：文件的 key 就存在这些行里，行删了 key 就再也拼不出来了。
    const { rows: petRows } = await sql`
      SELECT id, image_url, idle_webp, idle_gif, idle_poster, scene, videos, video_fallback
      FROM pets WHERE owner_id = ${uid}::uuid
    `;
    const ownPetIds = new Set(petRows.map((r) => r.id));
    const objectKeys = new Set();

    // 🔒 只收【确定属于本人】的 key，宁可漏删也绝不误删别人的：
    //   · genai/…          = AI 出图/出视频产物，键带时间戳+随机串，只被生成它的那条记录引用；
    //                        只从【本人自己的宠物行】上取，不从 media_assets 取 —— 宠物若已转给别人，
    //                        那张形象图正被新主人用着，删了就是把别人的名片弄花。
    //   · pets/<petId>/…   = petId 必须是本次要一起删掉的自有宠物；
    //   · pets/<petId>/private/… = 本人写的私密日记照。日记从没给过新主人，所以即便宠物已转出，
    //                        照片仍然是本人的隐私，照删。
    //   · pets/_moderation/private/<uid>-… = 本人上传的送审原图（api/media/check.js 的存法，键里带 uid）。
    for (const r of petRows) {
      const vals = [r.image_url, r.idle_webp, r.idle_gif, r.idle_poster, r.scene]
        .concat(jsonValues(r.videos), jsonValues(r.video_fallback));
      for (const v of vals) {
        const k = toKey(v);
        if (k && (k.startsWith('genai/') || k.startsWith(`pets/${r.id}/`))) objectKeys.add(k);
      }
    }
    // media_assets：本人宠物的全部媒体 + 没挂宠物但属于本人的行（送审原图走这条）。
    const { rows: assetRows } = await sql`
      SELECT pet_id, blob_url FROM media_assets
      WHERE pet_id IN (SELECT id FROM pets WHERE owner_id = ${uid}::uuid)
         OR (owner_id = ${uid}::uuid AND pet_id IS NULL)
    `;
    for (const r of assetRows) {
      const k = toKey(r.blob_url);
      if (!k) continue;
      if (r.pet_id && ownPetIds.has(r.pet_id) && k.startsWith(`pets/${r.pet_id}/`)) objectKeys.add(k);
      else if (k.startsWith(`pets/_moderation/private/${uid}-`)) objectKeys.add(k);
    }
    // pet_logs.photos 存的是 key 不是 URL（历史行可能是公网 URL），统一走 toKey 归一。
    const { rows: logRows } = await sql`
      SELECT pet_id, photos FROM pet_logs WHERE owner_id = ${uid}::uuid
    `;
    for (const r of logRows) {
      for (const p of jsonArray(r.photos)) {
        const k = toKey(p);
        if (!k) continue;
        if (k.startsWith(`pets/${r.pet_id}/private/`)) objectKeys.add(k);
        else if (ownPetIds.has(r.pet_id) && k.startsWith(`pets/${r.pet_id}/`)) objectKeys.add(k);
      }
    }
    // 动态配图：帖子归作者，配图键也只被这条帖子引用（含日记公开到广场时复制出的那份）。
    const { rows: postRows } = await sql`
      SELECT pet_id, images FROM pet_posts WHERE owner_id = ${uid}::uuid
    `;
    for (const r of postRows) {
      for (const im of jsonArray(r.images)) {
        const k = toKey(im);
        if (k && k.startsWith(`pets/${r.pet_id}/`)) objectKeys.add(k);
      }
    }

    const keys = [...objectKeys];
    const stuck = [];
    for (let i = 0; i < keys.length; i += 5) {
      // 小批并发：注销不是高频操作，5 个一批既不拖太久也不打爆存储连接。
      await Promise.all(keys.slice(i, i + 5).map(async (k) => {
        try { await storage.del(k); }
        catch (e1) {
          // 多数失败是网络抖动，再试一次；仍然不行才记下来。
          try { await storage.del(k); } catch (e2) { stuck.push(k); }
        }
      }));
    }
    if (keys.length && stuck.length === keys.length) {
      // 一个都没删掉 = 存储整体不可用（凭据过期 / 网络断），不是个别对象失效。
      // 这时【绝不能】接着删库：行一没，这些文件就永远没人找得到了。数据原样留着，让用户重试。
      console.error('[account.delete] 对象存储不可用，已中止注销 uid=' + uid + ' keys=' + keys.length);
      const e = new Error('暂时没能完成注销，请稍后再试一次');
      e.status = 503;
      throw e;
    }
    if (stuck.length) {
      // 个别对象没删掉：不阻断注销（否则用户可能永远注销不掉），但必须留下可追查的清单，
      //   由值班同事按日志手动清干净 —— 绝不假装已经删干净。
      console.error('[account.delete] 残留对象需人工清理 uid=' + uid + ' keys=' + stuck.join(','));
    }

    // ── 阶段二：按 uid / openid 删库（每步都幂等、可重跑）─────────────────────────────
    const failures = [];
    const step = async (name, fn) => {
      try { return await fn(); } catch (e) {
        if (isMissingTable(e)) return null; // 懒建表还没被建过 = 这个用户本来就没有这类数据
        failures.push({ step: name, reason: (e && e.message) || String(e) });
        console.error('[account.delete] 步骤失败 step=' + name + ' uid=' + uid
          + ' err=' + ((e && e.message) || e));
        return null;
      }
    };

    // openid 只在 user_identities 里能查到，必须赶在删 users 之前拿。
    let openids = [];
    await step('read_openids', async () => {
      const { rows } = await sql`
        SELECT provider_uid FROM user_identities
        WHERE user_id = ${uid}::uuid AND provider = 'wx-openid'
      `;
      openids = rows.map((r) => r.provider_uid).filter(Boolean);
      if (auth.openid && !openids.includes(auth.openid)) openids.push(auth.openid);
    });

    // 匿名化：保留别人帖子下的对话结构，抹掉昵称/头像/作者外键。
    await step('anon_comments', () => sql`
      UPDATE post_comments
      SET user_id = NULL, author_name = '已注销的用户', author_avatar = NULL
      WHERE user_id = ${uid}::uuid
    `);
    // 举报要留（风控证据），只摘举报人。
    await step('anon_reports', () => sql`
      UPDATE post_reports SET reporter_id = NULL WHERE reporter_id = ${uid}::uuid
    `);

    // §身份牌：牌是实体物件、已经印出去在用户手上。账号没了以后，
    //   若只靠外键把 pet_id / owner_id / last_owner_id 置空，牌会停在 status='bound' 却什么都没绑，
    //   而 bindTag 只接受 unbound → 这块牌谁也救不回来。所以注销时主动退回「出厂可领取」状态：
    //   last_owner_id 一并清空，捡到/重新注册的人才能再绑（保留它就等于绑死在一个已经不存在的账号上）。
    //   已挂失(lost)是终态、不可逆，不动它 —— 扫码依旧显示「已停用」，符合挂失的语义。
    await step('release_tags', () => sql`
      UPDATE pet_tags
      SET status = 'unbound', pet_id = NULL, owner_id = NULL, last_owner_id = NULL, unbound_at = now()
      WHERE (owner_id = ${uid}::uuid OR last_owner_id = ${uid}::uuid) AND status <> 'lost'
    `);

    // 互动行为（本人作为「行为方」的那一侧）
    await step('post_likes', () => sql`DELETE FROM post_likes WHERE user_id = ${uid}::uuid`);
    await step('post_favs', () => sql`DELETE FROM post_favs  WHERE user_id = ${uid}::uuid`);
    await step('pet_follows', () => sql`DELETE FROM pet_follows WHERE follower_id = ${uid}::uuid`);
    await step('card_collections', () => sql`DELETE FROM card_collections WHERE viewer_id = ${uid}::uuid`);

    // 「最近的问候」与拉黑名单（T-ECHO 第一刀新建的两张表）。
    // ⚠️ 两张表都【没有外键】——social_notifications 的 target_owner_id 是写入时的快照（宠物转让后
    //   旧问候不跟着宠物走），pet_follow_blocks 记的是两个用户 id。不显式删就会永远留在库里，
    //   而隐私政策承诺的是「注销即删除」，漏表就是承诺与事实对不上。
    // 三个方向都要清：① 收件人是我的；② 我的动作产生在别人那里的；③ 拉黑关系的两侧。
    await step('social_notifications_mine', () => sql`
      DELETE FROM social_notifications WHERE target_owner_id = ${uid}::uuid
    `);
    await step('social_notifications_by_me', () => sql`
      DELETE FROM social_notifications WHERE actor_user_id = ${uid}::uuid
    `);
    await step('pet_sightings', () => sql`
      DELETE FROM pet_sightings WHERE owner_id = ${uid}::uuid OR reporter_id = ${uid}::uuid
    `);
    // 「新功能先问你」留的回访电话（2026-10-20 · 1.4.2）：注销一起删（说明里写了）
    await step('user_callback_phones', () => sql`
      DELETE FROM user_callback_phones WHERE user_id = ${uid}::uuid
    `);
    await step('pet_follow_blocks', () => sql`
      DELETE FROM pet_follow_blocks WHERE owner_id = ${uid}::uuid OR blocked_user_id = ${uid}::uuid
    `);

    // 联系方式 / 商业线索 / 埋点：都是个人信息，注销即删。
    await step('leads', () => sql`DELETE FROM leads WHERE user_id = ${uid}::uuid`);
    await step('events', () => sql`DELETE FROM events WHERE user_id = ${uid}::uuid`);
    await step('owner_contacts', () => sql`DELETE FROM owner_contacts WHERE user_id = ${uid}::uuid`);
    // 意向登记两条路都要删：早期只记了 openid、没记 user_id（外键还是 SET NULL，靠级联删不掉）。
    await step('merch_interest_user', () => sql`DELETE FROM merch_interest WHERE user_id = ${uid}::uuid`);
    for (const oid of openids) {
      await step('merch_interest_openid', () => sql`DELETE FROM merch_interest WHERE openid = ${oid}`);
    }
    // 邮箱验证码（海外/H5 线的登录码）：按用户邮箱和 email 身份两处邮箱清。
    await step('auth_codes', () => sql`
      DELETE FROM auth_codes WHERE email IN (
        SELECT email FROM users WHERE id = ${uid}::uuid AND email IS NOT NULL
        UNION
        SELECT provider_uid FROM user_identities WHERE user_id = ${uid}::uuid AND provider = 'email'
      )
    `);
    // 限流计数：以 userId / openid 为主体的那几行按哈希精确删；IP、令牌形态的主体本就不可反查、一天内过期。
    await step('rate_limits', () => sql`
      DELETE FROM safety_rate_limits WHERE subject_hash = ${sha256(uid)}
    `);
    for (const oid of openids) {
      await step('rate_limits_openid', () => sql`
        DELETE FROM safety_rate_limits WHERE subject_hash = ${sha256(oid)}
      `);
    }

    // 没有外键的计数/提醒表：不显式删就会永远留着（pet_reminders 的标题正文里带宠物名）。
    await step('pet_reminders', () => sql`DELETE FROM pet_reminders WHERE owner_id = ${uid}::uuid`);
    await step('assistant_usage', () => sql`
      DELETE FROM assistant_usage WHERE pet_id IN (SELECT id FROM pets WHERE owner_id = ${uid}::uuid)
    `);
    // 交接卡 AI 计数按 token 存 —— 必须赶在删 boarding_tokens 之前，否则查不到是哪些 token。
    await step('boarding_ai_usage', () => sql`
      DELETE FROM boarding_assistant_usage
      WHERE token IN (SELECT token FROM boarding_tokens WHERE owner_id = ${uid}::uuid)
    `);
    await step('boarding_watchers', () => sql`DELETE FROM boarding_watchers WHERE watcher_id = ${uid}::uuid`);
    await step('boarding_tokens', () => sql`DELETE FROM boarding_tokens WHERE owner_id = ${uid}::uuid`);

    // NFC 分享名片卡：claimed_by 没有外键，不清就会留下指向已注销账号的 uuid。
    //   还没绑宠物的空白卡直接删掉（卡在用户手上，账号没了它也不该再解析到任何东西）；
    //   已绑宠物的行随 pets 级联删。
    await step('nfc_claimed_by', () => sql`
      UPDATE nfc_tokens SET claimed_by = NULL WHERE claimed_by = ${uid}::uuid
    `);
    await step('nfc_blank', () => sql`
      DELETE FROM nfc_tokens WHERE owner_id = ${uid}::uuid AND pet_id IS NULL
    `);

    // 本人写的内容（含已转出宠物上的、级联够不到的那些）
    await step('pet_logs', () => sql`DELETE FROM pet_logs WHERE owner_id = ${uid}::uuid`);
    await step('pet_posts', () => sql`DELETE FROM pet_posts WHERE owner_id = ${uid}::uuid`);

    // ── 阶段三：终局删除。前面只要有一步失败就不能走到这里 ──────────────────────────────
    // 删了 pets / users 就再也无法定位剩下那些数据了，所以宁可让这次注销明确失败、让用户重来。
    if (failures.length) {
      // 详细报错只进日志（可能带库内结构信息，不该出网）；回给调用方的是人话 + 失败的步骤名，
      // 让前端/值班同事知道卡在哪一步，而不是只看到一句「失败了」。
      console.error('[account.delete] 未删干净，已保留账号待重试 uid=' + uid
        + ' failed=' + failures.map((f) => f.step + ':' + f.reason).join(' | '));
      return json(res, 500, {
        error: '注销没能全部完成，请稍后再试一次',
        failed: failures.map((f) => f.step),
      }, req);
    }
    //   · 删 pets → 级联删该宠物的动态(pet_posts)、媒体(media_assets)、日记(pet_logs)、
    //     被关注/收藏(pet_follows/card_collections)、声音档案与记忆、NFC 卡、领取卡。
    //   · 删 users → 级联删 user_identities、invites、寄养观察者等（外键 ON DELETE CASCADE）。
    await sql`DELETE FROM pets WHERE owner_id = ${uid}::uuid`;
    await sql`DELETE FROM users WHERE id = ${uid}::uuid`;

    // assetsFailed>0 = 有文件没清掉（清单已进日志）；调用方据此决定要不要提示用户稍后回来看看。
    return json(res, 200, {
      ok: true,
      assetsDeleted: keys.length - stuck.length,
      assetsFailed: stuck.length,
    }, req);
  } catch (e) {
    return error(res, e);
  }
}
