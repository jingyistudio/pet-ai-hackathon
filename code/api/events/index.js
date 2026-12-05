// POST /api/events — 埋点上报（客户端 miniprogram/utils/track.js 单条上报，攒队列 + 失败重发）。
//
// 🔒 这是一个【无鉴权的公网写入口】：未登录也要能上报（漏斗归因靠匿名 id），所以不能加登录门。
//   P2-28 的三道闸都是"围栏"而不是"门"：① 事件名白名单 ② 字段长度截断 ③ 按上报者限流。
// 🔴 铁律：埋点失败【绝不能影响用户主流程】。被限流 / 事件名不认识 / body 不是合法 JSON —— 一律回 2xx，
//   只是不落库，并在 body 里如实带回 stored:false + reason（客户端据此把这条从队列里删掉，
//   不会陷入"永远重发同一条毒药"的死循环）。真正需要重试的只有服务端自身故障（5xx）。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { notify, cstDay, cstDayStartIso } from '../../lib/social-notify.js';
import { corsPreflight, json, error, readJson, clientIp } from '../../lib/http.js';

// 事件名白名单 = 客户端 miniprogram/utils/track.js 各调用点真实用到的名字（2026-08-07 全量 grep 得出）。
// ⚠️ 前端加新埋点时，这里必须同步加一行，否则那条事件会被静默丢弃（会打 warn 日志，按事件名可搜）。
//   为什么用白名单：无鉴权入口 + JSONB 列 = 任何人都能往 events 表灌任意行；限死名字后，
//   最坏情况也只是已知事件被灌水，不会出现整表被塞满垃圾键名、看板再也算不出数。
const ALLOWED_EVENTS = new Set([
  // 启动 / 全局
  'app_open', 'home_auto_to_pet', 'invite_bypass', 'invite_sent', 'invite_accepted',
  'share_to_chat', 'share_to_timeline', 'save_poster',
  'gate_view', 'gate_ask_friend_tap', 'circle_gate_view', 'circle_gate_ask_friend_tap',
  // 生成 / 候选 / 名片
  'click_generate', 'generation_result', 'candidate_shown', 'candidate_img_error',
  'reroll_click', 'reroll_reason_submit', 'reroll_limit_reached',
  'guess_confirm', 'guess_change', 'card_complete', 'card_preview_enter',
  'card_photo_pick', 'card_photo_upload', 'card_photo_upload_retry', 'card_photo_upload_fail',
  'pet_card_save', 'pet_save_fail', 'photo_blocked',
  // 宠物主页 / 装修 / 互动
  'pet_interact', 'home_poke_pet', 'teach_trick_open', 'scene_change', 'look_panel_open',
  'pet_skills_save',                                         // 主人挑好「会的本领」点保存（2026-09-18）
  'share_who_open', 'home_bg_upload_retry', 'home_bg_upload_fail',
  'home_decorate_enter', 'home_decorate_done', 'home_decorate_save',
  'bench_weight_pick', 'bench_block_open', 'bench_block_add', 'bench_block_delete',
  'bench_decorate_enter', 'bench_decorate_done', 'bench_sugg_hit',
  'gen_video_click', 'gen_video_confirm', 'gen_video_pick',
  // 人格报告
  'persona_report_view', 'persona_report_enter', 'persona_quiz_enter',
  // 「怎么跟 TA 相处」改一行（2026-09-23）：打开半屏 / 存上 / 没存上 / 看看朋友看到的样子
  'persona_along_open', 'persona_along_save', 'persona_along_fail', 'persona_along_preview',
  // 前端闪退 / 未捕获错误的脚印（2026-09-24 · app.js onError）：只有错误摘要和当时在哪一页
  'client_error',
  // 社交 / 动态
  'social_tab', 'social_stage_interact', 'social_notify_intent', 'cardcase_cta_create',
  // 最近的问候（T-ECHO 第一刀）
  'inbox_view', 'inbox_item_tap', 'follow_block', 'pet_report',
  'post_new_enter', 'post_publish', 'post_photo_upload_fail', 'post_like', 'post_fav',
  'post_comment', 'post_dismiss', 'post_delete', 'post_report', 'post_set_private',
  'feed_img_load_fail', 'timeline_img_load_fail', 'log_write', 'diary_photo_upload_fail',
  'pet_daily_all_enter', 'pet_daily_first_compose', 'pet_follow', 'official_pet_follow',
  // 访客名片 / 回赠 / 照护卡
  'visitor_load', 'visitor_interact', 'visitor_follow_blocked',
  'gift_card_sent', 'gift_card_opened', 'boarding_card_opened',
  // 附近
  'nearby_open', 'nearby_locate_ok', 'nearby_locate_fail', 'nearby_list_shown',
  'nearby_city_pick', 'nearby_how_it_works', 'nearby_disable', 'nearby_view_pet',
  // 商店 / 周边 / 订单
  'product_view', 'merch_interest', 'add_to_cart', 'checkout_start', 'pay_success',
  'mockup_try', 'mockup_done', 'mockup_switch_pet', 'nfc_pick_pet',
  'clothing_want', // 「给 TA 穿上同款」点「我想要」（2026-10-14 · utils/clothing.js；同一人同一件只记一次）
  // AI 助手 / 分身
  'assistant_view', 'assistant_entry', 'assistant_ask', 'assistant_fill', 'assistant_rate',
  'assistant_record', 'assistant_urgent', 'assistant_urgent_call', 'assistant_urgent_fillvet',
  'pet_voice_view', 'pet_voice_ask', 'pet_voice_profile_view', 'pet_voice_profile_save',
  'pet_voice_memory_add', 'pet_voice_memory_delete',
  'reminder_shown', 'reminder_topic',
  // 养宠数据
  'petdata_view', 'petdata_daily', 'petdata_save', 'petdata_delete', 'petdata_lost',
  // 寄养 / 转让 / 身份牌 / 领取卡
  'boarding_share',
  'pet_transfer_owner_view', 'pet_transfer_invite_view', 'pet_transfer_created', 'pet_transfer_accepted',
  'tag_scan', 'tag_bound', 'claim_code_ok',
  'tag_where_open', 'tag_where_sent', // 2026-10-19 路人「告诉主人我在哪里看到 TA」：点了按钮 / 发出去了
  // 2026-09-28 朋友看的名片：没养宠物的朋友点「给我家宝贝也做一张主页」→ 建完弹一次「回赠一张给朋友」（8f31968e 漏登记，自测抓到）
  'visitor_create_tap', 'gift_back_prompt_shown', 'gift_back_prompt_dismiss',
  // 2026-08-13 补登记：以下 20 个前端一直在埋、后端一直在丢（白名单漏登记，静默 stored:false）。
  //   发现方式＝拿前端所有 track('x') 的字面量跟本表对一遍（见 scripts/test-events-allowlist.mjs，
  //   已加进自测，以后前端新增埋点忘了登记会当场红）。
  'assistant_goto',                                        // AI 带路按钮被点（这一刀能不能量化，全靠它）
  'candidate_version_pick', 'trick_wish',                  // 「以前的样子」换回某一版 / 「先练哪个」
  'pet_room_view', 'bench_view', 'decorate_tap', 'intro_tap', 'share_tap',
  'card_edit_view', 'card_edit_tap', 'card_edit_mood',
  'petdata_reminder_open', 'petdata_reminder_add', 'petdata_poop_open', 'petdata_poop_add',
  'echo_open', 'inbox_cta_create', 'inbox_follow_back', 'post_likers_open', 'post_edit_text', 'social_discover_shuffle',
  // 2026-08-14 补登记：别的窗口新加的两个（自测 scripts/test-events-allowlist.mjs 当场抓到，没进白名单＝白埋）
  'bench_due_done', 'petdata_hseg',
  // 2026-09-07 建档页草稿（pages/create）：带回上次草稿 / 用户点「重新来」丢掉。前者的次数 = 那条改动救回来几个人
  'create_draft_restore', 'create_draft_discard',
  // 2026-09-13：建档时没起名字、在候选页「就是 TA」那一下才起的（这个数 ≈ 去掉强制打字之后救回来的人）
  'candidate_name_later',
  // 2026-10-04「会动按绑定身份牌解锁」：没绑牌的主人点了「去绑定」/「还没有身份牌？去看看」——想解锁→买牌→扫牌绑 这条路的入口数
  'unlock_bind_cta', 'unlock_shop_cta',
  // 2026-10-04 自测顺手抓到：家人一起养 2d 里家人记一笔（pages/pet/pet.js），一直没登记＝白埋
  'family_record_add',
  // 2026-10-07 入场券批：家人打卡（服务端 api/pet/checkin.js 自己也落一条；这里收前端的点击）/ 没牌点建档看到说明页、点了扫牌 / 去商店
  'family_checkin', 'entry_explain_view', 'entry_scan_cta', 'entry_shop_cta',
  // 2026-10-11 E7 首页（pages/pet/pet.js）：左上铃铛 / 舞台上那句点开 / 舞台左右滑换宠 / 打卡格点一下 / 编辑顺手记选打卡项 /
  //   「写一条」/ 家人点「做完了」；本领「教 TA 一个新动作」半屏打开、开始学、学会、没学会、被挡（次数用完 / 没牌）
  'home_bell_tap', 'home_story_tap', 'home_pet_swipe', 'home_checkin', 'home_checkin_kinds', 'home_write_daily', 'family_due_done',
  'skill_make_open', 'skill_make_start', 'skill_make_done', 'skill_make_fail', 'skill_make_blocked',
  // 2026-10-12 首页 F：没挂牌的猫狗点「做成动作」→ 买牌半屏打开 / 点了扫牌 / 去商店
  'tag_buy_open', 'tag_buy_scan', 'tag_buy_shop',
  // 首页 F2（10-12）：「要按时做的」列表里点了「不再提醒」
  'petdata_reminder_stop',
  // 首页 F 六.3（10-12）：「我的」→「TA 的权益」里点了哪一行（notify / call / phone / make / unbind / tags）
  'perks_tap',
  // 2026-10-12 首页 F：底部「日常」顶上那排小头像点了只看某一只
  'daily_filter',
  // 2026-09-07 跑 scripts/test-events-allowlist.mjs 顺手抓到的 6 个（别的窗口埋的、一直在被静默丢）：
  'assistant_memory_add', 'assistant_memory_forget', 'assistant_memory_list',
  // 2026-09-22 AI 对话那一批：没答上来点「再问一次」/ 半屏里「现在告诉 TA」/ 按住说话（切换、说完发出去；只记长度不记内容）
  'assistant_retry', 'assistant_fill_from_sheet', 'assistant_voice_input_toggle', 'assistant_voice_input',
  'pet_lost_back', 'petdata_tagcall', 'tag_contact_call',
  // 2026-10-13 排 bug 批 B 新埋的 8 个（scripts/test-events-allowlist.mjs 抓到；不登记会被静默丢）：
  //   家人版「我和 TA」开 / 到期提醒开关 / 不再一起照顾；「我的」和落地页点「一起照顾的」；
  //   再试一次前按图查到已经建好；绑牌撞上「已经绑过」其实是自己的；「就是 TA」被入场券拦下
  'family_settings_open', 'family_due_pref', 'family_leave_tap', 'profile_co_pet_tap', 'home_co_pet_tap',
  'pet_create_retry_dedup', 'tag_bound_already_mine', 'entry_ticket_block',
  // 2026-11-09 1.4.2（审核中，包 5930a480）新埋的 6 个，scripts/test-events-allowlist.mjs 对着 1.4.2 前端抓到：
  //   「我的」点官方首页 / 设了微信头像昵称（只记有没有设）；领取成功那屏原始动态改谁能看；
  //   没宝贝的人测完点「给 TA 做一张主页」；重测出了不一样的性格，「换不换」那一屏出现 / 选了换还是先不换
  'official_home_open', 'wx_profile_set', 'origin_post_visibility', 'persona_create_tap', 'quiz_confirm_show', 'quiz_confirm',
]);
// 少数事件名是拼出来的（pet.js: track('bench_' + type + '_step')），枚举不完，按形状放行。
const ALLOWED_PATTERNS = [/^bench_[a-z0-9_]{1,32}_step$/];

