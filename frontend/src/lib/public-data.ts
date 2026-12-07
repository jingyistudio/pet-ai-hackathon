export interface PublicDataset {
  id: string;
  title: string;
  area: string;
  scope: 'platform_preview' | 'published_list';
  record_count: number;
  catalog_total: number | null;
  fetched_at: string;
  platform: string;
  note: string;
  source: { name: string; provider: string; url: string; date: string };
  rows: { label: string; value: string }[];
}

interface RouteCandidate {
  id: number;
  name: string;
  source_title: string;
  source_url: string | null;
  status: 'linked_reference' | 'missing_reference';
  note: string;
}

const object = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function isDataset(v: unknown): v is PublicDataset {
  if (!object(v) || !object(v.source) || !Array.isArray(v.rows)) return false;
  const src = v.source;
  return [v.id, v.title, v.area, v.platform, v.note, v.fetched_at, src.name, src.provider, src.url].every(text)
    && /^https?:\/\//i.test(String(src.url)) && typeof src.date === 'string'
    && (v.scope === 'platform_preview' || v.scope === 'published_list')
    && count(v.record_count) && (v.catalog_total === null || count(v.catalog_total))
    && v.rows.every((r) => object(r) && text(r.label) && text(r.value));
}

export function parsePublicDatasets(data: unknown) {
  if (!object(data) || !text(data.attribution) || !Array.isArray(data.datasets) || !data.datasets.every(isDataset)) {
    throw new Error('公开资料的返回格式有误');
  }
  const candidates = data.route_candidates ?? [];
  const validCandidate = (v: unknown): v is RouteCandidate => object(v)
    && count(v.id) && text(v.name) && typeof v.source_title === 'string' && text(v.note)
    && (v.status === 'linked_reference' ? text(v.source_url) && /^https?:\/\//i.test(v.source_url)
      : v.status === 'missing_reference' && v.source_url === null);
  if (!Array.isArray(candidates) || !candidates.every(validCandidate)) throw new Error('候选地点的返回格式有误');
  return { datasets: data.datasets, attribution: data.attribution, candidates };
}
