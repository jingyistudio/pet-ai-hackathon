/**
 * 有出处的提醒：出户时段（规定条文）和人用犬伤门诊（公开名单，backend/lib/public-data）。
 * 每条提醒都带 record，说明用了哪份数据的哪一行，取证文件直接引用。
 */
import { queryPublicData } from '../public-data/index.js';

const REGULATION = 'https://wb.flk.npc.gov.cn/dfxfg/PDF/cdc84fa6dca24ee2871db0dd2670f9a4.pdf';

/** @type {import('../../../shared/format/sources.js').Source} */
export const LEASH_HOURS_SOURCE = { type: 'regulation', name: '《杭州市限制养犬规定》第十一条', provider: '杭州市人大公报（国家法律法规数据库）', url: REGULATION + '#page=2' };
/** @type {import('../../../shared/format/sources.js').Source} */
export const ZONE_SOURCE = { type: 'regulation', name: '《杭州市限制养犬规定》第六条（限养区划分）', provider: '杭州市人大公报（国家法律法规数据库）', url: REGULATION };

/**
 * 北京时间的时、分。now 是 ISO 字符串，不带就用服务器当前时间。
 * @param {string} now
 */
export function beijingClock(now) {
  const t = new Date(now);
  const bj = new Date(t.getTime() + 8 * 3600e3);
  return { hour: bj.getUTCHours(), minute: bj.getUTCMinutes() };
}

/**
 * 7:00–19:00 之间提醒出户时段。只提醒，不拦。
 * @param {string} now
 */
export function leashHoursReminder(now) {
  const { hour, minute } = beijingClock(now);
  if (hour < 7 || hour >= 19) return null;
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return {
    kind: 'rule',
    text: `现在 ${hhmm}。规定第十一条对小型观赏犬载明 19:00 至次日 07:00 的出户时段。请核对犬种、所在地和场地当日公告。`,
    sources: [LEASH_HOURS_SOURCE, ZONE_SOURCE],
    record: { rule: '第十一条第六项：小型观赏犬出户时段', input_now: now, beijing_time: hhmm },
  };
}

/**
 * 按地点查人用犬伤门诊，拿名单里第一家写成提醒。查不到返回 null，页面就不显示。
 * @param {import('../public-data/index.js').PublicData} data
 * @param {string} area
 */
export function clinicReminder(data, area) {
  const { items } = queryPublicData({ category: 'clinic', area }, data);
  if (!items.length) return null;
  const first = /** @type {Record<string, any>} */ (items[0]);
  const detail = [first.address, first.hours, first.phone ? `电话 ${first.phone}` : ''].filter(Boolean).join('，');
  return {
    kind: 'clinic',
    text: `市卫健委 ${first.sources[0].date} 的名单在${area}列有 ${items.length} 家人用犬伤门诊，例如${first.name}（${detail}）。出发前请核对最新接诊安排。`,
    sources: first.sources,
    record: { query: { category: 'clinic', area }, matched: items.length, used: { name: first.name, address: first.address, hours: first.hours, phone: first.phone } },
  };
}