// 导出仅为可单测（拿前端真实事件名逐个对一遍）；运行时只有本文件用。
export const isAllowedEvent = (name) => ALLOWED_EVENTS.has(name) || ALLOWED_PATTERNS.some((re) => re.test(name));

// 字段截断上限：events 表是 TEXT/JSONB 无长度约束，不截就等于允许单条写进任意大的内容。
const MAX_NAME = 64;
const MAX_ID = 120;      // petId / anonymousId / source
const MAX_PAYLOAD = 4000; // payload 序列化后的字符数

const trunc = (v, max) => {
  const s = v == null ? '' : String(v);
  return s ? s.slice(0, max) : null;
};

// payload 只收「普通对象」，且序列化后不得超上限；超了就存一个可识别的标记，
// 别静默截断成半截 JSON（那会存不进 jsonb 直接报错，把一条埋点变成 500）。
function safePayload(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  let text;
  try {
    text = JSON.stringify(obj);
  } catch (e) {
    return JSON.stringify({ _dropped: 'unserializable' }); // 循环引用等
  }
  if (text.length > MAX_PAYLOAD) return JSON.stringify({ _dropped: 'too_large', _chars: text.length });
  return text;
}

// ── 「最近的问候」的真正料源（T-ECHO 第一刀 · 规格 §3）─────────────────────────────────
// 关键产品判断：要通知的那两件事（谁关注我、谁点心心）在真实数据里几乎没发生过，而**每天真实
//   发生的回音**（名片被打开 / 身份牌被扫 / 照护卡被打开 / 送出的名片被打开）早就躺在这张表里没人用。
//   所以问候流以这几类事件为主力，follow/like/comment 只是其中一类补充。零新增采集。
const ECHO_EVENTS = {
  visitor_load: 'visit',
  // tag_scan（路人手机上传的扫牌埋点）2026-10-13 起只留统计：扫牌的问候 / 微信改由 GET /api/tag 在服务器上记（lib/tag-scan-echo.js · 排 bug 3-2），
  //   这里再写就推两次。tag_bound 是主人自己绑牌，notify 本来就不给主人自己记，留着无害。
  tag_bound: 'tag_scan',
  boarding_card_opened: 'boarding_open',
  gift_card_opened: 'gift_open',
};

