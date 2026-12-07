/**
 * 接口返回是不可信输入：在这里校验一次，页面拿到的都是类型齐全的对象。
 * 整体结构不对时抛 ParseError；单条事实、路线、卡片缺字段时丢掉那一条（没有出处名称的出处也丢掉）。
 */
import type {
  After, Departure, EventCard, Fact, Flags, LngLat, Outbound, RouteDetail, RouteSummary, Source, ToolCall, TraceStep, Trip, Trips, WalkDistance,
} from './types';

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParseError';
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const DISTANCES: WalkDistance[] = ['short', 'mid', 'long'];
const distance = (v: unknown): WalkDistance => (DISTANCES.includes(v as WalkDistance) ? (v as WalkDistance) : 'short');

function root(data: unknown, what: string): Obj {
  if (!isObj(data)) throw new ParseError(`${what}：返回的不是对象`);
  return data;
}

function flags(o: Obj): Flags {
  const f: Flags = {};
  if (o.simulated === true) f.simulated = true;
  if (o.sample === true) f.sample = true;
  if (o.historical === true) f.historical = true;
  return f;
}

export function parseSources(v: unknown): Source[] {
  return list(v)
    .filter((s) => typeof s.name === 'string' && s.name.length > 0)
    .map((s) => {
      const out: Source = { type: str(s.type, 'web') as Source['type'], name: str(s.name) };
      for (const key of ['provider', 'date', 'url', 'record_id'] as const) {
        if (typeof s[key] === 'string' && s[key]) out[key] = s[key] as string;
      }
      return out;
    });
}

function parseToolCalls(v: unknown): ToolCall[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return list(v)
    .filter((t) => typeof t.name === 'string')
    .map((t) => ({ name: str(t.name), label: str(t.label) || undefined, ok: typeof t.ok === 'boolean' ? t.ok : undefined, ms: typeof t.ms === 'number' ? t.ms : undefined }));
}

function sayBase(o: Obj) {
  return {
    ...flags(o),
    sources: parseSources(o.sources),
    fallback: o.fallback === true,
    tool_calls: parseToolCalls(o.tool_calls),
    ...(typeof o.writer === 'string' && o.writer ? { writer: o.writer } : {}),
  };
}

function parseTrace(v: unknown): TraceStep[] {
  return list(v)
    .filter((t) => str(t.input) && str(t.effect))
    .map((t) => ({ input: str(t.input), field: str(t.field), rule: str(t.rule), effect: str(t.effect) }));
}

function parseFact(f: Obj): Fact | null {
  if (!str(f.text)) return null;
  return { ...flags(f), kind: str(f.kind, 'rule'), text: str(f.text), sources: parseSources(f.sources) };
}

function parseRouteSummary(r: Obj): RouteSummary | null {
  if (!str(r.id) || !str(r.name)) return null;
  return {
    ...flags(r),
    id: str(r.id),
    name: str(r.name),
    walk_distance: distance(r.walk_distance),
    distance_m: num(r.distance_m),
    duration_min: num(r.duration_min),
    water: r.water === true,
    save_effort: r.save_effort === true,
    alternate: r.alternate === true,
    why: str(r.why),
    notices: withWaterNotice(strings(r.notices), r.water === true),
    sources: parseSources(r.sources),
  };
}

const notNull = <T>(x: T | null): x is T => x !== null;

/** 红线：水边一定显示这句。接口漏了也由前端补上。 */
export const WATER_NOTICE = '是否允许下水以现场告示为准';

export function withWaterNotice(notices: string[], water: boolean): string[] {
  if (!water || notices.some((n) => n.includes(WATER_NOTICE))) return notices;
  return [WATER_NOTICE, ...notices];
}

