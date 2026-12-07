/**
 * 我的地图（六屏第 02 屏，国际地图产品标准重构）：
 * 地图占满顶部主角视野（去掉冗余外部探索胶囊），下方浮起一张洁净推荐白卡，
 * 公共资料、探索口径说明与远期概念（无宠访客 / 商家）统一收进底部可展开抽屉卡，视觉干爽通透。
 */
import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { Badge, Disclaimer, Spinner } from '../components/bits';
import { ExploreHudPill } from '../components/ExploreHud';
import { FogMap } from '../components/FogMap';
import { GeographicMap } from '../components/GeographicMap';
import { PublicRecords } from '../components/PublicRecords';
import { litState } from '../lib/lit';
import { hrefOf, navigate } from '../lib/router';
import { IS_PUBLIC, repo } from '../lib/services';
import { useApp } from '../lib/state';
import { useAllRoutes } from '../lib/use-routes';

export function MapPage() {
  const { profile, outbound, outboundStatus, outboundError, askToday } = useApp();
  const { routes, error, retry } = useAllRoutes();
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    if (!outbound && outboundStatus === 'idle') void askToday();
  }, [outbound, outboundStatus, askToday]);

  if (!profile) return null;
  const main = outbound?.routes.find((r) => !r.alternate) ?? outbound?.routes[0];
  const lit = routes ? litState(repo.listWalks(), routes) : null;

  return (
    <div className="scroll-area flex-1">
      {/* 顶部主角地图：无多余堆叠标题栏，左上角原生区域切换，右上角悬浮探索环 HUD */}
      <div className="relative h-[450px] overflow-hidden bg-map">
        {lit && (
          <div className="pointer-events-none absolute right-3 top-3 z-20 flex flex-col items-end gap-2">
            <ExploreHudPill
              exploredPct={lit.exploredPct}
              subLabel="已探索 · 本机"
              doneTasks={lit.unlocked.length}
              totalTasks={Math.max(lit.unlocked.length, 3)}
            />
            <button
              type="button"
              onClick={() => navigate({ name: 'board' })}
              className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-white/95 bg-white/92 px-3 py-1.5 text-[12px] font-black text-ink shadow-[0_6px_16px_rgb(75_46_31/0.12)] backdrop-blur-md active:scale-95"
            >
              🏆 公园榜
            </button>
          </div>
        )}
        {!IS_PUBLIC ? (
          <GeographicMap view="overview" routeId={main?.id} litIds={lit?.litIds} />
        ) : routes && routes.length > 0 && lit ? (
          <FogMap routes={routes} litIds={lit.litIds} focusId={main?.id} mode="all" label="我的地图：走过的路线会点亮，其余在雾里（示意）" />
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center px-5 text-center text-[14px] font-bold" role="status">
            <p>暂时未取到路线图。</p>
            <button type="button" className="btn-ghost mt-2 min-h-10" onClick={retry}>重新读取路线</button>
          </div>
        ) : routes ? (
          <p className="flex h-full items-center justify-center px-5 text-[14px] font-bold text-ink-3">暂无可展示的路线图。</p>
        ) : (
          <div className="flex h-full items-center justify-center"><Spinner text="在铺地图…" /></div>
        )}
      </div>

      {/* 下方悬浮白色主卡 + 精简折叠扩展区 */}
      <div className="relative z-10 -mt-8 flex flex-col gap-3 px-3 pb-4">
        <section className="rounded-[28px] border border-white/95 bg-white/96 px-5 pb-5 pt-4 shadow-[0_14px_36px_rgb(75_46_31/0.12)] backdrop-blur-md" aria-label="今天推荐">
          <p className="text-[12px] font-extrabold text-ink-3">{profile.name} 的专属点亮地图</p>
          {main ? (
            <>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <h1 className="text-[20px] font-black leading-tight text-ink">{main.name}</h1>
                <span className="shrink-0 text-[14px] font-black tabular-nums text-[#6B4FD3]">{main.duration_min} 分钟</span>
              </div>
              <p className="mt-1.5 text-[14px] font-bold leading-snug text-ink-2">{main.why}</p>
              {lit && !lit.litIds.has(main.id) && (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#E9F8EE] px-3 py-1 text-[12px] font-extrabold text-[#1F7A3E]">
                  <span className="size-1.5 rounded-full bg-[#22C55E]" aria-hidden="true" />
                  走完这条会点亮一段新地图
                </p>
              )}
              <button type="button" className="btn-primary mt-4 w-full" onClick={() => navigate({ name: 'walk', routeId: main.id })}>
                开始遛 <Icon name="chevron" size={20} />
              </button>
              <a href={hrefOf({ name: 'today' })} className="mt-2.5 block text-center text-[13px] font-extrabold text-ink-3 underline underline-offset-2">
                调整距离、水边或省力偏好
              </a>
            </>
          ) : outboundError ? (
            <button type="button" className="btn-ghost mt-2 min-h-11 w-full" onClick={() => void askToday()}>推荐暂未取得，重新选路</button>
          ) : outboundStatus === 'ready' ? (
            <a className="btn-ghost mt-2 min-h-11 w-full" href={hrefOf({ name: 'today' })}>暂无合适路线，去调整条件</a>
          ) : (
            <Spinner text="小号在挑路线…" />
          )}
        </section>

        {/* 公共资料、探索口径与远期概念统一收纳，保持页面清爽 */}
        <section className="overflow-hidden rounded-[24px] border border-white/90 bg-white/88 shadow-[0_6px_20px_rgb(75_46_31/0.06)]" aria-label="更多与远期概念">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            className="flex min-h-12 w-full items-center justify-between px-4 py-3 text-left"
          >
            <span className="flex items-center gap-2 text-[14px] font-black text-ink">
              公共资料与远期概念 <Badge text="概念" />
            </span>
            <Icon name="chevron" size={18} className={`text-ink-3 transition-transform ${moreOpen ? 'rotate-90' : ''}`} />
          </button>

          {moreOpen && (
            <div className="flex flex-col gap-3 border-t border-ink/[0.06] px-4 pb-4 pt-3">
              <p className="text-[12px] font-bold leading-relaxed text-ink-3">
                {IS_PUBLIC
                  ? '底图和路线形状为示意，自带的示例历史不点亮地图。'
                  : '探索比例按本机走过的推荐步道计算（模拟回放走完或定位实走覆盖 60% 以上计入）。轨迹只存本机，携犬准入以现场为准。'}
              </p>
              <PublicRecords />
              <div className="flex flex-col gap-2">
                <a href={hrefOf({ name: 'board' })} className="chip justify-between bg-[#F7F8F3]">
                  <span className="flex items-center gap-2">🏆 附近宠物成就（本周遛狗榜）</span>
                  <Icon name="chevron" size={16} />
                </a>
                <a href={hrefOf({ name: 'visit' })} className="chip justify-between bg-[#F7F8F3]">
                  <span className="flex items-center gap-2"><Icon name="friends" size={18} /> 无宠访客：选一只本地狗</span>
                  <Icon name="chevron" size={16} />
                </a>
                <a href={hrefOf({ name: 'merchant' })} className="chip justify-between bg-[#F7F8F3]">
                  <span className="flex items-center gap-2"><Icon name="store" size={18} /> 商家：设置路过福利</span>
                  <Icon name="chevron" size={16} />
                </a>
              </div>
            </div>
          )}
        </section>
      </div>

      <Disclaimer />
    </div>
  );
}
