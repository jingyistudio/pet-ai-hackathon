/**
 * 模拟遛狗（Q8）：地图＋按 trigger_at_m 依次弹出的事件卡。约 60 秒走完，卡片停 4 秒；
 * 点卡片「停一下」暂停，方便讲解。走完点「看战报」。整段是模拟，不用真实定位。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { createPlayback, dismissCard, progressOf, tick, togglePause, type PlaybackState } from '../../../shared/walk/playback.js';
import { Icon } from '../components/Icon';
import { Badge, Notices, PageHeader, Spinner } from '../components/bits';
import { RouteMap } from '../components/RouteMap';
import { formatDistance } from '../lib/format';
import { parseDeparture, parseRoute } from '../lib/parse';
import { navigate } from '../lib/router';
import { api, repo } from '../lib/services';
import { useApp } from '../lib/state';
import type { Departure, RouteDetail } from '../lib/types';
import { rememberSeenCards } from '../lib/walk-session';
import { CardChip, EventCardView } from './walk/EventCardView';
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
  const seen = departure.cards.filter((c) => state.shownIds.includes(c.id) && c.id !== state.activeCardId);
  const walked = progressOf(state) * route.distance_m;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {back}
      {modes}
      <div className="walk-progress-card mx-4 overflow-hidden rounded-[28px] bg-cream-2 shadow-[var(--shadow-soft)]">
        <RouteMap route={route} progress={progressOf(state)} markers={markers} height={300} />
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <div>
            <p className="text-[15px] font-black">{route.name}</p>
            <p className="text-[13px] font-bold tabular-nums text-ink-2">
              模拟进度 {formatDistance(walked)} / {formatDistance(route.distance_m)}
              {route.path_source === 'sketch' && ' · 路线形状为示意'}
            </p>
          </div>
          {!state.done && (
            <button type="button" aria-label={state.paused ? '接着走' : '暂停'} className="btn-ghost size-11 px-0" onClick={() => setState((s) => (s ? togglePause(s) : s))}>
              <Icon name={state.paused ? 'play' : 'pause'} />
            </button>
          )}
        </div>
        <div className="h-1.5 bg-sand">
          <div className="walk-progress-fill h-full" style={{ width: `${progressOf(state) * 100}%` }} />
        </div>
      </div>
      <div className="scroll-area mt-3 flex-1 px-4 pb-4">
        <Notices notices={route.notices} />
        <ul className="mt-3 flex flex-col gap-2" aria-label="路上遇到的">
          {seen.map((c) => (
            <CardChip key={c.id} card={c} />
          ))}
        </ul>
        {state.done && <div className="h-44" aria-hidden="true" />}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-4" aria-live="polite">
        <AnimatePresence>
          {state.done && (
            <motion.div key="done" className="card pointer-events-auto p-5 text-center" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }}>
              <p className="text-[22px] font-black">这段走完啦</p>
              <p className="mt-1 text-[14px] font-bold text-ink-2">路上遇到 {state.shownIds.length} 件事</p>
              <button type="button" className="btn-primary mt-4 w-full" onClick={finish}>
                看战报
              </button>
            </motion.div>
          )}
          {active && (
            <motion.div
              key={active.id}
              className="pointer-events-auto"
              initial={{ y: 140, opacity: 0, rotate: -2 }}
              animate={{ y: 0, opacity: 1, rotate: 0 }}
              exit={{ y: 60, opacity: 0, scale: 0.92 }}
              transition={{ type: 'spring', damping: 22, stiffness: 260 }}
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
  );
}