/** preferWater：这次请求选了水边，整页提醒也必须带下水那句。 */
export function parseOutbound(data: unknown, preferWater = false): Outbound {
  const o = root(data, '出门前');
  if (!str(o.reply)) throw new ParseError('出门前：缺少 reply');
  const routes = list(o.routes).map(parseRouteSummary).filter(notNull);
  return {
    ...sayBase(o),
    moment: 'outbound',
    reply: str(o.reply),
    facts: list(o.facts).map(parseFact).filter(notNull),
    routes,
    notices: withWaterNotice(strings(o.notices), preferWater || routes.some((r) => r.water)),
    trace: parseTrace(o.trace),
  };
}

function parseCard(c: Obj): EventCard | null {
  if (!str(c.id) || !str(c.text)) return null;
  return {
    ...flags(c),
    id: str(c.id),
    kind: str(c.kind, 'scent_note'),
    title: str(c.title, '路上'),
    text: str(c.text),
    trigger_at_m: Math.max(0, num(c.trigger_at_m)),
    sources: parseSources(c.sources),
  };
}

export function parseDeparture(data: unknown): Departure {
  const o = root(data, '出发时');
  return {
    ...sayBase(o),
    moment: 'departure',
    route_id: str(o.route_id),
    cards: list(o.cards).map(parseCard).filter(notNull).sort((a, b) => a.trigger_at_m - b.trigger_at_m),
  };
}

export function parseAfter(data: unknown): After {
  const o = root(data, '遛后');
  const r = isObj(o.report) ? o.report : null;
  if (!r || !str(r.text)) throw new ParseError('遛后：缺少 report.text');
  return { ...sayBase(o), moment: 'after', report: { title: str(r.title, '今天的战报'), text: str(r.text), highlights: strings(r.highlights) } };
}

function isLngLat(p: unknown): p is LngLat {
  return Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n));
}

export function parseRoute(data: unknown): RouteDetail {
  const o = root(data, '路线');
  const path = Array.isArray(o.path) ? o.path.filter(isLngLat) : [];
  if (path.length < 2) throw new ParseError('路线：坐标点少于 2 个');
  if (!(num(o.distance_m) > 0)) throw new ParseError('路线：distance_m 要大于 0');
  return {
    ...flags(o),
    id: str(o.id),
    name: str(o.name, '未命名路线'),
    walk_distance: distance(o.walk_distance),
    distance_m: num(o.distance_m),
    duration_min: num(o.duration_min),
    water: o.water === true,
    save_effort: o.save_effort === true,
    path,
    path_source: str(o.path_source, 'sketch'),
    geometry_version: typeof o.geometry_version === 'string' ? o.geometry_version : undefined,
    recommendation_eligible: typeof o.recommendation_eligible === 'boolean' ? o.recommendation_eligible : undefined,
    access_note: typeof o.access_note === 'string' ? o.access_note : undefined,
    waypoints: list(o.waypoints)
      .filter((w) => str(w.name) && typeof w.lng === 'number' && typeof w.lat === 'number')
      .map((w) => ({ name: str(w.name), lng: w.lng as number, lat: w.lat as number })),
    notices: withWaterNotice(strings(o.notices), o.water === true),
    sources: parseSources(o.sources),
  };
}

function parseTrip(t: Obj): Trip | null {
  if (!str(t.id) || !str(t.name)) return null;
  return {
    ...flags(t),
    id: str(t.id),
    name: str(t.name),
    kind: str(t.kind, 'hike'),
    area: str(t.area),
    drive_time: str(t.drive_time),
    pet_rules: str(t.pet_rules, '需确认'),
    facilities: strings(t.facilities),
    water: t.water === true,
    notices: withWaterNotice(strings(t.notices), t.water === true),
    sources: parseSources(t.sources),
  };
}

export function parseTrips(data: unknown): Trips {
  const o = root(data, '周末远行');
  return { ...flags(o), items: list(o.items).map(parseTrip).filter(notNull), notices: strings(o.notices) };
}

export function parseAsrText(data: unknown): string {
  const text = str(root(data, '录音转文字').text).trim();
  if (!text) throw new ParseError('录音转文字：没有识别出文字');
  return text;
}
