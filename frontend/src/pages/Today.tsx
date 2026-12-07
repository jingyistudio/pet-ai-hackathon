/**
 * 首页「今天怎么遛」（Q6）：吉祥物一句话、一张推荐路线卡、筛选（想走多远、水边、省力）、
 * 大的「按住说话」按钮；每条说法都能展开看出处。
 */
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Icon } from '../components/Icon';
import { Disclaimer, Labels, Notices, Speech, Spinner } from '../components/bits';
import { DISTANCE_OPTIONS } from '../lib/format';
import { navigate } from '../lib/router';
import { IS_PUBLIC } from '../lib/services';
import { useApp, type Filters } from '../lib/state';
import { AskSheet } from './today/AskSheet';
import { FactList } from './today/FactList';
import { HoldToTalk } from './today/HoldToTalk';
import { AlternateCard, RouteCard } from './today/RouteCard';
import { WhyCard } from './today/WhyCard';
import { FogMap, fogTaskCount } from '../components/FogMap';
import { Sheet } from '../components/Sheet';
import { formatDistance } from '../lib/format';
import { GeographicMap } from '../components/GeographicMap';
import { PublicRecords } from '../components/PublicRecords';
import { WalkConditionsAndExplanation } from '../components/WalkConditionsAndExplanation';
import { litState } from '../lib/lit';
import { constraintLine, routeStyle } from '../lib/route-style';
import { repo } from '../lib/services';
import { useAllRoutes } from '../lib/use-routes';

function FilterBar({ filters, onChange }: { filters: Filters; onChange: (f: Filters) => void }) {
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="筛选">
      <div className="flex gap-1 rounded-full bg-cream/70 p-1">
        {DISTANCE_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={filters.walk_distance === o.value}
            onClick={() => onChange({ ...filters, walk_distance: o.value })}
            className="chip min-h-11 flex-1 flex-col justify-center gap-0 bg-transparent leading-tight aria-pressed:bg-btn aria-pressed:text-ink"
          >
            {o.label}
            <span className="text-[11px] font-bold opacity-75">{o.hint}</span>
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <button type="button" aria-pressed={filters.prefer_water} onClick={() => onChange({ ...filters, prefer_water: !filters.prefer_water })} className="chip flex-1 justify-center">
          <Icon name="water" size={18} />
          水边
        </button>
        <button type="button" aria-pressed={filters.save_effort} onClick={() => onChange({ ...filters, save_effort: !filters.save_effort })} className="chip flex-1 justify-center">
          <Icon name="bench" size={18} />
          我想省力
        </button>
      </div>
    </div>
  );
}

