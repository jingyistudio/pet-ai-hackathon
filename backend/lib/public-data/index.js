/**
 * 公共数据查询入口：按类别和地点查，返回记录加出处。
 * 小号 Agent 的「查公共数据」工具（工单 06）调这里。数据在仓库根目录 data/，
 * 拿到全量后只替换那几个文件。
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DATA_DIR = fileURLToPath(new URL('../../../data/', import.meta.url));

const CLINIC_FILES = ['dog-bite-clinics.json', 'yuhang-official-clinics.json'];

/**
 * @typedef {import('../../../shared/format/sources.js').Source} Source
 * @typedef {{ source: Source, records: import('./transform.js').ClinicRecord[] }} ClinicGroup
 * @typedef {{
 *   clinics: ClinicGroup[],
 *   visitors: { source: Source, simulated?: boolean, place: string, date_range: { from: string, to: string } | null, by_hour: object[], rows_used: number, rows_total: number },
 *   dogEvents: { source: Source, simulated?: boolean, region: string, by_type: object[], by_street: object[], rows_used: number, rows_total: number },
 * }} PublicData
 */

/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(DATA_DIR + file, 'utf8'));

/** @param {string} file */
const readOptional = (file) => (existsSync(DATA_DIR + file) ? readJson(file) : undefined);

/**
 * 真实数据不到目录行数一半时算样例：有模拟版（data/simulated/）就用模拟版，没有就用样例。
 * 拿到全量后真实数据自动胜出，模拟文件不用删。
 * @template {{ rows_used: number, rows_total: number }} T
 * @param {T} real @param {T | undefined} simulated
 * @returns {T}
 */
export function pickDataset(real, simulated) {
  if (real && real.rows_used >= real.rows_total / 2) return real;
  return simulated ?? real;
}

/**
 * 查询默认只读来源记录。需演练模拟数据的脚本显式选择 includeSimulated。
 * @param {{ includeSimulated?: boolean }} [options]
 * @returns {PublicData}
 */
export function loadPublicData({ includeSimulated = false } = {}) {
  const stats = (name) => {
    const snapshot = readJson(name);
    return includeSimulated ? pickDataset(snapshot, readOptional('simulated/' + name)) : snapshot;
  };
  return {
    clinics: CLINIC_FILES.map(readJson),
    visitors: stats('liangzhu-visitors.json'),
    dogEvents: stats('qiantang-dog-events.json'),
  };
}

/** @param {Source | undefined} s */
const hasSource = (s) => Boolean(s && s.type && s.name);

/** @param {string | undefined} area @param {RegExp} pattern */
const areaMatches = (area, pattern) => !area || pattern.test(area);

/**
 * @param {{ category: 'clinic' | 'crowd' | 'dog_events', area?: string }} params
 * @param {PublicData} data
 * @returns {{ items: Array<Record<string, unknown> & { kind: string, sources: Source[] }> }}
 */
export function queryPublicData({ category, area }, data) {
  switch (category) {
    case 'clinic':
      return { items: clinics(data.clinics, area) };
    case 'crowd':
      return { items: crowd(data.visitors, area) };
    case 'dog_events':
      return { items: dogEvents(data.dogEvents, area) };
    default:
      throw new TypeError(`不认识的类别「${category}」，只有 clinic、crowd、dog_events`);
  }
}

/**
 * 地点按区县名或地址里的字样匹配，例：「良渚」「余杭」「拱墅」。
 * @param {ClinicGroup[]} groups @param {string | undefined} area
 */
function clinics(groups, area) {
  return groups
    .filter((g) => hasSource(g.source))
    .flatMap((g) =>
      g.records
        .filter((r) => !area || r.district.includes(area) || r.address.includes(area))
        .map((r) => ({ kind: 'clinic', ...r, sources: [g.source] })),
    );
}

/** 人流只有良渚遗址公园一处。 @param {PublicData['visitors']} v @param {string | undefined} area */
function crowd(v, area) {
  if (!hasSource(v.source) || !areaMatches(area, /良渚|余杭|遗址/)) return [];
  const { source, meta: _meta, ...rest } = v;
  const year = rest.date_range ? rest.date_range.from.slice(0, 4) : '未知';
  const note = rest.simulated
    ? `模拟数据：真实表只取到样例，按字段结构模拟 ${year} 年每小时人流，规律是假设，不是统计结论；拿到全量后自动换成真实统计`
    : `${year} 年存量统计，不是实时人流；用了 ${rest.rows_used} 行（全表 ${rest.rows_total} 行）`;
  return [{ kind: 'crowd', ...rest, ...(rest.simulated ? {} : { historical: true }), note, sources: [source] }];
}

/** 钱塘的事件统计不能当成良渚任何路段的风险，所以只在问钱塘或不给地点时回。 @param {PublicData['dogEvents']} d @param {string | undefined} area */
function dogEvents(d, area) {
  if (!hasSource(d.source) || !areaMatches(area, /钱塘/)) return [];
  const { source, meta: _meta, ...rest } = d;
  return [
    {
      kind: 'dog_events',
      ...rest,
      note: rest.simulated
        ? '模拟数据：按字段结构模拟的街道分布，不是真实统计；不对应良渚任何路段'
        : `只做事件类型统计，不对应良渚任何路段；用了 ${rest.rows_used} 行（全表 ${rest.rows_total} 行）`,
      sources: [source],
    },
  ];
}
