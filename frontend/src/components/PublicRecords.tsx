import { useEffect, useState } from 'react';
import { client, IS_PUBLIC } from '../lib/services';
import { parsePublicDatasets, type PublicDataset } from '../lib/public-data';
import { Spinner } from './bits';

const LABELS: Record<string, string> = {
  yuhang_clinics: '余杭犬伤门诊',
  hangzhou_clinics: '杭州门诊样例',
  liangzhu_visitors: '遗址公园客流',
  qiantang_dog_events: '钱塘犬管记录',
};

function DatasetRecords({ dataset }: { dataset: PublicDataset }) {
  const { rows, source } = dataset;
  const local = dataset.id === 'yuhang_clinics' ? rows.findIndex((row) => row.label.includes('良渚')) : -1;
  const ordered = local > 0 ? [rows[local], ...rows.filter((_, i) => i !== local)] : rows;
  const rowView = (row: PublicDataset['rows'][number]) => (
    <div key={row.label} className="border-t border-ink/10 py-2.5">
      <dt className="text-[15px] font-extrabold">{row.label}</dt>
      <dd className="mt-0.5 break-words text-[14px] leading-relaxed text-ink-2">{row.value}</dd>
    </div>
  );
  return (
    <div>
      <p className="mt-3 text-[13px] font-bold text-ink-3">
        {dataset.area} · {dataset.scope === 'platform_preview' ? '平台样例' : '公开名录'} · 取用 {dataset.record_count} 条
        {dataset.catalog_total !== null && ` / 来源共 ${dataset.catalog_total} 条`}
      </p>
      {ordered.length ? (
        <>
          <dl className="mt-1">{rowView(ordered[0])}</dl>
          {ordered.length > 1 && (
            <details>
              <summary className="min-h-11 cursor-pointer content-center text-[14px] font-extrabold text-ink-2">
                展开其余 {ordered.length - 1} 项
              </summary>
              <dl>{ordered.slice(1).map(rowView)}</dl>
            </details>
          )}
        </>
      ) : <p className="py-3 text-[15px]">这份资料目前没有可展示的记录。</p>}
      <div className="border-t border-ink/10 pt-2.5 text-[13px] leading-relaxed text-ink-3">
        <p>{dataset.note}</p>
        <p className="mt-1">{dataset.platform} · {source.provider}</p>
        {dataset.scope === 'platform_preview' && <p>使用须遵守浙江省数据开放平台的许可和赛事协议。上述分析由参赛团队独立完成，观点仅属团队。</p>}
        <p>{source.date && source.date !== dataset.fetched_at && `来源日期 ${source.date} · `}取数日期 {dataset.fetched_at}</p>
        <a className="inline-flex min-h-11 items-center font-bold underline underline-offset-2" href={source.url} target="_blank" rel="noopener noreferrer">{source.name} ↗</a>
      </div>
    </div>
  );
}

export function PublicRecords() {
  const [data, setData] = useState<ReturnType<typeof parsePublicDatasets> | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState('yuhang_clinics');
  useEffect(() => {
    if (IS_PUBLIC) return;
    let active = true;
    client.get('/api/public-data').then(parsePublicDatasets)
      .then((result) => { if (active) setData(result); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt]);
  if (IS_PUBLIC) return null;
  const current = data?.datasets.find((item) => item.id === selected) ?? data?.datasets[0];
  return (
    <section className="card px-5 py-4" aria-label="散步公共资料">
      <h2 className="text-[19px] font-black">散步公共资料</h2>
      {error ? (
        <div role="status" className="mt-2 text-[14px]">
          <p>暂时未取到公开资料。</p>
          <button type="button" className="btn-ghost mt-2 min-h-11" onClick={() => { setError(false); setAttempt((n) => n + 1); }}>重新读取</button>
        </div>
      ) : data === null ? <Spinner text="在读公开资料…" /> : !current ? (
        <p className="mt-2 text-[14px]">目前没有公开资料。</p>
      ) : (
        <>
          <select aria-label="选择公开数据集" className="mt-3 min-h-11 w-full rounded-2xl border border-ink/20 bg-cream-2 px-3 text-[15px] font-bold"
            value={current.id} onChange={(event) => setSelected(event.target.value)}>
            {data.datasets.map((item) => <option key={item.id} value={item.id}>{LABELS[item.id] ?? item.title}</option>)}
          </select>
          <DatasetRecords key={current.id} dataset={current} />
          <p className="text-[12px] leading-relaxed text-ink-3">{data.attribution}</p>
          {data.candidates.length > 0 && (
            <details className="mt-3 border-t border-ink/10">
              <summary className="min-h-11 cursor-pointer content-center text-[14px] font-extrabold">
                待核路地点 · {data.candidates.length} 处
              </summary>
              <ul className="divide-y divide-ink/10">
                {data.candidates.map((place) => (
                  <li key={place.id} className="py-2 text-[14px]">
                    <p className="font-extrabold">{place.name}</p>
                    <p className="text-[13px] leading-relaxed text-ink-3">{place.note}</p>
                    {place.source_url ? (
                      <a className="inline-flex min-h-11 items-center underline" href={place.source_url} target="_blank" rel="noopener noreferrer">{place.source_title || '查看来源'} ↗</a>
                    ) : <p className="mt-1 text-[13px] text-ink-3">原目录未附来源链接</p>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
