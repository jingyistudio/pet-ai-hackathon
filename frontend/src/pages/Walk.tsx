/**
 * 模拟遛狗（Q8）：地图＋按 trigger_at_m 依次弹出的事件卡。约 60 秒走完，卡片停 4 秒；
 * 点卡片「停一下」暂停，方便讲解。走完点「看战报」。整段是模拟，不用真实定位。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { createPlayback, dismissCard, progressOf, tick, togglePause, type PlaybackState } from '../../../shared/walk/playback.js';
import { Icon } from '../components/Icon';
import { Badge, Notices, PageHeader, Spinner } from '../components/bits';
import { ExploreHudPill } from '../components/ExploreHud';
import { RouteMap } from '../components/RouteMap';
import { formatDistance } from '../lib/format';
import { parseDeparture, parseRoute } from '../lib/parse';
import { navigate } from '../lib/router';
import { api, repo } from '../lib/services';
import { useApp } from '../lib/state';
import type { Departure, RouteDetail } from '../lib/types';
import { rememberSeenCards } from '../lib/walk-session';
import { EventCardView } from './walk/EventCardView';
import { GpsWalk } from './walk/GpsWalk';

const DURATION_MS = 60000;
const HOLD_MS = 4000;

function usePlayback(route: RouteDetail | null, departure: Departure | null, speed: number, enabled = true) {
  const [state, setState] = useState<PlaybackState | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    if (!enabled || !route || !departure || route.recommendation_eligible === false) return;
    setState(createPlayback({ distanceM: route.distance_m, cards: departure.cards, durationMs: DURATION_MS, holdMs: HOLD_MS }));
    let last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      const dt = Math.min(100, now - last) * speedRef.current;
      last = now;
      setState((s) => (s ? tick(s, dt) : s));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [route, departure, enabled]);

  return [state, setState] as const;
}

export function WalkPage({ routeId }: { routeId: string }) {
  const { profile, speed } = useApp();
  const [route, setRoute] = useState<RouteDetail | null>(null);
  const [departure, setDeparture] = useState<Departure | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'sim' | 'gps'>('sim');
  const [state, setState] = usePlayback(route, departure, speed, mode === 'sim');

  useEffect(() => {
    if (!profile) return;
    let alive = true;
    setError(null);
    setRoute(null);
    setDeparture(null);
    api.route(routeId)
      .then(async ({ data }) => {
        if (!alive) return;
        const detail = parseRoute(data);
        setRoute(detail);
        if (detail.recommendation_eligible === false) return;
        const d = await api.say({ moment: 'departure', profile, route_id: routeId });
        if (alive) setDeparture(parseDeparture(d.data));
      })
      .catch((err) => {
        console.error('[walk] 出发数据取不到', err);
        if (alive) setError('路线没取到，回首页换一条？');
      });
    return () => {
      alive = false;
    };
  }, [profile, routeId]);

  const markers = useMemo(() => {
    if (!route || !departure || !state) return [];
    return departure.cards.map((c) => ({
      id: c.id,
      at: Math.min(1, c.trigger_at_m / route.distance_m),
      seen: state.shownIds.includes(c.id),
      highlight: state.activeCardId === c.id,
    }));
  }, [route, departure, state]);

  const finish = () => {
    if (!route || !state) return;
    const walk = repo.saveWalk({ route_id: route.id, route_name: route.name, geometry_version: route.geometry_version, duration_min: route.duration_min, distance_m: route.distance_m, simulated: true });
    rememberSeenCards(walk.id, state.shownIds);
    navigate({ name: 'report', walkId: walk.id });
  };

  const back = <PageHeader title={mode === 'gps' ? '定位记录散步' : '模拟遛狗'} onBack={() => navigate({ name: 'today' })} right={<Badge text={mode === 'gps' ? '实走' : '模拟'} />} />;
  const modes = (
    <div className="mx-4 mb-3 flex gap-1 rounded-full bg-cream-2 p-1" role="group" aria-label="散步方式">
      {([['sim', '模拟回放'], ['gps', '定位记录（实走）']] as const).map(([value, text]) => (
        <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)} className="chip min-h-11 flex-1 justify-center bg-transparent aria-pressed:bg-btn">{text}</button>
      ))}
    </div>
  );
  if (error) return <>{back}<p className="px-6 text-[16px] font-bold" role="alert">{error}</p></>;
  if (route?.recommendation_eligible === false) return <>{back}<div className="px-6 py-4">
    <p className="text-[16px] font-bold">此处仅供地图查看</p><p className="mt-2 text-[14px]">{route.access_note || '携犬准入尚待确认。'}</p>
    <button className="btn-ghost mt-3" onClick={() => navigate({ name: 'map' })}>回我的地图</button>
  </div></>;
  if (route && mode === 'gps') return <div className="relative flex min-h-0 flex-1 flex-col">{back}{modes}<GpsWalk route={route} /></div>;
  if (!route || !departure || !state) return <>{back}{route && modes}<div className="px-6"><Spinner text="小号在系牵引绳…" /></div></>;

  const active = departure.cards.find((c) => c.id === state.activeCardId) ?? null;
  const pct = progressOf(state);
  const walked = pct * route.distance_m;
  const totalTasks = Math.max(3, departure.cards.length);
  const doneTasks = state.shownIds.length;
  const nextCard = departure.cards.find((c) => !state.shownIds.includes(c.id));
  const exploredSimPct = Math.min(100, Math.round(38 + pct * 22));
  const walkMins = Math.max(1, Math.round(pct * route.duration_min));

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#EEF3E7]">
      {/* 全屏沉浸卡通点亮地图 */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        <RouteMap route={route} progress={pct} markers={markers} fill />

        {/* 悬浮顶部胶囊 HUD（复刻认可视觉：左返回，右圆形探索环 + 暖琥珀任务点 + 模式切换） */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 px-3.5 pt-3.5">
          <button
            type="button"
            onClick={() => navigate({ name: 'today' })}
            className="pointer-events-auto inline-flex h-10 items-center gap-1 rounded-full border border-white/95 bg-white/92 px-3.5 text-[14px] font-extrabold text-ink shadow-[0_6px_18px_rgb(75_46_31/0.12)] backdrop-blur-md active:scale-95"
          >
            <Icon name="back" size={16} />
            返回
          </button>

          <div className="flex flex-col items-end gap-2">
            <ExploreHudPill
              exploredPct={exploredSimPct}
              doneTasks={doneTasks}
              totalTasks={totalTasks}
              subLabel="已探索 · 模拟"
            />
            <div
              className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-white/95 bg-white/92 p-0.5 shadow-[0_4px_14px_rgb(75_46_31/0.10)] backdrop-blur-md"
              role="group"
              aria-label="散步方式"
            >
              {([['sim', '模拟回放'], ['gps', '定位实走']] as const).map(([value, text]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-extrabold transition-colors ${mode === value ? 'bg-[#7B5CE0] text-white' : 'text-ink-3'}`}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 路途事件动态浮卡 */}
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20" aria-live="polite">
          <AnimatePresence>
            {active && (
              <motion.div
                key={active.id}
                className="pointer-events-auto"
                initial={{ y: 80, opacity: 0, scale: 0.96 }}
                animate={{ y: 0, opacity: 1, scale: 1 }}
                exit={{ y: 40, opacity: 0, scale: 0.94 }}
                transition={{ type: 'spring', damping: 24, stiffness: 280 }}
              >
                <EventCardView
                  card={active}
                  paused={state.paused}
                  onToggle={() => setState((s) => (s ? togglePause(s) : s))}
                  onDismiss={() => setState((s) => (s ? dismissCard(s) : s))}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* 底部悬浮白色主控卡（严格对齐极简三层结构：下一站 → 进度胶囊与进度条 → 并排双按钮） */}
      <div className="relative z-20 mx-3 mb-3 -mt-4 rounded-[28px] border border-white/95 bg-white/96 p-4 shadow-[0_14px_36px_rgb(75_46_31/0.16)] backdrop-blur-md">
        <div className="min-w-0">
          <h2 className="truncate text-[21px] font-black leading-tight text-ink">
            {state.done ? '这段走完啦！' : nextCard ? `下一站 · ${nextCard.title}` : route.name}
          </h2>
          <p className="mt-1 text-[13px] font-bold tabular-nums text-ink-3">
            {formatDistance(walked)} · {walkMins} 分钟（模拟）
            {route.path_source === 'sketch' && ' · 路线示意'}
          </p>
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F2EEFC] px-3 py-1 text-[12px] font-extrabold text-[#5E48B2]">
            <span className="size-1.5 rounded-full bg-[#7B5CE0]" aria-hidden="true" />
            已完成 {doneTasks} / {totalTasks} 项 · 进度 {Math.round(pct * 100)}%
          </span>
        </div>

        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#EFEBF7]">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#8C6FE6] to-[#6B4FD3] transition-[width] duration-150"
            style={{ width: `${pct * 100}%` }}
          />
        </div>

        <div className="mt-3.5 flex items-center gap-2.5">
          <button type="button" className="btn-outline shrink-0 px-5" onClick={finish}>
            结束散步
          </button>
          {state.done ? (
            <button type="button" className="btn-primary flex-1" onClick={finish}>
              查看今日战报 →
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary flex-1"
              onClick={() => setState((s) => (s ? togglePause(s) : s))}
            >
              {state.paused ? '继续探索散步 →' : '暂停查看点位'}
            </button>
          )}
        </div>
        {route.notices.length > 0 && <div className="mt-2.5"><Notices notices={route.notices} /></div>}
      </div>
    </div>
  );
}
