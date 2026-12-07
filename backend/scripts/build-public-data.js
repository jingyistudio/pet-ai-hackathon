/**
 * 生成 data/ 下三份平台数据：从赛事目录匿名取样例行，转换后写文件，原始行不落盘。
 *   node scripts/build-public-data.js
 * 余杭区卫健委网页名单由 import-clinics.py 独立更新。
 * 拿到全量文件后（工单 04），把 fetchTable 换成读本地文件，转换函数不变。
 */
import { writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tableToObjects, toClinicRecords, toVisitorHourly, toDogEventStats } from '../lib/public-data/transform.js';

const DATA_DIR = fileURLToPath(new URL('../../data/', import.meta.url));
const CATALOG = 'https://hzdata.coze.site/api/tables/';

/** 北京时间的今天，作为取数日期 */
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

/** @param {string} sourceCode @param {string[]} fields */
async function fetchTable(sourceCode, fields) {
  const url = CATALOG + encodeURIComponent(sourceCode);
  const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`${sourceCode} 返回 HTTP ${res.status}`);
  const body = await res.json();
  const table = body?.resource?.preview?.result?.data;
  if (!body?.success || !Array.isArray(table) || table.length < 2) throw new Error(`${sourceCode} 没有返回样例行`);
  if (body.metadata?.sourceCode !== sourceCode || body.metadata.openType !== 'A') throw new Error(`${sourceCode} 资源标识或开放状态已改变`);
  const [header, ...rows] = table;
  const indexes = fields.map(f => header.indexOf(f));
  if (indexes.includes(-1)) throw new Error(`${sourceCode} 表头已变更`);
  const approved = rows.filter(r => Array.isArray(r) && r.length === header.length).map(r => indexes.map(i => r[i]));
  const objs = tableToObjects([fields, ...approved]);
  if (!objs.length) throw new Error(`${sourceCode} 没有可使用的业务记录`);
  return { url, meta: body.metadata, objs };
}

/**
 * 交接文档第六节要求随数据保存的出处信息。
 * @param {{ url: string, meta: Record<string, unknown>, objs: unknown[] }} t
 */
function provenance(t) {
  return {
    dataset: t.meta.title,
    provider: t.meta.provider,
    platform: '赛事数据目录（hzdata.coze.site）',
    source_code: t.meta.sourceCode,
    source_url: t.url,
    fetched_at: today,
    verification: '样例接口，匿名 GET',
    rows: `样例 ${t.objs.length} 行；目录记 ${t.meta.dataCount} 行`,
    catalog_total: t.meta.dataCount,
    open_type: t.meta.openType === 'A' ? '无条件开放（A 类）' : String(t.meta.openType),
    usage: '仅用于本次赛事，按赛事协议和来源平台当期要求',
  };
}

/** @param {{ url: string, meta: Record<string, unknown> }} t */
function sourceOf(t) {
  return { type: 'public_data', name: t.meta.title, provider: t.meta.provider, date: today, url: t.url };
}

/** @param {string} file @param {unknown} body */
function write(file, body) {
  const temp = DATA_DIR + file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(body, null, 2) + '\n');
  renameSync(temp, DATA_DIR + file);
  console.log(`写入 data/${file}`);
}

const clinic = await fetchTable('eeiYN/2024031517004413298', ['机构名称', '区县名称', '机构地址', '服务时间', '联系电话']);
write('dog-bite-clinics.json', {
  meta: { ...provenance(clinic), region: '杭州市；样例行全是拱墅区，余杭行要下载全量' },
  source: sourceOf(clinic),
  records: toClinicRecords(clinic.objs),
});

const visitors = await fetchTable('auEzu/20210423180953886215', ['统计时间', '预定游客量', '实际入园游客量', '实际出园游客量', '是否已删除']);
const activeVisitors = visitors.objs.filter(row => row['是否已删除'] === '0');
const hourly = toVisitorHourly(activeVisitors);
if (!hourly.rows_used) throw new Error('客流样例没有未删除且具有统计时间的记录');
write('liangzhu-visitors.json', {
  meta: { ...provenance(visitors), region: '余杭区良渚古城遗址公园', note: '年更存量，不是实时；只保留按小时的平均值，不存原始行' },
  source: sourceOf(visitors),
  place: '良渚古城遗址公园',
  ...hourly,
  rows_total: visitors.meta.dataCount,
});

const dogs = await fetchTable('fmeqm/20221207171833079747', ['犬类管理事件大类', '犬类管理事件小类', '犬类管理所属街道']);
write('qiantang-dog-events.json', {
  meta: { ...provenance(dogs), region: '钱塘区', note: '只存事件类型和街道计数；上报人、事件地址、事件描述、社区从不读取' },
  source: sourceOf(dogs),
  region: '钱塘区',
  ...toDogEventStats(dogs.objs),
  rows_total: dogs.meta.dataCount,
});
