/**
 * 规则选路。每一步记进 trace：哪个输入 → 哪个字段 → 命中哪条规则 → 路线怎么变。
 * 页面「为什么推荐」和取证文件都读 trace。规则编号对应 docs/23-性格到路线规则表.md。
 * 规则只做筛选和排序；小号口吻的话由 compose.js 按选路结果拼出来，不反过来影响选路。
 */

/** @typedef {import('./catalog.js').CatalogRoute} CatalogRoute */
/** @typedef {import('../../../shared/memory/profile.js').Profile} Profile */
/** @typedef {'short' | 'mid' | 'long'} Band */
/**
 * @typedef {{ input: string, field: string, rule: string, effect: string }} TraceStep
 * @typedef {{ route: CatalogRoute, score: number, reasons: string[], excluded: string | null }} Scored
 */

const BANDS = /** @type {const} */ (['short', 'mid', 'long']);
export const BAND_LABEL = { short: '近一点（1.5 公里内）', mid: '中等（1.5–3 公里）', long: '远一点（3 公里以上）' };
const TAG_LABEL = { large_dogs: '大型犬', strangers: '陌生犬', crowds: '多狗聚集、人多' };

/** 避雷标签 → 路线属性。一个标签可以对应几种属性。 */
const AVOID_RULES = [
  { tag: 'large_dogs', trait: 'lawn_gathering', rule: 'docs/23 第 6 条：避雷「大型犬」→ 避开大型犬聚集的草坪' },
  { tag: 'strangers', trait: 'narrow', rule: 'docs/23 第 7 条：避雷「陌生犬」→ 避开窄巷这类必须迎面让行的路' },
  { tag: 'crowds', trait: 'lawn_gathering', rule: 'docs/23 第 8 条：避雷「多狗聚集」→ 避开草坪聚会热区' },
  { tag: 'crowds', trait: 'crowded', rule: 'docs/23 第 8 条：避雷「多狗聚集」→ 避开商圈等人多的路段' },
];

/**
 * @param {Band} band @param {Profile['age_stage']} age
 * @returns {Band}
 */
function adjustBand(band, age) {
  if (age !== 'puppy' && age !== 'senior') return band;
  return BANDS[Math.max(0, BANDS.indexOf(band) - 1)];
}

/**
 * @param {{
 *   profile: Profile, walk_distance: Band, prefer_water?: boolean, save_effort?: boolean,
 *   preferences?: { liked_route_ids?: string[], avoid_route_ids?: string[] },
 * }} input
 * @param {CatalogRoute[]} catalog
 * @returns {{ main: Scored | null, alternates: Scored[], band: Band, trace: TraceStep[], scored: Scored[] }}
 */
