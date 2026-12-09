/**
 * 首页「今天怎么遛」（国际地图产品标准重构）：
 * 首屏聚焦「卡通点亮地图 + 单张悬浮白色推荐卡（含快捷筛选、开始遛主按钮、语音/提问入口）」，
 * 其余 AI 选路依据、天气说明、备选路线、公共资料均通过渐进式披露（1 次点击展开）呈现，
 * 兼顾真实宠物主的 2 秒决策效率与评委对后端规则/出处的深度查验。
 */
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Icon } from '../components/Icon';
import { Disclaimer, Labels, Notices, Speech, Spinner } from '../components/bits';
import { DISTANCE_OPTIONS, formatDistance } from '../lib/format';
import { navigate } from '../lib/router';
import { IS_PUBLIC, repo } from '../lib/services';
import { useApp, type Filters } from '../lib/state';
import { AskSheet } from './today/AskSheet';
import { FactList } from './today/FactList';
import { HoldToTalk } from './today/HoldToTalk';
import { AlternateCard, RoutePreviewMap } from './today/RouteCard';
import { WhyCard } from './today/WhyCard';
import { FogMap, fogTaskCount } from '../components/FogMap';
import { ExploreHudPill } from '../components/ExploreHud';
import { Sheet } from '../components/Sheet';
import { GeographicMap } from '../components/GeographicMap';
import { PublicRecords } from '../components/PublicRecords';
import { WalkConditionsAndExplanation } from '../components/WalkConditionsAndExplanation';
import { litState } from '../lib/lit';
import { constraintLine, routeStyle } from '../lib/route-style';
import { useAllRoutes } from '../lib/use-routes';

