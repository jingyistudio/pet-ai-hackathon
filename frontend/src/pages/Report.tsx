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
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { routes: allRoutes, error: catalogError, retry: retryCatalog } = useAllRoutes();
  const gain = walk && allRoutes ? walkGain(repo.listWalks(), walk.id, allRoutes) : null;
  const seenCount = walk ? seenCardsOf(walk.id).length : 0;
  const unlockedCount = gain ? Math.max(gain.newlyUnlocked.length, seenCount) : (seenCount || null);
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
          <button type="button" aria-label="返回" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white/95 shadow-[0_4px_12px_rgba(30,24,42,0.1)] ring-1 ring-ink/[0.05]" onClick={() => navigate({ name: 'today' })}>
            <Icon name="back" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-[32px] font-black leading-tight">今晚的战报</h1>
            <p className="text-[14px] font-bold text-ink-3">{profile?.name} · {formatDistance(walk.distance_m)} · {formatMinutes(walk.duration_min)} <span className="whitespace-nowrap">（{isGps ? '定位实走' : walk.simulated ? '模拟数据' : formatWalkTime(walk.started_at)}）</span></p>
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
            {gain && gain.gainPct > 0 && <span className="absolute left-3 top-3 z-10 rounded-full bg-gradient-to-b from-[#FFB84D] to-[#F59326] px-4 py-1.5 text-[14px] font-black text-white shadow-[0_6px_16px_rgb(245_147_38/0.35)]">新亮起 +{gain.gainPct}%</span>}
          </div>
          <article className="rounded-[30px] border border-white/95 bg-white/96 px-5 pb-5 pt-5 shadow-[0_12px_32px_rgb(75_46_31/0.10)]">
            <h2 className="text-[22px] font-black leading-tight">{gain?.isNewRoute ? '今晚走了一条新路' : after?.report.title ?? walk.route_name}</h2>
            {gain?.isNewRoute && <p className="mt-0.5 text-[13px] font-bold text-ink-3">{walk.route_name}</p>}
            <dl className="mt-4 grid grid-cols-3 gap-2">
              <div className="rounded-[20px] bg-[#F4F0FC] px-2.5 py-3 text-center">
                <span className="text-[16px]" aria-hidden="true">🐾</span>
                <dd className="mt-0.5 text-[28px] font-black leading-none tabular-nums text-[#5E48B2]">{(walk.distance_m / 1000).toFixed(1)}</dd>
                <dt className="mt-1 text-[12px] font-extrabold text-[#6B4FD3]/80">公里</dt>
              </div>
              <div className="rounded-[20px] bg-[#FFF4DA] px-2.5 py-3 text-center">
                <span className="text-[16px]" aria-hidden="true">⏱️</span>
                <dd className="mt-0.5 text-[28px] font-black leading-none tabular-nums text-[#9A530B]">{walk.duration_min}</dd>
                <dt className="mt-1 text-[12px] font-extrabold text-[#B45309]/80">分钟</dt>
              </div>
              <div className="rounded-[20px] bg-[#E9F8EE] px-2.5 py-3 text-center">
                <span className="text-[16px]" aria-hidden="true">🎁</span>
                <dd className="mt-0.5 text-[28px] font-black leading-none tabular-nums text-[#1F7A3E]">{unlockedCount ?? '—'}</dd>
                <dt className="mt-1 text-[12px] font-extrabold text-[#1F7A3E]/80">处解锁</dt>
              </div>
            </dl>
            {catalogError && <button type="button" className="btn-ghost mt-2 min-h-10" onClick={retryCatalog}>重新读取解锁记录</button>}
            {gain && (
              <p className="mt-3.5 flex flex-wrap gap-1.5">
                <span className="rounded-full bg-[#F4F0FC] px-3.5 py-1 text-[13px] font-black text-[#6B4FD0]">探索 +{gain.gainPct}%</span>
                <span className="rounded-full bg-[#FFF0D6] px-3.5 py-1 text-[13px] font-black text-[#9A530B]">累计探索 {gain.exploredPct}%</span>
                {gain.newlyUnlocked.map((n) => <span key={n} className="rounded-full bg-[#E9F8EE] px-3.5 py-1 text-[13px] font-black text-[#1F7A3E]">新解锁：{n}</span>)}
              </p>
            )}
            {after ? (
              <div className="mt-4">
                <Speech name={profile?.name} size={46}>
                  {after.report.text}
                  <span className="mt-1.5 flex flex-wrap gap-1.5"><Labels item={after} extra={after.fallback ? ['兜底文案'] : []} /></span>
                </Speech>
              </div>
            ) : error ? (
              <div className="mt-3" role="status">
                <p className="text-[14px] font-bold text-alert">{error}</p>
                <button type="button" className="btn-ghost mt-2 min-h-10" onClick={retryReport}>重新生成</button>
              </div>
            ) : (
              <div className="mt-2"><Spinner text="小号在写战报…" /></div>
            )}
            <button type="button" className="btn-primary mt-4 w-full" onClick={() => setShareOpen(true)} disabled={!matchingGeometry}>
              🗺️ 生成纪念地图明信片
            </button>
            <p className="mt-2.5 text-center text-[12px] font-bold text-ink-3">路线只存在本机，分享时只给裁剪后的轮廓</p>
          </article>

          {after && (
            <section className="overflow-hidden rounded-[24px] border border-white/90 bg-white/88 shadow-[0_6px_20px_rgb(75_46_31/0.06)]">
              <button
                type="button"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((v) => !v)}
                className="flex min-h-12 w-full items-center justify-between px-4 py-3 text-left"
              >
                <span className="text-[14px] font-black text-ink">战报亮点与数据出处</span>
                <Icon name="chevron" size={18} className={`text-ink-3 transition-transform ${detailsOpen ? 'rotate-90' : ''}`} />
              </button>
              {detailsOpen && (
                <div className="flex flex-col gap-3 border-t border-ink/[0.06] px-4 pb-4 pt-3">
                  {after.report.highlights.length > 0 && (
                    <ul className="flex flex-col gap-2">
                      {after.report.highlights.map((h) => (
                        <li key={h} className="flex items-center gap-2 text-[14px] font-bold text-ink-2">
                          <Icon name="check" size={17} className="shrink-0 text-olive-deep" /> {h}
                        </li>
                      ))}
                    </ul>
                  )}
                  <SourceToggle sources={after.sources} label="这份战报的出处" />
                </div>
              )}
            </section>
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
      {route && matchingGeometry && profile && (
        <ShareSheet
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          petName={profile.name}
          route={route}
          startedAt={walk.started_at}
          durationMin={walk.duration_min}
          gainPct={gain?.gainPct}
          unlockedCount={unlockedCount ?? 0}
        />
      )}
    </>
  );
}
