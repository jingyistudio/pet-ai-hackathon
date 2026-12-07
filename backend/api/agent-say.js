/**
 * POST /api/agent/say：outbound / departure / after 三个时刻（docs/API.md 第二节）。
 * 选路是规则（lib/walk-agent/recommend.js），提醒查公共数据和规定条文；
 * 没有接大模型，回话由模板拼出，返回 writer: 'rules'。
 */
import { json, readJson } from '../lib/http.js';
import { httpError } from '../lib/errors.js';
import { validateProfile } from '../../shared/memory/profile.js';
import { loadCatalog } from '../lib/walk-agent/catalog.js';
import { recommend } from '../lib/walk-agent/recommend.js';
import { clinicReminder, leashHoursReminder } from '../lib/walk-agent/reminders.js';
import { afterReport, departureCards, outboundReply, routeSummary } from '../lib/walk-agent/compose.js';
import { loadPublicData } from '../lib/public-data/index.js';

/** 门诊按这个地点查；路线都在良渚街道。 */
const AREA = '良渚';
const BANDS = ['short', 'mid', 'long'];
const ROUTE_ID = /^route_[a-z_]{1,40}$/;

const bad = (/** @type {string} */ msg) => httpError(400, 'invalid_request', msg);
const isObj = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 50) : []);

/** @param {unknown} v */
function parseNow(v) {
  if (v === undefined) return new Date().toISOString();
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw bad('now：要 ISO 8601 时间');
  return v;
}

/**
 * 计时调用一个工具，结果和耗时一起记进 tool_calls。
 * @template T
 * @param {{ name: string, label: string, ok: boolean, ms: number }[]} calls
 * @param {string} name @param {string} label @param {() => T} fn
 * @returns {T}
 */
function timed(calls, name, label, fn) {
  const t0 = performance.now();
  try {
    const out = fn();
    calls.push({ name, label, ok: true, ms: Math.round((performance.now() - t0) * 10) / 10 });
    return out;
  } catch (err) {
    calls.push({ name, label, ok: false, ms: Math.round((performance.now() - t0) * 10) / 10 });
    throw err;
  }
}

/** 出处去重：同类型、同名、同记录只留一条。 */
const dedupe = (/** @type {any[]} */ sources) => {
  const seen = new Set();
  return sources.filter((s) => {
    const key = `${s.type}|${s.name}|${s.record_id ?? ''}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
};

/** @param {Record<string, unknown>} body @param {any} profile */
function outbound(body, profile) {
  if (!BANDS.includes(/** @type {string} */ (body.walk_distance))) throw bad('walk_distance：只能是 short / mid / long');
  const now = parseNow(body.now);
  const prefs = isObj(body.preferences) ? /** @type {Record<string, unknown>} */ (body.preferences) : {};
  /** @type {{ name: string, label: string, ok: boolean, ms: number }[]} */
  const calls = [];
  const input = {
    profile, walk_distance: /** @type {any} */ (body.walk_distance),
    prefer_water: body.prefer_water === true, save_effort: body.save_effort === true,
    preferences: { liked_route_ids: strings(prefs.liked_route_ids), avoid_route_ids: strings(prefs.avoid_route_ids) },
  };
  const pick = timed(calls, 'query_routes', '查路线', () => recommend(input, loadCatalog()));
  const data = timed(calls, 'query_public_data', '查公共数据', () => loadPublicData());
  const clinic = clinicReminder(data, AREA);
  const timeNote = leashHoursReminder(now);
  const excluded = pick.scored.filter((s) => s.excluded);

  const routes = pick.main ? [routeSummary(pick.main, false), ...pick.alternates.map((s) => routeSummary(s, true))] : [];
  const facts = [timeNote, clinic].filter(Boolean).map((f) => ({ kind: f.kind, text: f.text, sources: f.sources }));
  const recent = Array.isArray(body.recent_walks) ? body.recent_walks.filter(isObj)[0] : null;
  if (recent && typeof recent.route_name === 'string' && typeof recent.id === 'string') {
    const rating = recent.rating === 'good' ? '评了「好」' : recent.rating === 'bad' ? '评了「不好」' : '还没评';
    facts.push({ kind: 'memory', text: `上次走的是${recent.route_name}，你${rating}。`, sources: [{ type: 'walk_record', name: '本机遛狗记录', record_id: recent.id }] });
  }
  const notices = [...new Set([...(input.prefer_water ? ['是否允许下水以现场告示为准'] : []), ...(pick.main?.route.notices ?? [])])];

  return {
    moment: 'outbound',
    reply: pick.main ? outboundReply(profile, pick.main, excluded, timeNote) : '暂时没有符合这些条件的路线，可以调整偏好后再看看。',
    facts, routes, notices,
    sources: dedupe([...routes.flatMap((r) => r.sources), ...facts.flatMap((f) => f.sources)]),
    fallback: false,
    writer: 'rules',
    tool_calls: calls,
    trace: pick.trace,
    evidence: { now, clinic: clinic?.record ?? null, leash_hours: timeNote?.record ?? null },
  };
}

/** @param {Record<string, unknown>} body @param {any} profile */
function departure(body, profile) {
  const id = body.route_id;
  if (typeof id !== 'string' || !ROUTE_ID.test(id)) throw bad('route_id：路线编号不合法');
  const now = parseNow(body.now);
  /** @type {{ name: string, label: string, ok: boolean, ms: number }[]} */
  const calls = [];
  const route = timed(calls, 'query_routes', '查路线', () => loadCatalog().find((r) => r.id === id));
  if (!route) throw httpError(404, 'not_found', `没有这条路线：${id}`);
  if (!route.recommendation_eligible) throw httpError(409, 'view_only', route.access_note);
  const data = timed(calls, 'query_public_data', '查公共数据', () => loadPublicData());
  const cards = departureCards(profile, route, leashHoursReminder(now), clinicReminder(data, AREA));
  return { moment: 'departure', route_id: id, cards, sources: dedupe(cards.flatMap((c) => c.sources)), fallback: false, writer: 'rules', tool_calls: calls };
}

/** @param {Record<string, unknown>} body @param {any} profile */
function after(body, profile) {
  const w = /** @type {Record<string, unknown>} */ (isObj(body.walk) ? body.walk : {});
  if (typeof w.id !== 'string' || typeof w.route_name !== 'string' || typeof w.duration_min !== 'number' || typeof w.distance_m !== 'number') {
    throw bad('walk：要有 id、route_name、duration_min、distance_m');
  }
  const walk = { id: w.id, route_name: w.route_name, duration_min: w.duration_min, distance_m: w.distance_m };
  const report = afterReport(profile, walk, strings(body.seen_card_ids).length);
  return {
    moment: 'after', report, fallback: false, writer: 'rules', tool_calls: [],
    sources: [{ type: 'walk_record', name: `本机遛狗记录：${walk.route_name}`, record_id: walk.id }],
    ...(w.simulated === true ? { simulated: true } : {}),
  };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {any} res 已经过 decorateRes
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') throw httpError(405, 'method_not_allowed', '只支持 POST');
  const body = await readJson(req);
  if (!isObj(body)) throw bad('请求体要是对象');
  const b = /** @type {Record<string, unknown>} */ (body);
  const checked = validateProfile(b.profile);
  if (!checked.ok) throw bad(`profile 不合法：${checked.errors.join('；')}`);
  const run = { outbound, departure, after }[/** @type {string} */ (b.moment)];
  if (!run) throw bad('moment：只能是 outbound / departure / after');
  return json(res, 200, run(b, checked.profile), req);
}
