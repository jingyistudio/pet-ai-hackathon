// lib/insights/features.js —— 「各功能用过的人 / 用过 2 天以上」那张功能表（2026-11-17）。新功能加一行。
//
// 每个功能由几条「信号」组成：
//   ev    事件名（events.event_name）
//   core  true＝核心动作：只有它算「次数」（一次打开页面可能连发几条『看过』的埋点，按它数次会虚高）。
//         人数、天数按这个功能的全部信号算（按人 + 天去重）。
//   src   只认这个 source 的那一条（同一个名字前端、后端各记一条时，次数只取一边，免得一次算两次）
//   cond  额外条件的名字（见 views.js FEATURE_CONDS）
// 表信号（tables）：直接从业务表里认「这一天用过」，表不存在就跳过这一段。表信号里 core=true 的，次数取表（表优先）。
//
// 事件名全部按 api/events/index.js ALLOWED_EVENTS 和后端 INSERT INTO events 核过（2026-11-17，部署线 db2bc661）。

export const FEATURES = [
  { key: 'home', name: '看自家宠物主页',
    signals: [
      { ev: 'pet_interact', core: true }, { ev: 'home_poke_pet', core: true },
      { ev: 'bench_view' }, { ev: 'pet_room_view' }, { ev: 'home_pet_swipe' }, { ev: 'home_story_tap' },
      { ev: 'home_bell_tap' }, { ev: 'home_checkin' }, { ev: 'home_checkin_kinds' }, { ev: 'home_decorate_enter' },
      { ev: 'home_decorate_save' }, { ev: 'scene_change' }, { ev: 'look_panel_open' }, { ev: 'bench_block_open' },
    ] },
  { key: 'daily', name: '日常',
    signals: [{ ev: 'post_publish' }, { ev: 'log_write' }, { ev: 'pet_daily_all_enter' }, { ev: 'pet_daily_first_compose' }, { ev: 'home_write_daily' }, { ev: 'post_edit_text' }],
    // 发一条日常＝pet_posts 里一行（source='user'）；post_publish 埋点和这一行是同一次，次数只取表。
    tables: [{ table: 'pet_posts', core: true }, { table: 'pet_logs' }] },
  { key: 'boarding', name: '照护卡',
    signals: [{ ev: 'boarding_card_created', core: true, src: 'boarding' }, { ev: 'boarding_share' }],
    tables: [{ table: 'boarding_tokens' }] },
  { key: 'persona', name: '性格卡',
    signals: [
      { ev: 'persona_quiz_enter', core: true }, { ev: 'quiz_confirm', core: true },
      { ev: 'persona_report_view' }, { ev: 'persona_report_enter' }, { ev: 'quiz_confirm_show' }, { ev: 'persona_create_tap' },
      { ev: 'persona_along_open' }, { ev: 'persona_along_save' }, { ev: 'persona_along_fail' }, { ev: 'persona_along_preview' },
    ] },
  { key: 'assistant', name: '问 AI',
    signals: [
      { ev: 'assistant_ask', core: true }, { ev: 'pet_voice_ask', core: true },
      { ev: 'assistant_view' }, { ev: 'assistant_entry' }, { ev: 'assistant_fill' }, { ev: 'assistant_rate' }, { ev: 'assistant_goto' },
      { ev: 'assistant_retry' }, { ev: 'assistant_record' }, { ev: 'assistant_voice_input' }, { ev: 'assistant_memory_list' },
      { ev: 'pet_voice_view' },
    ] },
  { key: 'skill', name: '本领小动画',
    signals: [
      { ev: 'skill_make_start', core: true },
      { ev: 'teach_trick_open' }, { ev: 'skill_make_open' }, { ev: 'skill_make_done' }, { ev: 'skill_make_fail' },
      { ev: 'skill_make_blocked' }, { ev: 'trick_wish' }, { ev: 'pet_skills_save' },
    ] },
  { key: 'family', name: '一家人',
    signals: [
      // 打卡：后端 api/pet/checkin.js 记一条（source=pet_checkin，payload.role 区分主人 / 家人），前端也记一条点击。
      //   「一家人」只数家人打的卡（主人自己打卡算在 home 里），次数只取后端那条。
      { ev: 'family_checkin', core: true, src: 'pet_checkin', cond: 'not_owner_role' },
      { ev: 'family_record_add', core: true }, { ev: 'family_due_done', core: true },
      { ev: 'family_settings_open' }, { ev: 'family_due_pref' }, { ev: 'family_leave_tap' },
      { ev: 'profile_co_pet_tap' }, { ev: 'home_co_pet_tap' },
      { ev: 'family_request_tag' }, { ev: 'family_request_link' }, { ev: 'family_invite' }, { ev: 'family_approve' },
      { ev: 'family_reject' }, { ev: 'family_leave' }, { ev: 'family_remove' },
    ],
    tables: [{ table: 'pet_members' }] },
  { key: 'tag', name: '身份牌',
    signals: [
      // 绑牌：后端 api/tag/index.js 记一条（source=pet_tag），前端也记一条；次数只取后端那条。
      { ev: 'tag_bound', core: true, src: 'pet_tag' }, { ev: 'tag_bound' }, { ev: 'tag_bound_already_mine' },
      { ev: 'tag_buy_open' }, { ev: 'tag_buy_scan' }, { ev: 'tag_buy_shop' }, { ev: 'unlock_bind_cta' }, { ev: 'unlock_shop_cta' },
      { ev: 'perks_tap' }, { ev: 'tag_unbound' }, { ev: 'tag_lost' },
    ] },
  { key: 'reminder', name: '提醒',
    signals: [
      { ev: 'petdata_reminder_add', core: true },
      { ev: 'reminder_shown' }, { ev: 'reminder_topic' }, { ev: 'petdata_reminder_open' }, { ev: 'petdata_reminder_stop' },
    ],
    tables: [{ table: 'pet_reminders' }] }, // 站内看过（read_at）
  { key: 'petdata', name: '养宠数据',
    signals: [
      { ev: 'petdata_save', core: true }, { ev: 'petdata_daily', core: true },
      { ev: 'petdata_view' }, { ev: 'petdata_delete' }, { ev: 'petdata_hseg' }, { ev: 'petdata_poop_open' }, { ev: 'petdata_poop_add' },
      { ev: 'bench_due_done' },
    ] },
  { key: 'create', name: '做形象（点生成 / 重画）',
    signals: [
      { ev: 'click_generate', core: true }, { ev: 'reroll_click', core: true },
      { ev: 'candidate_shown' }, { ev: 'card_photo_pick' }, { ev: 'candidate_version_pick' }, { ev: 'guess_confirm' },
    ] },
  { key: 'shop', name: '商店',
    signals: [
      { ev: 'checkout_start', core: true },
      { ev: 'product_view' }, { ev: 'add_to_cart' }, { ev: 'merch_interest' }, { ev: 'clothing_want' },
      { ev: 'mockup_try' }, { ev: 'nfc_pick_pet' },
    ] },
  { key: 'share', name: '分享出去',
    signals: [
      { ev: 'share_to_chat', core: true }, { ev: 'share_to_timeline', core: true }, { ev: 'save_poster', core: true },
      { ev: 'share_tap' }, { ev: 'share_who_open' }, { ev: 'gift_card_sent' },
    ] },
  { key: 'visit', name: '看别人家宠物',
    signals: [
      { ev: 'visitor_interact', core: true }, { ev: 'pet_follow', core: true },
      { ev: 'visitor_load', cond: 'visit_other' }, { ev: 'nearby_view_pet' }, { ev: 'official_pet_follow' },
    ] },
  { key: 'social', name: '心心 / 评论',
    signals: [
      { ev: 'post_like', core: true }, { ev: 'post_comment', core: true },
      { ev: 'post_fav' }, { ev: 'social_tab' }, { ev: 'inbox_view' }, { ev: 'echo_open' },
    ] },
];

// 启动时自查一遍：名字只许小写字母数字下划线（会拼进 SQL 字面量）、key 不重复。
(function selfCheck() {
  const keys = new Set();
  for (const f of FEATURES) {
    if (!/^[a-z_]+$/.test(f.key) || keys.has(f.key)) throw new Error('功能表 key 不对：' + f.key);
    keys.add(f.key);
    for (const s of f.signals) {
      if (!/^[a-z0-9_]+$/.test(s.ev)) throw new Error('功能表事件名不对：' + s.ev);
      if (s.src && !/^[a-z0-9_]+$/.test(s.src)) throw new Error('功能表 source 不对：' + s.src);
      if (s.cond && !/^[a-z_]+$/.test(s.cond)) throw new Error('功能表条件名不对：' + s.cond);
    }
  }
})();

export const FEATURE_KEYS = FEATURES.map((f) => f.key);

export default { FEATURES, FEATURE_KEYS };