function CompactFilterBar({ filters, onChange }: { filters: Filters; onChange: (f: Filters) => void }) {
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="筛选">
      <div className="flex gap-1 rounded-full bg-[#F3F5EE] p-1">
        {DISTANCE_OPTIONS.map((o) => {
          const active = filters.walk_distance === o.value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange({ ...filters, walk_distance: o.value })}
              className={`flex min-h-9 flex-1 items-center justify-center gap-1 rounded-full text-[13px] font-extrabold transition-colors ${
                active ? 'bg-white text-ink shadow-[0_2px_8px_rgb(75_46_31/0.10)]' : 'text-ink-3'
              }`}
            >
              <span>{o.label}</span>
              <span className="text-[11px] font-bold opacity-70">{o.hint}</span>
            </button>
          );
        })}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          aria-pressed={filters.prefer_water}
          onClick={() => onChange({ ...filters, prefer_water: !filters.prefer_water })}
          className={`flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full border text-[13px] font-extrabold transition-colors ${
            filters.prefer_water
              ? 'border-[#7B5CE0]/30 bg-[#F2EEFC] text-[#5E48B2]'
              : 'border-ink/[0.06] bg-[#F7F8F3] text-ink-2'
          }`}
        >
          <Icon name="water" size={16} />
          水边
        </button>
        <button
          type="button"
          aria-pressed={filters.save_effort}
          onClick={() => onChange({ ...filters, save_effort: !filters.save_effort })}
          className={`flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full border text-[13px] font-extrabold transition-colors ${
            filters.save_effort
              ? 'border-[#7B5CE0]/30 bg-[#F2EEFC] text-[#5E48B2]'
              : 'border-ink/[0.06] bg-[#F7F8F3] text-ink-2'
          }`}
        >
          <Icon name="bench" size={16} />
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
  const [detailsOpen, setDetailsOpen] = useState(false);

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
        {/* 顶部地图画布：干净通透，右上角悬浮探索环 HUD */}
        <section className={`today-map-stage ${IS_PUBLIC ? '' : 'today-street-map'} relative overflow-hidden bg-map`} aria-label="今天的路线地图">
          {!IS_PUBLIC ? (
            <GeographicMap routeId={main?.id} expectedVersion={route?.geometry_version} litIds={lit?.litIds} view="today" />
          ) : routes && route && lit && main ? (
            <FogMap routes={routes} litIds={lit.litIds} focusId={main.id} mode="focus" samples label={`今天推荐${main.name}，路线形状为示意`} />
          ) : routeError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2" role="status">
              <p className="text-[14px] font-bold">暂时未取到路线图。</p>
              <button type="button" className="btn-ghost min-h-10" onClick={retryRoutes}>重新读取路线</button>
            </div>
          ) : noRecommendation || outboundError || (main && routes && !route) ? (
            <p className="flex h-full items-center justify-center text-[14px] font-bold text-ink-3">暂无可展示的路线图</p>
          ) : (
            <div className="flex h-full items-center justify-center"><Spinner text="在铺地图…" /></div>
          )}

          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col items-end gap-2 px-3.5 pt-3.5">
            {lit && (IS_PUBLIC || main) && (
              <ExploreHudPill
                exploredPct={lit.exploredPct}
                doneTasks={lit.unlocked.length}
                totalTasks={route && main ? (IS_PUBLIC ? fogTaskCount(route, true) : 3) : 0}
                subLabel="已探索 · 示意"
                onTasksClick={() => navigate({ name: 'map' })}
              />
            )}
            <button
              type="button"
              onClick={() => navigate({ name: 'board' })}
              className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-white/95 bg-white/92 px-3 py-1.5 text-[12px] font-black text-ink shadow-[0_6px_16px_rgb(75_46_31/0.12)] backdrop-blur-md active:scale-95"
            >
              🏆 公园榜
            </button>
          </div>
        </section>

        {/* 核心悬浮白卡：一屏完成「看推荐 → 调偏好 → 开始遛 / 语音提问」 */}
        <section
          className="today-route-ticket relative z-10 mx-3 -mt-14 rounded-[30px] border border-white/95 bg-white/96 px-4 pb-4 pt-3.5 shadow-[0_14px_36px_rgb(75_46_31/0.12)] backdrop-blur-md"
          aria-label="今天推荐"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-black" style={{ background: style.color }} title={style.why}>
              {profile.name} · {style.name}
            </span>
            {outbound && (
              <Labels item={outbound} extra={outbound.fallback ? ['兜底文案'] : outbound.writer === 'rules' ? ['规则生成'] : []} />
            )}
          </div>

          {main ? (
            <div className="mt-3">
              <div className="flex items-baseline justify-between gap-2">
                <h1 className="text-[22px] font-black leading-tight text-ink">{main.name}</h1>
                <span className="shrink-0 text-[14px] font-black tabular-nums text-[#6B4FD3]">{main.duration_min} 分钟</span>
              </div>
              {reason && <p className="mt-1.5 text-[14px] font-bold leading-snug text-ink-2">{reason}</p>}
              <p className="mt-1 text-[12px] font-bold text-ink-3">{constraintLine(profile, beforeSeven)}</p>
            </div>
          ) : outboundError || noRecommendation ? (
            <div className="mt-3 text-center" role="status">
              <p className="text-[14px] font-bold text-ink-2">{outboundError ? '暂时未取到今天的推荐。' : '当前条件下还没有合适路线，可调整下方条件。'}</p>
              {outboundError && (
                <button type="button" className="btn-ghost mt-2 min-h-10" onClick={() => void askToday()}>再试一次</button>
              )}
            </div>
          ) : (
            <div className="py-3"><Spinner text="小号在挑路线…" /></div>
          )}

          {/* 快捷筛选条：紧贴推荐，调节后地图与路线即时响应 */}
          <div className="mt-2.5">
            <CompactFilterBar filters={filters} onChange={(f) => void askToday(undefined, f)} />
          </div>

          {/* 主行动区：开始遛 + 比较路线 + 语音/打字问小号 */}
          <div className="mt-3 flex items-center gap-2">
            {main && (
              <button type="button" className="btn-primary flex-1" onClick={() => go(main.id)}>
                开始遛 <span aria-hidden="true">→</span>
              </button>
            )}
            {main && (
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={alternates.length ? `比较路线（${choices.length}）` : '查看路线详情'}
                title={alternates.length ? `比较路线（${choices.length}）` : '查看路线详情'}
                onClick={() => setCompareId(main.id)}
                className="h-[54px] shrink-0 rounded-full border border-ink/10 bg-[#F7F8F3] px-4 text-[14px] font-black text-ink shadow-xs transition-transform active:scale-95"
              >
                {alternates.length ? '比较' : '详情'}
              </button>
            )}
            <button
              type="button"
              aria-label={`问问${profile.name}`}
              title={`问问${profile.name}`}
              onClick={() => openAsk(null)}
              className="flex size-[54px] shrink-0 items-center justify-center rounded-full border border-ink/10 bg-[#F7F8F3] text-ink shadow-xs transition-transform active:scale-95"
            >
              <Icon name="send" size={20} />
            </button>
          </div>
        </section>

        {/* 渐进式披露区：1 次点击展开 AI 选路依据、天气、备选路线与公共资料，默认保持界面极简 */}
        <div className="flex flex-col gap-3 px-3 pb-4 pt-3">
          {outboundError && outbound && (
            <p className="text-center text-[13px] font-bold text-alert" role="alert">{outboundError}</p>
          )}
          {outbound && outbound.notices.length > 0 && <Notices notices={outbound.notices} />}

          <section className="overflow-hidden rounded-[24px] border border-white/90 bg-white/88 shadow-[0_6px_20px_rgb(75_46_31/0.06)]">
            <button
              type="button"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((v) => !v)}
              className="flex min-h-12 w-full items-center justify-between px-4 py-3 text-left"
            >
              <div className="min-w-0">
                <p className="text-[14px] font-black text-ink">选路依据、天气与备选路线</p>
                <p className="truncate text-[12px] font-bold text-ink-3">
                  {outbound ? `${profile.name}的话 · ${alternates.length > 0 ? `${alternates.length} 条备选 · ` : ''}数据出处与公共资料` : '展开查看完整规则与出处'}
                </p>
              </div>
              <Icon name="chevron" size={18} className={`shrink-0 text-ink-3 transition-transform ${detailsOpen ? 'rotate-90' : ''}`} />
            </button>

            <AnimatePresence initial={false}>
              {detailsOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22 }}
                  className="overflow-hidden"
                >
                  <div className="flex flex-col gap-3 border-t border-ink/[0.06] px-4 pb-4 pt-3">
                    {!IS_PUBLIC && (
                      <HoldToTalk onText={(t) => { openAsk(null); void askToday(t); }} onUnavailable={openAsk} />
                    )}
                    {outbound && (
                      <Speech name={profile.name} size={46}>
                        {outbound.reply}
                      </Speech>
                    )}
                    {outbound && <WhyCard trace={outbound.trace} writer={outbound.writer} />}
                    {!IS_PUBLIC && <WalkConditionsAndExplanation route={outboundStatus === 'ready' ? main : undefined} />}
                    {alternates.map((r) => (
                      <AlternateCard key={r.id} route={r} onGo={() => go(r.id)} />
                    ))}
                    {outbound && <FactList facts={outbound.facts} />}
                    <PublicRecords />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        </div>

        <Disclaimer />
      </div>
      <Sheet open={compareId !== null && !!compared} title={alternates.length ? '比较路线' : '路线详情'} onClose={() => setCompareId(null)}>
        {compared && <>
          {alternates.length > 0 && <div className="route-choices" role="group" aria-label="选一条路线">
            {choices.map((r, i) => <button type="button" key={r.id} aria-pressed={r.id === compared.id} className="chip" onClick={() => setCompareId(r.id)}>{i === 0 ? '首选' : '备选 ' + i}</button>)}
          </div>}
          <div key={compared.id} className="card overflow-hidden">
            {comparedGeometry ? <RoutePreviewMap detail={comparedGeometry} /> :
              routeError ? <button type="button" className="btn-ghost" onClick={retryRoutes}>重新读取路线图</button> :
              <Spinner text="在铺地图…" />}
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
