import { json } from '../lib/http.js';
import { httpError } from '../lib/errors.js';
import { loadPublicData } from '../lib/public-data/index.js';
import { routeCandidates } from '../lib/public-data/route-candidates.js';

const PLATFORM = '浙江省数据开放平台 · 赛事目录预览';

function dataset(snapshot, { id, area, scope, note, rows }) {
  return {
    id, title: snapshot.source.name, area, scope,
    record_count: snapshot.records?.length ?? snapshot.rows_used,
    catalog_total: snapshot.rows_total ?? snapshot.meta.catalog_total,
    fetched_at: snapshot.meta.fetched_at,
    source: snapshot.source,
    platform: scope === 'platform_preview' ? PLATFORM : snapshot.meta.platform,
    note, rows,
  };
}

function clinicRows(group) {
  return group.records.map(({ name, address, hours }) => ({
    label: name,
    value: [address, hours && `名单标注 ${hours}`].filter(Boolean).join(' · '),
  }));
}

/** 仅返回获准公开的机构字段和团队聚合结果，保持原始名单与历史样例各自独立。 */
export default function handler(req, res) {
  if (req.method !== 'GET') throw httpError(405, 'method_not_allowed', '只支持 GET');
  const { clinics: [preview, official], visitors, dogEvents } = loadPublicData();
  const datasets = [
    dataset(official, {
      id: 'yuhang_clinics', area: '杭州市余杭区', scope: 'published_list',
      note: '取市卫健委全市名单中的余杭机构。人用犬伤门诊，接诊时间以机构最新公告为准。',
      rows: clinicRows(official),
    }),
    dataset(preview, {
      id: 'hangzhou_clinics', area: '杭州 · 拱墅区样本', scope: 'platform_preview',
      note: '比赛预览返回的机构。目录总量覆盖杭州市，与市卫健委网页名单属不同版本。',
      rows: clinicRows(preview),
    }),
    dataset(visitors, {
      id: 'liangzhu_visitors', area: visitors.place, scope: 'platform_preview',
      note: `${visitors.date_range.from} 至 ${visitors.date_range.to} 的样例按小时求平均，仅作历史参考。`,
      rows: visitors.by_hour.map(({ hour, reserved_avg, entered_avg, exited_avg }) => ({
        label: `${String(hour).padStart(2, '0')}:00`,
        value: `平均预约 ${reserved_avg} 人 · 入园 ${entered_avg} 人 · 出园 ${exited_avg} 人`,
      })),
    }),
    dataset(dogEvents, {
      id: 'qiantang_dog_events', area: dogEvents.region, scope: 'platform_preview',
      note: '按事件类别汇总预览记录，仅反映样例构成，无法判断良渚路段风险。',
      rows: dogEvents.by_type.map(({ category, subcategory, count }) => ({
        label: `${category} · ${subcategory}`, value: `${count} 条样例记录`,
      })),
    }),
  ];
  return json(res, 200, {
    datasets, route_candidates: routeCandidates(), attribution: '参赛团队独立整理分析，仅供本次赛事使用。',
  }, req);
}
