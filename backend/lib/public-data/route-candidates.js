import { readFileSync } from 'node:fs';

const inventory = new URL('../../../data/routes.json', import.meta.url);
const referenceNotes = new Map([
  ['https://www.sohu.com/a/750013208_121627717', '2024 年记者在白鹭公园观察到居民遛狗。当前准入时段和路线仍需现场核对。'],
  ['https://orstyle.net/article-b0078', '2024 年街区报道记录有人带狗到访玉鸟集。各商户的准入条件需逐家确认。'],
  ['https://www.lzmuseum.cn/LiangBoXinWen/2026275098277.html', '本次访问博物院原链接返回 403。馆内须知也不能代替外围绿道的现场核路。'],
  ['https://hznews.hangzhou.com.cn/chengshi/content/2019-04/21/content_7180698_2.htm', '2019 年公共遛犬区试点报道。人民大道点位属历史参考，现行时段需向场地方确认。'],
  ['https://hznews.hangzhou.com.cn/chengshi/content/2026-04/27/content_9212929.htm', '报道中的园区为凤凰里创意园，与周末去处的凤凰里是同一地点。当前开放条件请向园方确认。'],
]);

export function routeCandidates() {
  const entries = JSON.parse(readFileSync(inventory, 'utf8'));
  return entries.map(({ id, name, source }) => ({
    id, name,
    source_title: source.title,
    source_url: source.url || null,
    status: source.url ? 'linked_reference' : 'missing_reference',
    note: source.url
      ? referenceNotes.get(source.url) ?? '已附资料入口，通行条件仍待核实。'
      : '团队候选库仅记录资料名称，缺原文链接。当前未据此提供导航。',
  }));
}
