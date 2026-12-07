/**
 * 生成 data/simulated/ 下的模拟数据：真实表拿不到全量时用。
 *   node scripts/simulate-public-data.js
 * 固定种子，重跑结果不变。原始模拟行只在内存里，落盘的只有和真实数据同结构的汇总。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { simulateVisitorTable, simulateDogEventTable } from '../lib/public-data/simulate.js';
import { tableToObjects, toVisitorHourly, toDogEventStats } from '../lib/public-data/transform.js';

const OUT_DIR = fileURLToPath(new URL('../../data/simulated/', import.meta.url));
const SEED = 20261205;
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

/** @param {string} file @param {unknown} body */
function write(file, body) {
  writeFileSync(OUT_DIR + file, JSON.stringify(body, null, 2) + '\n');
  console.log(`写入 data/simulated/${file}`);
}

/**
 * @param {string} dataset 照着哪张真实表的字段结构
 * @param {string} url 那张表的赛事目录地址
 */
const simSource = (dataset, url) => ({
  type: 'public_data',
  name: `模拟数据，按「${dataset}」字段结构生成`,
  provider: '团队模拟',
  date: today,
  url,
});

mkdirSync(OUT_DIR, { recursive: true });

const visitorsSet = '余杭区良渚古城遗址公园综合管控系统-游客出入园信息';
const visitors = toVisitorHourly(tableToObjects(simulateVisitorTable({ year: 2023, seed: SEED })));
write('liangzhu-visitors.json', {
  meta: {
    simulated: true,
    based_on: visitorsSet,
    method: 'backend/lib/public-data/simulate.js 的 simulateVisitorTable，种子 ' + SEED,
    assumptions: '9–16 点入园、10–17 点出园，周末约 2.2 倍，春秋多、夏冬少；19–22 点只有次日预约',
    generated_at: today,
    note: '真实表只取到 4 行样例，用这份顶上；拿到全量后查询自动改用 data/liangzhu-visitors.json',
  },
  source: simSource(visitorsSet, 'https://hzdata.coze.site/api/tables/auEzu%2F20210423180953886215'),
  simulated: true,
  place: '良渚古城遗址公园',
  ...visitors,
  rows_total: visitors.rows_used,
});

const dogSet = '数据开放_犬类管理信息';
const dogs = toDogEventStats(tableToObjects(simulateDogEventTable({ rows: 4400, seed: SEED })));
write('qiantang-dog-events.json', {
  meta: {
    simulated: true,
    based_on: dogSet,
    method: 'backend/lib/public-data/simulate.js 的 simulateDogEventTable，种子 ' + SEED,
    assumptions: '事件类型沿用样例里唯一出现的「市容环卫 / 犬类管理」，只模拟 7 个街道的分布；行数取目录的 4400',
    generated_at: today,
    note: '真实表只取到 4 行样例，用这份顶上；个人信息列在模拟时就是空的',
  },
  source: simSource(dogSet, 'https://hzdata.coze.site/api/tables/fmeqm%2F20221207171833079747'),
  simulated: true,
  region: '钱塘区',
  ...dogs,
  rows_total: dogs.rows_used,
});
