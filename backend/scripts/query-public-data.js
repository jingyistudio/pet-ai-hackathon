/**
 * 打印公共数据查询结果，开发时核对用。
 *   node scripts/query-public-data.js clinic 良渚
 *   node scripts/query-public-data.js crowd
 *   node scripts/query-public-data.js dog_events 钱塘
 */
import { loadPublicData, queryPublicData } from '../lib/public-data/index.js';

const [category, area] = process.argv.slice(2);
if (!category) {
  console.error('用法：node scripts/query-public-data.js <clinic|crowd|dog_events> [地点]');
  process.exit(1);
}
try {
  const { items } = queryPublicData({ category: /** @type {any} */ (category), area }, loadPublicData());
  console.log(JSON.stringify({ category, area: area ?? null, count: items.length, items }, null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
