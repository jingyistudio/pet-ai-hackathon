/**
 * 幕后面板（Q4）：每一步显示四样——用了哪些公共数据、Agent 调了哪些工具、出处、哪些是模拟或示例。
 * 只从接口返回里取，不编：没有 tool_calls 就明说没有真调用。
 */
import { formatSource } from '../../../shared/format/sources.js';
import { labelsFor } from '../../../shared/format/labels.js';
import type { Flags, Source, ToolCall } from './types';

export type StepKey = 'outbound' | 'departure' | 'route' | 'after' | 'trips' | 'asr';

export interface CallInfo {
  step: StepKey;
  origin: 'api' | 'mock';
  fallbackReason: string | null;
  ms: number;
  data: unknown;
}

export interface FormattedSource {
  text: string;
  href: string | null;
}

export interface LabeledItem {
  text: string;
  labels: string[];
}

export interface BackstageView {
  title: string;
  originText: string;
  publicData: FormattedSource[];
  tools: ToolCall[];
  /** mock 里写的 tool_calls 是示例，页面要标出来，不能当成真调用 */
  toolsAreSample: boolean;
  toolNote: string | null;
  sources: FormattedSource[];
  labeled: LabeledItem[];
}

const STEP_TITLES: Record<StepKey, string> = {
  outbound: '出门前：今天怎么遛',
  departure: '出发：路上的事件卡',
  route: '路线坐标',
  after: '遛后：战报',
  trips: '周末远行',
  asr: '录音转文字',
};

/** 公共数据、高德、规定算「公共数据」；网页资料、路线帖、遛狗记录只进出处列表。 */
const PUBLIC_TYPES = new Set(['public_data', 'amap', 'regulation']);

const FALLBACK_TEXT: Record<string, string> = {
  not_found: '接口还没就绪',
  http_404: '接口还没就绪',
  network: '连不上本机后端',
  timeout: '接口超时',
  not_configured: '后端没配密钥',
  upstream_failed: '上游服务失败',
};

/** docs/API.md：name 只有这两个；接口没给 label 时用这里的中文。 */
const TOOL_LABELS: Record<string, string> = {
  query_public_data: '查公共数据',
  query_routes: '查路线',
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** 递归收集所有 sources 数组里的出处（按类型＋名称去重，保持先后）。 */
export function collectSources(data: unknown): Source[] {
  const seen = new Map<string, Source>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    for (const [key, value] of Object.entries(v)) {
      if (key === 'sources' && Array.isArray(value)) {
        for (const s of value) {
          if (isObj(s) && typeof s.name === 'string' && s.name) seen.set(`${String(s.type)}|${s.name}`, s as unknown as Source);
        }
      } else if (typeof value === 'object') {
        walk(value);
      }
    }
  };
  walk(data);
  return [...seen.values()];
}

function format(list: Source[]): FormattedSource[] {
  return list.map((s) => formatSource(s)).filter((x): x is FormattedSource => x !== null);
}

/** 带「模拟 / 示例 / 历史统计」标签的条目，外加「路线形状为示意」。 */
export function collectLabeled(data: unknown): LabeledItem[] {
  const out: LabeledItem[] = [];
  if (!isObj(data)) return out;
  if (labelsFor(data as Flags).length) out.push({ text: '整份返回', labels: labelsFor(data as Flags) });
  const groups: Array<[unknown, (x: Obj) => string]> = [
    [data.facts, (x) => String(x.text ?? '')],
    [data.routes, (x) => String(x.name ?? '')],
    [data.cards, (x) => `${String(x.title ?? '')}：${String(x.text ?? '')}`],
    [data.items, (x) => String(x.name ?? '')],
  ];
  for (const [items, name] of groups) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!isObj(item)) continue;
      const labels = labelsFor(item as Flags);
      if (labels.length) out.push({ text: name(item), labels });
    }
  }
  if (data.path_source === 'sketch') out.push({ text: `${String(data.name ?? '路线')}：路线形状为示意`, labels: ['示意'] });
  return out;
}

export function deriveBackstage(call: CallInfo): BackstageView {
  const data = isObj(call.data) ? call.data : {};
  const all = collectSources(data);
  const tools = (Array.isArray(data.tool_calls) ? data.tool_calls.filter(isObj) : [])
    .filter((t) => typeof t.name === 'string')
    .map((t): ToolCall => ({
      name: String(t.name),
      label: typeof t.label === 'string' && t.label ? t.label : TOOL_LABELS[String(t.name)] ?? String(t.name),
      ok: typeof t.ok === 'boolean' ? t.ok : undefined,
      ms: typeof t.ms === 'number' ? t.ms : undefined,
    }));
  const isAgent = call.step === 'outbound' || call.step === 'departure' || call.step === 'after';
  let toolNote: string | null = null;
  if (isAgent && call.origin === 'mock') toolNote = tools.length ? '以上是示例，这一步没有真调用 Agent' : '示例数据，这一步没有真调用 Agent';
  else if (isAgent && data.fallback === true) toolNote = '大模型没答上，这次是写好的兜底文案';
  else if (isAgent && tools.length === 0) toolNote = '接口没返回工具调用记录';
  const reason = call.fallbackReason ? FALLBACK_TEXT[call.fallbackReason] ?? call.fallbackReason : null;
  return {
    title: STEP_TITLES[call.step],
    originText: call.origin === 'api' ? `本机接口，${call.ms} 毫秒` : reason ? `示例数据（${reason}，退回 mock）` : '示例数据（公开版只读 mock）',
    publicData: format(all.filter((s) => PUBLIC_TYPES.has(s.type))),
    tools,
    toolsAreSample: call.origin === 'mock',
    toolNote,
    sources: format(all),
    labeled: collectLabeled(data),
  };
}
