/**
 * 出处展示格式。出处对象的字段先在这里定一版，工单 02 写 docs/API.md 时以此为准；
 * API.md 若改了类型或字段，这里同步改：
 *
 * @typedef {'public_data' | 'amap' | 'walk_record' | 'regulation' | 'route_post'} SourceType
 * @typedef {{
 *   type: SourceType,
 *   name: string,
 *   provider?: string,
 *   date?: string,
 *   url?: string,
 *   recordId?: string,
 * }} Source
 */

/** @type {Record<SourceType, string>} */
const TYPE_NAMES = {
  public_data: '公共数据',
  amap: '高德',
  walk_record: '遛狗记录',
  regulation: '规定',
  route_post: '路线帖',
};

/**
 * @param {Partial<Source> | null | undefined} source
 * @returns {{ text: string, href: string | null } | null}  没有名称时返回 null：红线是「没有出处的不展示」。
 */
export function formatSource(source) {
  if (!source || !source.name) return null;
  const prefix = (source.type && TYPE_NAMES[source.type]) || '出处';
  const detail = [source.provider, source.date].filter(Boolean).join('，');
  return {
    text: `${prefix}：${source.name}${detail ? `（${detail}）` : ''}`,
    href: source.url || null,
  };
}
