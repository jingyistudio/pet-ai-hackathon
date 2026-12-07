/** 接口返回的形状，字段以 docs/API.md 为准。 */
import type { Source } from '../../../shared/format/sources.js';

export type { Source };
export type WalkDistance = 'short' | 'mid' | 'long';

export interface Flags {
  simulated?: boolean;
  sample?: boolean;
  historical?: boolean;
}

export type FactKind = 'weather' | 'crowd' | 'clinic' | 'rule' | 'safety' | 'memory';

export interface Fact extends Flags {
  kind: FactKind | string;
  text: string;
  sources: Source[];
}

export interface RouteSummary extends Flags {
  id: string;
  name: string;
  walk_distance: WalkDistance;
  distance_m: number;
  duration_min: number;
  water: boolean;
  save_effort: boolean;
  alternate: boolean;
  why: string;
  notices: string[];
  sources: Source[];
}

export interface ToolCall {
  name: string;
  label?: string;
  ok?: boolean;
  ms?: number;
}

export interface SayBase extends Flags {
  moment: 'outbound' | 'departure' | 'after';
  sources: Source[];
  fallback: boolean;
  tool_calls?: ToolCall[];
  /** 'rules'：后端按规则模板写的话，没调大模型 */
  writer?: string;
}

/** 选路过程的一步：哪个输入 → 哪个字段 → 命中哪条规则 → 路线怎么变 */
export interface TraceStep {
  input: string;
  field: string;
  rule: string;
  effect: string;
}

export interface Outbound extends SayBase {
  moment: 'outbound';
  reply: string;
  facts: Fact[];
  routes: RouteSummary[];
  notices: string[];
  trace: TraceStep[];
}

export type CardKind = 'same_route' | 'avoid_alert' | 'scent_note' | 'clinic_nearby' | 'time_reminder';

export interface EventCard extends Flags {
  id: string;
  kind: CardKind | string;
  title: string;
  text: string;
  trigger_at_m: number;
  sources: Source[];
}

export interface Departure extends SayBase {
  moment: 'departure';
  route_id: string;
  cards: EventCard[];
}

export interface After extends SayBase {
  moment: 'after';
  report: { title: string; text: string; highlights: string[] };
}

export type LngLat = [number, number];

export interface RouteDetail extends Flags {
  id: string;
  name: string;
  walk_distance: WalkDistance;
  distance_m: number;
  duration_min: number;
  water: boolean;
  save_effort: boolean;
  path: LngLat[];
  path_source: 'sketch' | 'amap' | string;
  geometry_version?: string;
  recommendation_eligible?: boolean;
  access_note?: string;
  waypoints: { name: string; lng: number; lat: number }[];
  notices: string[];
  sources: Source[];
}

export type TripKind = 'hotel' | 'food' | 'hike' | 'water';

export interface Trip extends Flags {
  id: string;
  name: string;
  kind: TripKind | string;
  area: string;
  drive_time: string;
  pet_rules: string;
  facilities: string[];
  water: boolean;
  notices: string[];
  sources: Source[];
}

export interface Trips extends Flags {
  items: Trip[];
  notices: string[];
}
