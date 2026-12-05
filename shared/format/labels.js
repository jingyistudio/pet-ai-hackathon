/**
 * 展示标签：红线要求写死的数据标「模拟」、公开版示例标「示例」、存量统计标「历史统计」。
 * 标签由数据上的字段决定（simulated / sample / historical），不靠页面各自判断。
 */

/** @type {ReadonlyArray<[key: 'simulated' | 'sample' | 'historical', label: string]>} */
const ORDER = [
  ['simulated', '模拟'],
  ['sample', '示例'],
  ['historical', '历史统计'],
];

/**
 * @param {{ simulated?: boolean, sample?: boolean, historical?: boolean } | null | undefined} item
 * @returns {string[]}
 */
export function labelsFor(item) {
  if (!item) return [];
  return ORDER.filter(([key]) => item[key] === true).map(([, label]) => label);
}