// 🔴 本函数的任何失败都【不许】冒泡：埋点绝不能因为一条问候写不进去而变成 5xx，
//   那会让客户端把这条卡在队首、后面攒的埋点全部堵死。调用处整段包 try/catch，这里也自己吞一层。
// ⚠️ req 必须传进来（2026-10-07 修）：下面扫牌那条微信推送要用它；v114 起这里没收 req，调用时抛「req is not defined」
//   被 try/catch 吞掉 → 站内问候照写、手机微信那条从来没发出去过。
async function echoFromEvent({ eventId, eventName, petId, userId, reporter, props, req }) {
  const type = ECHO_EVENTS[eventName];
  if (!type || !petId) return;
  // 名片没打开成功（接口报错/宠物不存在）不算「有人来过」。
  if (type === 'visit' && props && props.ok === false) return;

  // 同一个访客同一天只数一次。
  //   为什么必须在这里去重：条目的 dedupe_key 里**故意不带访客身份**（说「今天有 3 个人来看过」，
  //   绝不点名），所以"几个人"这个数只能在写入前算清楚 —— 否则一个人刷新五次，
  //   主人看到的就是「今天有 5 个人来看过小白的名片」，那是我们自己造的假社会证明。
  //   用刚落库的 events 表本身当去重依据，零新增存储。
  const start = cstDayStartIso(cstDay());
  let dup = [];
  if (userId) {
    dup = (await sql`
      SELECT 1 FROM events
      WHERE event_name = ${eventName} AND pet_id = ${petId}
        AND created_at >= ${start}::timestamptz
        AND user_id = ${userId}::uuid AND id <> ${eventId}::uuid
      LIMIT 1
    `).rows;
  } else if (reporter) {
    dup = (await sql`
      SELECT 1 FROM events
      WHERE event_name = ${eventName} AND pet_id = ${petId}
        AND created_at >= ${start}::timestamptz
        AND anonymous_id = ${reporter} AND id <> ${eventId}::uuid
      LIMIT 1
    `).rows;
  }
  if (dup.length) return;

  // 宠物 → 主人。官方宠物 owner_id IS NULL → 没有收件人，直接不写（notify 里也有同一道守卫）。
  const { rows: pets } = await sql`SELECT owner_id FROM pets WHERE id = ${petId} LIMIT 1`;
  const ownerId = pets[0] && pets[0].owner_id;
  if (!ownerId) return;
  await notify({ targetOwnerId: ownerId, targetPetId: petId, type, actorUserId: userId || null });
  // 扫牌的微信推送 2026-10-13 挪去服务器那条路（lib/tag-scan-echo.js），这里只写站内问候。
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);

  let body;
  try {
    const parsed = await readJson(req);
    // body 可能是 null / 数字 / 字符串（合法 JSON 但不是对象）——统一成 {}，别让 body.event 抛出去变 500。
    body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    // body 不是合法 JSON：重发一万次也不会好 → 回 2xx 让客户端把这条丢掉，别死循环。
    return json(res, 200, { ok: true, stored: false, reason: 'bad_json' }, req);
  }

  try {
    const eventName = trunc(body.event || body.eventName || '', MAX_NAME) || '';
    // ⚠️ 这里【不能】回 4xx：track.js 的队列是"发成功才 shift"，任何永久性 4xx 会把这条卡在队首，
    //   后面攒的埋点全部堵死（队首阻塞）。客户端错的一律回 2xx + stored:false，让它丢掉这条继续发。
    if (!eventName) return json(res, 200, { ok: true, stored: false, reason: 'event_required' }, req);
    if (!isAllowedEvent(eventName)) {
      // 不认识的事件名 → 不落库，但如实回 stored:false + reason，并打日志。
      // 前端新加了埋点却忘了在本文件登记时，就是靠这行日志发现的。
      console.warn(`[events] 丢弃未登记的事件名 event=${eventName} reason=not_allowlisted（前端新增埋点需在 api/events/index.js 登记）`);
      return json(res, 200, { ok: true, stored: false, reason: 'event_not_allowlisted', event: eventName }, req);
    }

    await ensureReady();

    // 限流按「上报者」而不是纯 IP：小程序经云托管链路出站，多个用户可能共用一个出口地址，
    //   纯 IP 会把正常用户一起误伤。anonymousId 是本机随机串（track.js 生成），没有才回退 IP。
    // 阈值必须高于客户端积压上限（track.js MAX_QUEUE=200，恢复网络后会一条条补传），否则补传会被腰斩。
    const reporter = trunc(body.anonymousId || body.deviceId || '', MAX_ID);
    try {
      await assertRateLimit({ scope: 'events_reporter', subject: reporter || clientIp(req), limit: 400, windowSeconds: 60 });
      await assertRateLimit({ scope: 'events_ip', subject: clientIp(req), limit: 3000, windowSeconds: 60 });
    } catch (e) {
      if (e && e.status === 429) {
        // 🔴 被限流【不能】把错误抛给用户：埋点不值得打断任何主流程。回 2xx + stored:false，客户端丢弃这条。
        return json(res, 200, { ok: true, stored: false, reason: 'rate_limited' }, req);
      }
      throw e;
    }

    // 先 Bearer JWT、再云托管注入的 x-wx-openid（生产小程序走这条）；都没有则匿名落 anonymous_id
    const auth = await optionalAuth(req);
    const userId = (auth && auth.userId) || null;

    const petId = trunc(body.petId, MAX_ID);
    const { rows } = await sql`
      INSERT INTO events (event_name, pet_id, user_id, anonymous_id, source, payload)
      VALUES (
        ${eventName},
        ${petId},
        ${userId},
        ${reporter},
        ${trunc(body.source, MAX_ID)},
        ${safePayload(body.payload || body.meta)}::jsonb
      )
      RETURNING id
    `;

    // 🔴 埋点该回 2xx 还回 2xx：问候写不进去只记一行日志，绝不改变本次上报的结果。
    //   这是本文件的既有铁律（见文件头），别把它变成"顺带影响主流程"的那种改动。
    try {
      const props = (body.payload || body.meta);
      await echoFromEvent({
        eventId: rows[0].id,
        eventName,
        petId,
        userId,
        reporter,
        props: (props && typeof props === 'object' && !Array.isArray(props)) ? props : {},
        req, // 扫牌微信推送要用（见 echoFromEvent 头注释）
      });
    } catch (e) {
      console.warn('[events] 问候写入失败（不影响埋点）event=' + eventName + ' err=' + ((e && e.message) || e));
    }

    return json(res, 201, { ok: true, stored: true, id: rows[0].id }, req);
  } catch (e) {
    return error(res, e, req);
  }
}