export function recommend(input, catalog) {
  const { profile, prefer_water = false, save_effort = false } = input;
  const liked = new Set(input.preferences?.liked_route_ids ?? []);
  const disliked = new Set(input.preferences?.avoid_route_ids ?? []);
  /** @type {TraceStep[]} */
  const trace = [];

  const band = adjustBand(input.walk_distance, profile.age_stage);
  trace.push({
    input: `想走多远：${BAND_LABEL[input.walk_distance]}`,
    field: 'walk_distance',
    rule: '距离档口径（docs/API.md 第二节）',
    effect: band === input.walk_distance ? `只在「${BAND_LABEL[band]}」里优先挑` : `改在「${BAND_LABEL[band]}」里挑`,
  });
  if (band !== input.walk_distance) {
    trace.push({
      input: `年龄段：${profile.age_stage === 'puppy' ? '幼犬' : '老年犬'}`,
      field: 'profile.age_stage',
      rule: profile.age_stage === 'puppy' ? 'docs/23 第 10 条：幼犬短距、低刺激' : 'docs/23 第 11 条：老年犬平路短慢线',
      effect: '距离自动降一档',
    });
  }

  /** @type {Scored[]} */
  const scored = catalog.map((route) => ({ route, score: 0, reasons: [], excluded: null }));
  for (const s of scored) {
    if (s.route.recommendation_eligible === false) {
      s.excluded = s.route.access_note;
      trace.push({ input: s.route.name, field: 'recommendation_eligible', rule: '检查候选路段的携犬通行限制', effect: '仅供地图查看：' + s.excluded });
    }
  }

  for (const { tag, trait, rule } of AVOID_RULES) {
    if (!profile.avoid_tags.includes(/** @type {any} */ (tag))) continue;
    for (const s of scored) {
      if (s.excluded || !s.route.traits[/** @type {keyof import('./catalog.js').Traits} */ (trait)]) continue;
      s.excluded = `团队区域标签提示可能与「${TAG_LABEL[tag]}」冲突`;
      trace.push({ input: `避雷标签：${TAG_LABEL[tag]}`, field: 'profile.avoid_tags', rule, effect: `依团队区域预估避开「${s.route.name}」，现场情况待确认` });
    }
  }
  for (const s of scored) {
    if (s.excluded || !disliked.has(s.route.id)) continue;
    s.excluded = '上次你评了「不好」';
    trace.push({ input: '上次遛完评了「不好」', field: 'preferences.avoid_route_ids', rule: '遛后评价进偏好（docs/API.md 第一节第 5 条）', effect: `排除「${s.route.name}」` });
  }

  for (const s of scored) {
    const r = s.route;
    if (r.walk_distance === band) { s.score += 3; s.reasons.push(`${(r.distance_m / 1000).toFixed(1)} 公里，在你选的距离里`); }
    if (save_effort && r.save_effort) { s.score += 2; s.reasons.push('平路少台阶，主人省力'); }
    if (prefer_water && r.water) { s.score += 2; s.reasons.push('是水边路线'); }
    if (liked.has(r.id)) { s.score += 1; s.reasons.push('上次你评了「好」'); }
    if (profile.social_battery === 'low' && r.traits.quiet) { s.score += 1; s.reasons.push('团队暂列为安静候选，现场人流待确认'); }
    if (profile.social_battery === 'high' && r.traits.lawn_gathering) { s.score += 1; s.reasons.push('团队暂列为草坪社交候选，现场狗友情况待确认'); }
  }
  if (save_effort) trace.push({ input: '我想省力', field: 'save_effort', rule: '优先可核实的省力条件', effect: '坡度未核验，同分时选地图距离较短的路线' });
  if (prefer_water) trace.push({ input: '想去水边', field: 'prefer_water', rule: '水边优先，并必加「是否允许下水以现场告示为准」（docs/25）', effect: '水边路线加分' });
  if (profile.social_battery !== 'mid') {
    trace.push({
      input: `社交电量：${profile.social_battery === 'low' ? '低' : '高'}`,
      field: 'profile.social_battery',
      rule: profile.social_battery === 'low' ? 'docs/23 第 4 条：电量低走人少支路' : 'docs/23 第 1 条：电量高可去有狗的草坪',
      effect: profile.social_battery === 'low' ? '人少的路线加分' : '有草坪的路线加分',
    });
  }

  const order = (/** @type {Scored} */ a, /** @type {Scored} */ b) =>
    b.score - a.score || (save_effort ? a.route.distance_m - b.route.distance_m : 0);
  const allowed = scored.filter((s) => !s.excluded).sort(order);
  if (!allowed.length) {
    trace.push({ input: '没有符合本次条件的候选路线', field: 'routes', rule: '保留避让与负面评价', effect: '本次不推荐路线' });
    return { main: null, alternates: [], band, trace, scored };
  }
  const inBand = allowed.filter((s) => s.route.walk_distance === band);
  const main = inBand[0] ?? allowed[0];
  if (main.route.walk_distance !== band) {
    main.reasons.unshift(`你选的「${BAND_LABEL[band]}」里没有合适的，换成这条`);
    trace.push({ input: `想走多远：${BAND_LABEL[band]}`, field: 'walk_distance', rule: '所选距离档里的路线都被排除时，换最接近的一条', effect: `改推「${main.route.name}」` });
  }
  const alternates = allowed.filter((s) => s !== main).slice(0, 1);
  trace.push({ input: '综合打分', field: 'score', rule: '距离 3 分、省力 2 分、水边 2 分、评过好 1 分、电量匹配 1 分', effect: `主推「${main.route.name}」（${main.score} 分）${alternates[0] ? `，备选「${alternates[0].route.name}」（${alternates[0].score} 分）` : ''}` });

  return { main, alternates, band, trace, scored };
}
