/** 推荐路线卡：版式借 Strava 的活动卡（缩略图＋名字＋两项数据），不出现分数和等级。 */
import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Labels, Notices, SourceToggle } from '../../components/bits';
import { RouteMap } from '../../components/RouteMap';
import { formatDistance, formatMinutes } from '../../lib/format';
import { parseRoute } from '../../lib/parse';
import { api } from '../../lib/services';
import type { RouteDetail, RouteSummary } from '../../lib/types';

function useRouteDetail(id: string) {
  const [detail, setDetail] = useState<RouteDetail | null>(null);
  useEffect(() => {
    let alive = true;
    setDetail(null);
    api
      .route(id)
      .then(({ data }) => alive && setDetail(parseRoute(data)))
      .catch((err) => console.error('[today] 路线坐标取不到', err));
    return () => {
      alive = false;
    };
  }, [id]);
  return detail;
}

function Tag({ icon, text }: { icon: 'water' | 'bench'; text: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-olive-soft px-2.5 py-1 text-[12px] font-extrabold">
      <Icon name={icon} size={15} />
      {text}
    </span>
  );
}

export function RoutePreviewMap({ detail }: { detail?: RouteDetail | null }) {
  return (
    <div className="relative bg-cream-2">
      {detail ? <RouteMap route={detail} compact height={170} /> : <div className="h-[146px] animate-pulse bg-sand/60" />}
      {detail?.path_source === 'sketch' && (
        <span className="absolute bottom-2 left-3 rounded-full bg-cream/90 px-2 py-0.5 text-[11px] font-extrabold text-ink-2">路线形状为示意</span>
      )}
    </div>
  );
}

export function RouteCard({ route, onGo }: { route: RouteSummary; onGo: () => void }) {
  const detail = useRouteDetail(route.id);
  return (
    <article className="card overflow-hidden">
      <RoutePreviewMap detail={detail} />
      <div className="px-5 pb-5 pt-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[20px] font-black leading-tight">{route.name}</h3>
          <Labels item={route} />
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-2xl bg-cream-2 px-3 py-2">
            <dt className="text-[12px] font-extrabold text-ink-3">推荐步道里程</dt>
            <dd className="text-[19px] font-black">{formatDistance(route.distance_m)}</dd>
          </div>
          <div className="rounded-2xl bg-cream-2 px-3 py-2">
            <dt className="text-[12px] font-extrabold text-ink-3">大约</dt>
            <dd className="text-[19px] font-black">{formatMinutes(route.duration_min)}</dd>
          </div>
        </dl>
        {(route.water || route.save_effort) && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {route.water && <Tag icon="water" text="水边" />}
            {route.save_effort && <Tag icon="bench" text="主人省力" />}
          </div>
        )}
        <p className="mt-3 text-[15px] font-bold leading-relaxed text-ink-2">{route.why}</p>
        <div className="mt-3">
          <Notices notices={route.notices} />
        </div>
        <div className="mt-2">
          <SourceToggle sources={route.sources} />
        </div>
        <button type="button" className="btn-primary mt-4 w-full" onClick={onGo}>
          <Icon name="paw" />
          出发
        </button>
      </div>
    </article>
  );
}

export function AlternateCard({ route, onGo }: { route: RouteSummary; onGo: () => void }) {
  return (
    <article className="rounded-[22px] bg-cream/80 px-5 py-4">
      <p className="text-[12px] font-extrabold text-ink-3">备选</p>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[17px] font-black">{route.name}</h3>
          <p className="text-[13px] font-bold text-ink-2">
            {formatDistance(route.distance_m)} · {formatMinutes(route.duration_min)}
          </p>
        </div>
        <button type="button" className="btn-ghost shrink-0" onClick={onGo}>
          走这条
        </button>
      </div>
      <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{route.why}</p>
      <div className="mt-2">
        <Notices notices={route.notices} />
      </div>
      <div className="mt-1">
        <SourceToggle sources={route.sources} />
      </div>
    </article>
  );
}
