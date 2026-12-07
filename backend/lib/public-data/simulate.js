/**
 * 模拟数据：真实表只拿到几行样例时，按真实表的表头生成整表，再走和真实数据同一套转换。
 * 生成结果一律标 simulated: true。拿到全量后 index.js 自动改用真实数据，这里不用删。
 *
 * 规律是我们设的假设，不是统计结论：
 * - 良渚遗址公园：9–16 点入园、10–17 点出园，周末约 2.2 倍，春秋多、夏冬少；19–22 点只有次日预约（样例里看到的形态）。
 * - 钱塘犬类管理：事件大类、小类沿用样例里唯一出现的「市容环卫 / 犬类管理」，只按街道分布；个人信息列全部留空。
 */

export const VISITOR_HEADER = ['主键ID', '租户ID', '用户ID', '统计时间', '是否已删除', '区域', '预定游客量', '实际入园游客量', '实际出园游客量'];
export const DOG_EVENT_HEADER = [
  '犬类管理事件编号', '犬类管理事件来源', '犬类管理所属街道', '犬类管理所属社区', '犬类管理事件大类',
  '犬类管理事件小类', '犬类管理上报人', '犬类管理事件地址', '犬类管理事件描述',
];

/** 固定种子的伪随机数（mulberry32），同一种子每次结果一样。 @param {number} seed */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 工作日一小时的基准量 */
const ENTER = { 9: 120, 10: 260, 11: 240, 12: 150, 13: 170, 14: 200, 15: 140, 16: 60 };
const EXIT = { 10: 30, 11: 90, 12: 160, 13: 150, 14: 170, 15: 220, 16: 250, 17: 170 };
const RESERVE = { 19: 3, 20: 8, 21: 15, 22: 6 };
/** 1–12 月的季节系数 */
const SEASON = [0.7, 0.8, 1.1, 1.3, 1.2, 0.9, 0.8, 0.8, 1.0, 1.3, 1.2, 0.8];
const WEEKEND = 2.2;

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/**
 * @param {{ year?: number, seed?: number }} [opts]
 * @returns {string[][]} 首行是表头
 */
export function simulateVisitorTable({ year = 2023, seed = 1 } = {}) {
  const rnd = random(seed);
  const noise = () => 0.8 + rnd() * 0.4;
  const rows = [];
  let id = 1;
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.getUTCDay();
    const factor = SEASON[d.getUTCMonth()] * (day === 0 || day === 6 ? WEEKEND : 1);
    const date = `${year}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    for (let h = 0; h < 24; h++) {
      const v = (/** @type {Record<number, number>} */ base) => (base[h] ? Math.round(base[h] * factor * noise()) : 0);
      rows.push([String(id++), '1', '1', `${date} ${pad(h)}:00:00`, '0', '1', String(v(RESERVE)), String(v(ENTER)), String(v(EXIT))]);
    }
  }
  return [VISITOR_HEADER, ...rows];
}

/** 钱塘区 7 个街道和相对权重（权重是假设） */
const STREETS = [
  ['白杨街道', 5], ['下沙街道', 4], ['河庄街道', 2], ['义蓬街道', 2], ['新湾街道', 1], ['临江街道', 1], ['前进街道', 1],
];
const SOURCES = ['无', '巡查发现', '12345 热线'];

/**
 * @param {{ rows?: number, seed?: number }} [opts]
 * @returns {string[][]} 首行是表头；上报人、地址、描述、社区留空
 */
export function simulateDogEventTable({ rows = 4400, seed = 1 } = {}) {
  const rnd = random(seed);
  const total = STREETS.reduce((n, [, w]) => n + Number(w), 0);
  const pickStreet = () => {
    let r = rnd() * total;
    for (const [name, w] of STREETS) if ((r -= Number(w)) < 0) return String(name);
    return String(STREETS[0][0]);
  };
  const out = [];
  for (let i = 1; i <= rows; i++) {
    out.push([String(i), SOURCES[Math.floor(rnd() * SOURCES.length)], pickStreet(), '', '市容环卫', '犬类管理', '', '', '']);
  }
  return [DOG_EVENT_HEADER, ...out];
}
