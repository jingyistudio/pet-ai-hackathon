/**
 * 把选路结果和提醒拼成小号口吻的话、路上的事件卡、遛后战报。
 * 这里是规则模板，没有调用大模型；返回里 writer 写 'rules'，页面据此标「规则生成」。
 */

/** @typedef {import('./recommend.js').Scored} Scored */
/** @typedef {import('../../../shared/format/sources.js').Source} Source */

/** @param {Scored} s */
const km = (s) => `${(s.route.distance_m / 1000).toFixed(1)} 公里`;

/**
 * @param {Scored} s @param {boolean} alternate
 */
export function routeSummary(s, alternate) {
  const r = s.route;
  return {
    id: r.id, name: r.name, walk_distance: r.walk_distance, distance_m: r.distance_m, duration_min: r.duration_min,
    water: r.water, save_effort: r.save_effort, alternate, direction: r.direction,
    geometry_version: r.geometry_version, path_source: r.path_source,
    why: s.reasons.join('；') || '其余路线都不合适时的备选',
    notices: r.notices, sources: r.sources,
  };
}

/**
 * @param {{ name: string, voice: string }} profile
 * @param {Scored} main
 * @param {Scored[]} excluded 被避雷排除的路线
 * @param {{ text: string } | null} timeNote
 */
export function outboundReply(profile, main, excluded, timeNote) {
  const parts = [`我是${profile.name}。建议走「${main.route.name}」，${km(main)}，大约 ${main.route.duration_min} 分钟`];
  const reason = main.reasons.find((r) => !r.includes('在你选的距离里'));
  if (reason) parts[0] += `，${reason}`;
  if (excluded[0]) parts.push(`这次先跳过「${excluded[0].route.name}」，${excluded[0].excluded}`);
  if (timeNote) parts.push('出门前先看看当地对犬只和时段的要求');
  return `${parts.join('。')}。${profile.voice}`;
}

/**
 * 路上的事件卡，按沿路米数排。真实数据的卡不带 simulated；写死的社交事件标模拟。
 * @param {{ avoid_tags: string[] }} profile
 * @param {{ distance_m: number }} route
 * @param {{ text: string, sources: Source[] } | null} timeNote
 * @param {{ text: string, sources: Source[] } | null} clinic
 */
export function departureCards(profile, route, timeNote, clinic) {
  const at = (/** @type {number} */ f) => Math.round(route.distance_m * f);
  const cards = [];
  if (timeNote) cards.push({ kind: 'time_reminder', title: '还没到 19:00', text: timeNote.text, trigger_at_m: 0, sources: timeNote.sources });
  cards.push({ kind: 'same_route', title: '同路缘分', text: '前面那只柯基昨晚也走过这条路（模拟事件，不是真实用户）。', trigger_at_m: at(0.25), simulated: true, sources: [] });
  if (profile.avoid_tags.includes('large_dogs')) {
    cards.push({
      kind: 'avoid_alert', title: '前面可能有大狗', text: '猜前面草坪有大狗狗，咱靠边走，远远看一眼就好（模拟事件）。', trigger_at_m: at(0.45), simulated: true,
      sources: [{ type: 'web', name: 'Westgarth 等 2010：牵引状态下狗与狗的互动', provider: 'PMC', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7132425' }],
    });
  }
  if (clinic) cards.push({ kind: 'clinic_nearby', title: '犬伤门诊记一下', text: clinic.text, trigger_at_m: at(0.7), sources: clinic.sources });
  return cards.map((c, i) => ({ id: `card_${i + 1}`, ...c }));
}

/**
 * @param {{ name: string }} profile
 * @param {{ id: string, route_name: string, duration_min: number, distance_m: number, started_at?: string }} walk
 * @param {number} seen 路上看过几张卡
 */
export function afterReport(profile, walk, seen) {
  const distance = `${(walk.distance_m / 1000).toFixed(1)} 公里`;
  return {
    title: `和${profile.name}走完了${walk.route_name}`,
    text: `今晚走了 ${distance}、${walk.duration_min} 分钟，路上遇到 ${seen} 件事。这条路我记住了，下次你说「今天怎么遛」我会参考它。`,
    highlights: [`${distance} · ${walk.duration_min} 分钟`, `路上遇到 ${seen} 件事`, '评一下「好 / 不好」，下次推荐会用上'],
  };
}