export function TodayPage() {
  const { profile, filters, outbound, outboundStatus, outboundError, askToday } = useApp();
  const { routes, error: routeError, retry: retryRoutes } = useAllRoutes();
  const [compareId, setCompareId] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [askNote, setAskNote] = useState<string | null>(null);

  useEffect(() => {
    if (!outbound && outboundStatus === 'idle') void askToday();
  }, [outbound, outboundStatus, askToday]);

  if (!profile) return null;
  const main = outbound?.routes.find((r) => !r.alternate) ?? outbound?.routes[0];
  const route = routes?.find((r) => r.id === main?.id);
  const noRecommendation = outboundStatus === 'ready' && !main;
  const alternates = outbound?.routes.filter((r) => r !== main) ?? [];
  const choices = main ? [main, ...alternates] : [];
  const compared = choices.find(r => r.id === compareId) ?? main;
  const comparedGeometry = routes?.find(r => r.id === compared?.id);
  const go = (routeId: string) => navigate({ name: 'walk', routeId });
  const lit = routes ? litState(repo.listWalks(), routes) : null;
  const style = routeStyle(profile);
  const reasons = main?.why.split('；') ?? [];
  const reason = reasons.filter((r) => !r.includes('在你选的距离里')).pop() ?? reasons[0] ?? '';
  const beforeSeven = outbound?.facts.some((f) => f.kind === 'rule') ?? false;

  const openAsk = (note: string | null) => {
    setAskNote(note);
    setAskOpen(true);
  };

  return (
    <>
      <div className="scroll-area flex-1">
        <section className={`today-map-stage ${IS_PUBLIC ? '' : 'today-street-map'} relative overflow-hidden bg-map`} aria-label="今天的路线地图">
          {!IS_PUBLIC ? <GeographicMap routeId={main?.id} expectedVersion={route?.geometry_version} litIds={lit?.litIds} view="today" /> : routes && route && lit && main ? (
            <FogMap routes={routes} litIds={lit.litIds} focusId={main.id} mode="focus" samples label={`今天推荐${main.name}，路线形状为示意`} />
          ) : routeError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2" role="status">
              <p>暂时未取到路线图。</p>
              <button type="button" className="btn-ghost min-h-11" onClick={retryRoutes}>重新读取路线</button>
            </div>
          ) : noRecommendation || outboundError || (main && routes && !route) ? (
            <p className="flex h-full items-center justify-center text-[15px] font-bold">暂无可展示的路线图</p>
          ) : (
            <div className="flex h-full items-center justify-center"><Spinner text="在铺地图…" /></div>
          )}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 px-4 pt-4">
            {lit && (IS_PUBLIC || main) && <span title="这台设备上走过的推荐步道占可体验步道总长（模拟回放和定位实走都算）" className="rounded-full bg-cream px-4 py-2 text-[14px] font-extrabold shadow-[var(--shadow-soft)]">已探索 {lit.exploredPct}%（示意）</span>}
            {route && main && <span title="雾里的咖啡杯和宝箱是设计示意，不对应真实店铺或奖励" className="rounded-full bg-honey px-4 py-2 text-[14px] font-extrabold shadow-[var(--shadow-soft)]">任务点 {IS_PUBLIC ? fogTaskCount(route, true) : 2} 个（示例）</span>}
          </div>
        </section>
        <section className={`today-route-ticket relative z-10 mx-3 -mt-16 rounded-[34px] bg-cream px-5 pb-5 pt-5 text-center shadow-[0_10px_30px_rgb(75_46_31/0.12)]`} aria-label="今天推荐">
          <span className="inline-block rounded-full px-3 py-1 text-[13px] font-black" style={{ background: style.color }} title={style.why}>{profile.name} · {style.name}</span>
          {main ? (
            <>
              <h1 className="mt-2 text-[24px] font-black leading-tight">{main.name} · {main.duration_min} 分钟</h1>
              {reason && <p className="mt-2 text-[15px] font-bold text-ink-2">{reason}</p>}
              <p className="mt-1 text-[14px] font-bold text-ink-3">{constraintLine(profile, beforeSeven)}</p>
              <button type="button" className="btn-primary mt-4 w-full" onClick={() => go(main.id)}>
                开始遛 <span aria-hidden="true">→</span>
              </button>
              <button className="route-compare-link" type="button" aria-haspopup="dialog" onClick={() => setCompareId(main.id)}>{alternates.length ? `比较路线（${choices.length}）` : '查看路线详情'}</button>
            </>
          ) : outboundError || noRecommendation ? (
            <p className="mt-3 text-[15px]" role="status">{outboundError ? '暂时未取到今天的推荐。' : '当前条件下还没有合适路线，可调整下方条件。'}</p>
          ) : (
            <div className="py-4"><Spinner text="小号在挑路线…" /></div>
          )}
        </section>
        <div className="flex flex-col gap-4 px-4 pb-4 pt-4">
          <PublicRecords />
          <AnimatePresence mode="wait">
            <motion.div key={outbound?.reply ?? outboundStatus} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              {outboundStatus === 'loading' && !outbound ? (
                <Speech name={profile.name}><Spinner text="正在按档案与散步记录选路…" /></Speech>
              ) : outbound ? (
                <Speech name={profile.name}>
                  {outbound.reply}
                  <span className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Labels item={outbound} extra={outbound.fallback ? ['兜底文案'] : outbound.writer === 'rules' ? ['规则生成'] : []} />
                  </span>
                </Speech>
              ) : (
                <Speech name={profile.name}>{outboundError ?? '我在呢。'}</Speech>
              )}
            </motion.div>
          </AnimatePresence>
          {outboundError && outbound && <p className="text-center text-[14px] font-bold text-alert" role="alert">{outboundError}</p>}
          {outboundError && !outbound && (
            <button type="button" className="btn-ghost self-center" onClick={() => void askToday()}>再试一次</button>
          )}
          <FilterBar filters={filters} onChange={(f) => void askToday(undefined, f)} />
          {outbound && <Notices notices={outbound.notices} />}
          {main && <RouteCard route={main} onGo={() => go(main.id)} />}
          {outbound && <WhyCard trace={outbound.trace} writer={outbound.writer} />}
          {!IS_PUBLIC && <WalkConditionsAndExplanation route={outboundStatus === 'ready' ? main : undefined} />}
          {alternates.map((r) => (
            <AlternateCard key={r.id} route={r} onGo={() => go(r.id)} />
          ))}
          {outbound && <FactList facts={outbound.facts} />}
          <div className="flex gap-2">
            {IS_PUBLIC ? (
              <button type="button" className="btn-ghost min-h-14 flex-1 bg-cream" onClick={() => openAsk(null)}>
                <Icon name="send" />
                问问{profile.name}
              </button>
            ) : (
              <>
                <HoldToTalk onText={(t) => { openAsk(null); void askToday(t); }} onUnavailable={openAsk} />
                <button type="button" aria-label="打字问" className="btn-ghost min-h-14 w-14 shrink-0 bg-cream px-0" onClick={() => openAsk(null)}>
                  <Icon name="send" />
                </button>
              </>
            )}
          </div>
        </div>
        <Disclaimer />
      </div>
      <Sheet open={compareId !== null && !!compared} title={alternates.length ? '比较路线' : '路线详情'} onClose={() => setCompareId(null)}>
        {compared && <>
          {alternates.length > 0 && <div className="route-choices" role="group" aria-label="选一条路线">
            {choices.map((r, i) => <button type="button" key={r.id} aria-pressed={r.id === compared.id} className="chip" onClick={() => setCompareId(r.id)}>{i === 0 ? '首选' : '备选 ' + i}</button>)}
          </div>}
          <div className="route-compare-map" key={compared.id}>
            {!IS_PUBLIC ? <GeographicMap view="detail" routeId={compared.id} expectedVersion={comparedGeometry?.geometry_version} /> :
              comparedGeometry ? <FogMap routes={[comparedGeometry]} litIds={lit?.litIds ?? new Set()} focusId={compared.id} mode="focus" /> :
              <p role="status">路线图暂未就绪</p>}
          </div>
          <div aria-live="polite" className="route-compare-copy"><h3>{compared.name}</h3>
            <b>{formatDistance(compared.distance_m)} · 约 {compared.duration_min} 分钟</b><p>{compared.why}</p>
          </div>
          <Notices notices={compared.notices} />
          <button type="button" className="btn-primary mt-3 w-full" onClick={() => go(compared.id)}>选这条，开始遛</button>
        </>}
      </Sheet>
      <AskSheet open={askOpen} onClose={() => setAskOpen(false)} note={askNote} />
    </>
  );
}
