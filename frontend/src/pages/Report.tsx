/**
 * 战报：版式借 Strava / Apple 健身的活动详情（路线图在上、两列数据），不出现分数、等级、连续天数。
 * 评「好 / 不好」后存进浏览器本地，下次问「今天怎么遛」时请求里带上这条记录。
 */
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Icon } from '../components/Icon';
import { Badge, Disclaimer, Labels, PageHeader, SourceToggle, Speech, Spinner } from '../components/bits';
import { FogMap } from '../components/FogMap';
import { GeographicMap } from '../components/GeographicMap';
import type { LngLat } from '../lib/types';
import { formatDistance, formatMinutes, formatWalkTime } from '../lib/format';
import { parseAfter, parseRoute } from '../lib/parse';
import { navigate } from '../lib/router';
import { api, repo } from '../lib/services';
import { useApp } from '../lib/state';
import type { After, RouteDetail } from '../lib/types';
import { seenCardsOf } from '../lib/walk-session';
import { sameGeometry, walkGain } from '../lib/lit';
import { useAllRoutes } from '../lib/use-routes';
import { ShareSheet } from './report/ShareSheet';

const NOTES = ['狗太多', '人太多', '闻得很开心', '主人走累了'] as const;

export function ReportPage({ walkId }: { walkId: string }) {
  const { profile, refreshToday } = useApp();
  const [walk, setWalk] = useState(() => repo.getWalk(walkId));
  const [after, setAfter] = useState<After | null>(null);
  const [route, setRoute] = useState<RouteDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [routeError, setRouteError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const { routes: allRoutes, error: catalogError, retry: retryCatalog } = useAllRoutes();
  const gain = walk && allRoutes ? walkGain(repo.listWalks(), walk.id, allRoutes) : null;
  const gpsWalk = walk as (typeof walk & { source?: string; track?: LngLat[]; coverage?: number }) | null;
  const isGps = gpsWalk?.source === 'gps';
  const gpsTrack = isGps ? gpsWalk?.track : undefined;

  useEffect(() => {
    if (!profile || !walk) return;
    let alive = true;
    const { note: _ignored, track: _track, ...plain } = walk as typeof walk & { track?: unknown };
    api
      .say({ moment: 'after', profile, walk: { ...plain, rating: null }, seen_card_ids: seenCardsOf(walk.id) })
      .then(({ data }) => alive && setAfter(parseAfter(data)))
      .catch((err) => {
        console.error('[report] 战报取不到', err);
        if (alive) setError('战报没生成出来，记录已经存好了。');
      });
    api
      .route(walk.route_id)
      .then(({ data }) => alive && setRoute(parseRoute(data)))
      .catch((err) => {
        console.error('[report] 路线缩略图取不到', err);
        if (alive) setRouteError(true);
      });
    return () => {
      alive = false;
    };
    // 只在进入页面时生成一次战报，评分不重新请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, walkId, attempt]);

  const retryReport = () => {
    setRouteError(false);
    setError(null);
    setAttempt((n) => n + 1);
  };

  if (!walk) {
    return (
      <>
        <PageHeader title="战报" onBack={() => navigate({ name: 'today' })} />
        <p className="px-6 text-[16px] font-bold">没找到这次遛狗记录。</p>
      </>
    );
  }

  const rate = (rating: 'good' | 'bad') => {
    setWalk(repo.rateWalk(walk.id, rating, note ?? undefined));
    refreshToday();
  };
  const matchingGeometry = route && sameGeometry(walk, route);

  return (
    <>
      <div className="scroll-area flex-1">
        <header className="flex items-start gap-2 px-4 pb-3 pt-4">
          <button type="button" aria-label="返回" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-cream" onClick={() => navigate({ name: 'today' })}>
            <Icon name="back" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-[32px] font-black leading-tight">今晚的战报</h1>
            <p className="text-[15px] font-bold text-ink-3">{profile?.name} · {formatDistance(walk.distance_m)} · {formatMinutes(walk.duration_min)}（{isGps ? '定位实走' : walk.simulated ? '模拟数据' : formatWalkTime(walk.started_at)}）</p>
          </div>
          <Labels item={walk} />
        </header>
        <div className="flex flex-col gap-4 px-4 pb-4">
          <div className="relative h-[280px] overflow-hidden rounded-[30px] bg-map shadow-[var(--shadow-soft)]">
            {route && !matchingGeometry ? <p role="status" className="grid h-full place-content-center px-5 text-center text-[15px] font-bold">历史散步记录 · 当时的路线版本与当前地图不同</p> :
             route && isGps ? <GeographicMap view="report" routeId={route.id} expectedVersion={route.geometry_version} track={gpsTrack} /> :
             route ? <FogMap routes={[route]} litIds={new Set([route.id])} focusId={route.id} mode="focus" label={`这次模拟散步的${route.name}`} /> : (
              <div className="flex h-full items-center justify-center">
                {routeError ? <button type="button" className="btn-ghost min-h-11" onClick={retryReport}>未取到路线图，重新读取</button> : <Spinner text="在读路线图…" />}
              </div>
            )}
            {gain && gain.gainPct > 0 && <span className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-honey px-5 py-1.5 text-[16px] font-black shadow">新亮起 {gain.gainPct}%</span>}
          </div>
          <article className="walk-report-ticket rounded-[34px] bg-cream px-6 pb-6 pt-6 shadow-[0_10px_30px_rgb(75_46_31/0.1)]">
            <h2 className="text-[24px] font-black leading-tight">{gain?.isNewRoute ? '今晚走了一条新路' : after?.report.title ?? walk.route_name}</h2>
            {gain?.isNewRoute && <p className="text-[14px] font-bold text-ink-3">{walk.route_name}</p>}
            <dl className="mt-4 grid grid-cols-3 gap-2">
              <div><dd className="text-[38px] font-black leading-none tabular-nums">{(walk.distance_m / 1000).toFixed(1)}</dd><dt className="mt-1 text-[14px] font-bold text-ink-3">公里</dt></div>
              <div><dd className="text-[38px] font-black leading-none tabular-nums">{walk.duration_min}</dd><dt className="mt-1 text-[14px] font-bold text-ink-3">分钟</dt></div>
              <div><dd className="text-[38px] font-black leading-none tabular-nums">{gain?.newlyUnlocked.length ?? '—'}</dd><dt className="mt-1 text-[14px] font-bold text-ink-3">处解锁</dt></div>
            </dl>
            {catalogError && <button type="button" className="btn-ghost mt-2 min-h-11" onClick={retryCatalog}>重新读取解锁记录</button>}
            {gain && (
              <p className="mt-4 flex flex-wrap gap-2">
                <span className="rounded-full bg-btn px-4 py-1.5 text-[15px] font-black">探索 +{gain.gainPct}%</span>
                <span className="rounded-full bg-honey px-4 py-1.5 text-[15px] font-black">累计探索 {gain.exploredPct}% · 本机记录</span>
                {gain.newlyUnlocked.map((n) => <span key={n} className="rounded-full bg-lilac px-4 py-1.5 text-[15px] font-black">新解锁：{n}</span>)}
              </p>
            )}
            {after && <p className="mt-3 text-[15px] font-bold text-ink-2">{after.report.text}</p>}
            <button type="button" className="btn-primary mt-4 w-full" onClick={() => setShareOpen(true)} disabled={!matchingGeometry}>
              生成纪念地图预览
            </button>
          </article>
          <p className="text-center text-[13px] font-bold text-ink-3">路线只存在你的手机里，分享时只给轮廓</p>
          {after ? (
            <>
              <Speech name={profile?.name}>
                {after.report.text}
                <span className="mt-2 flex flex-wrap gap-1.5"><Labels item={after} extra={after.fallback ? ['兜底文案'] : []} /></span>
              </Speech>
              {after.report.highlights.length > 0 && (
                <ul className="card flex flex-col gap-2 px-5 py-4">
                  {after.report.highlights.map((h) => (
                    <li key={h} className="flex items-center gap-2 text-[15px] font-bold">
                      <Icon name="check" size={18} className="text-olive-deep" /> {h}
                    </li>
                  ))}
                </ul>
              )}
              <SourceToggle sources={after.sources} label="这份战报的出处" />
            </>
          ) : error ? (
            <div role="status"><p className="text-[15px] font-bold text-alert">{error}</p><button type="button" className="btn-ghost mt-2 min-h-11" onClick={retryReport}>重新生成</button></div>
          ) : (
            <Spinner text="小号在写战报…" />
          )}
        </div>
        <Disclaimer />
      </div>
      <section className="shrink-0 rounded-t-[28px] bg-cream-2 px-5 pb-4 pt-3 shadow-[0_-6px_20px_rgb(91_50_32/0.08)]" aria-label="评一下这条路">
        <h3 className="text-[17px] font-black">这条路今天怎么样？</h3>
        {walk.rating ? (
          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} role="status">
            <p className="mt-2 flex items-center gap-2 text-[15px] font-bold">
              <Badge text={walk.rating === 'good' ? '好' : '不好'} />
              记住了，下次问「今天怎么遛」会参考这次{walk.note ? `：「${walk.note}」` : ''}。
            </p>
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn-ghost flex-1 bg-cream" onClick={() => navigate({ name: 'map' })}>
                <Icon name="map" size={18} /> 看我的地图
              </button>
              <button type="button" className="btn-primary min-h-11 flex-1 text-[16px]" onClick={() => navigate({ name: 'today' })}>
                回首页
              </button>
            </div>
          </motion.div>
        ) : (
          <>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="加一句（可选）">
              {NOTES.map((n) => (
                <button key={n} type="button" aria-pressed={note === n} className="chip min-h-10 bg-cream text-[14px] aria-pressed:bg-btn" onClick={() => setNote(note === n ? null : n)}>
                  {n}
                </button>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn-primary flex-1" onClick={() => rate('good')}>
                <Icon name="thumbUp" /> 好
              </button>
              <button type="button" className="btn-ghost min-h-14 flex-1 bg-cream text-[18px] font-black" onClick={() => rate('bad')}>
                <Icon name="thumbDown" /> 不好
              </button>
            </div>
          </>
        )}
      </section>
      {shareOpen && route && matchingGeometry && profile && <ShareSheet open onClose={() => setShareOpen(false)} petName={profile.name} route={route} startedAt={walk.started_at} />}
    </>
  );
}
