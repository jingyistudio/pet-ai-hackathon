/**
 * 平台表格（首行表头的二维数组）→ data/ 下的 JSON。
 * 拿到全量文件后同样走这里，调用方不改。
 */

/**
 * @param {unknown[][]} table
 * @returns {Record<string, string>[]}
 */
export function tableToObjects(table) {
  const [header, ...rows] = table;
  return rows
    .filter((r) => Array.isArray(r) && r.length === header.length && r.some((v) => v != null && String(v).trim()))
    .map((r) => Object.fromEntries(header.map((h, i) => [String(h), r[i] == null ? '' : String(r[i]).trim()])));
}

/**
 * @typedef {{ name: string, district: string, address: string, hours: string, phone: string }} ClinicRecord
 * @param {Record<string, string>[]} objs  杭州市犬伤门诊信息的行
 * @returns {ClinicRecord[]}
 */
export function toClinicRecords(objs) {
  return objs.map((o) => ({
    name: o['机构名称'],
    district: o['区县名称'],
    address: o['机构地址'],
    hours: o['服务时间'],
    phone: o['联系电话'],
  }));
}

/** @param {number} n */
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * 良渚遗址公园游客出入园：按一天里的小时求平均（预定、入园、出园）。
 * @param {Record<string, string>[]} objs
 */
export function toVisitorHourly(objs) {
  /** @type {Map<number, { reserved: number, entered: number, exited: number, samples: number }>} */
  const byHour = new Map();
  const dates = [];
  for (const o of objs) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):/.exec(o['统计时间'] ?? '');
    if (!m) continue;
    dates.push(m[1]);
    const hour = Number(m[2]);
    const acc = byHour.get(hour) ?? { reserved: 0, entered: 0, exited: 0, samples: 0 };
    acc.reserved += Number(o['预定游客量']) || 0;
    acc.entered += Number(o['实际入园游客量']) || 0;
    acc.exited += Number(o['实际出园游客量']) || 0;
    acc.samples += 1;
    byHour.set(hour, acc);
  }
  dates.sort();
  return {
    date_range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    by_hour: [...byHour.entries()]
      .sort(([a], [b]) => a - b)
      .map(([hour, a]) => ({
        hour,
        reserved_avg: round1(a.reserved / a.samples),
        entered_avg: round1(a.entered / a.samples),
        exited_avg: round1(a.exited / a.samples),
        samples: a.samples,
      })),
    rows_used: dates.length,
  };
}

/** @param {string | undefined} v */
const orUnfilled = (v) => (!v || v === '无' ? '未填' : v);

/**
 * @param {Map<string, number>} counts
 */
const sortedCounts = (counts) => [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));

/**
 * 钱塘区犬类管理：只出事件类型和街道两种计数。
 * 上报人、事件地址、事件描述、社区这几列在这里一次都不读，从源头上保证不外流。
 * @param {Record<string, string>[]} objs
 */
export function toDogEventStats(objs) {
  /** @type {Map<string, number>} */
  const types = new Map();
  /** @type {Map<string, number>} */
  const streets = new Map();
  for (const o of objs) {
    const key = `${orUnfilled(o['犬类管理事件大类'])}\u0000${orUnfilled(o['犬类管理事件小类'])}`;
    types.set(key, (types.get(key) ?? 0) + 1);
    const street = orUnfilled(o['犬类管理所属街道']);
    streets.set(street, (streets.get(street) ?? 0) + 1);
  }
  return {
    by_type: sortedCounts(types).map(([k, count]) => {
      const [category, subcategory] = k.split('\u0000');
      return { category, subcategory, count };
    }),
    by_street: sortedCounts(streets).map(([street, count]) => ({ street, count })),
    rows_used: objs.length,
  };
}
