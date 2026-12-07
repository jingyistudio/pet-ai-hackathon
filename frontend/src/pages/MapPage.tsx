/**
 * 我的地图（六屏第 02 屏）：这只狗走过的路线点亮，今天推荐的路线画虚线，下面一张卡写「为什么推荐」和「开始遛」。
 * 推荐来自 POST /api/agent/say（和首页同一个回答）；点亮只算这台设备上走过的，示例历史不算。
 */
import { useEffect } from 'react';
import { Icon } from '../components/Icon';
import { Badge, Disclaimer, Spinner } from '../components/bits';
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

  useEffect(() => {
    if (!outbound && outboundStatus === 'idle') void askToday();
  }, [outbound, outboundStatus, askToday]);

  if (!profile) return null;
  const main = outbound?.routes.find((r) => !r.alternate) ?? outbound?.routes[0];
  const lit = routes ? litState(repo.listWalks(), routes) : null;

  return (
    <div className="scroll-area flex-1">
      <header className="px-5 pb-2 pt-5">
        <p className="text-[13px] font-extrabold text-ink/75">{profile.name} 的专属地图</p>
        <h1 className="text-[28px] font-black">我的地图</h1>
      </header>
      <div className="flex flex-col gap-3 px-4 pb-4">
        {lit && <div className="flex flex-wrap gap-2">
          <span className="chip min-h-9 bg-cream-2 text-[14px]">已探索 {lit.exploredPct}% · 本机记录</span>
          {(IS_PUBLIC || lit.unlocked.length > 0) && <span className="chip min-h-9 bg-honey text-[14px]">已解锁 {lit.unlocked.length} 处</span>}
        </div>}
        <div className="overflow-hidden rounded-[28px] bg-cream-2 shadow-[var(--shadow-soft)]">
          {!IS_PUBLIC ? <div className="h-[440px]"><GeographicMap view="overview" routeId={main?.id} litIds={lit?.litIds} /></div> : routes && routes.length > 0 && lit ? (
            <div className="h-[440px]"><FogMap routes={routes} litIds={lit.litIds} focusId={main?.id} mode="all" label="我的地图：走过的路线会点亮，其余在雾里（示意）" /></div>
          ) : error ? (
            <div className="px-5 py-10 text-[15px] font-bold" role="status">
              <p>暂时未取到路线图。</p>
              <button type="button" className="btn-ghost mt-2 min-h-11" onClick={retry}>重新读取路线</button>
            </div>
          ) : routes ? (
            <p className="px-5 py-10">暂无可展示的路线图。</p>
          ) : (
            <div className="px-5 py-10"><Spinner text="在铺地图…" /></div>
          )}
          <p className="px-4 pb-3 pt-1 text-[12px] font-bold text-ink-3">
            {IS_PUBLIC ? '底图和路线形状为示意，自带的示例历史不点亮地图。' : '探索比例按这台设备上走过的推荐步道计算：模拟回放走完算，定位实走要覆盖步道 60% 以上才算。轨迹只存本机。携犬准入以现场为准。'}
          </p>
        </div>
        <section className="card px-5 py-4" aria-label="今天推荐">
          {main ? (
            <>
              <p className="text-[20px] font-black">{main.name} · {main.duration_min} 分钟</p>
              <p className="mt-1 text-[14px] font-bold text-ink-2">{main.why}</p>
              {lit && !lit.litIds.has(main.id) && <p className="mt-1 text-[13px] font-extrabold text-olive-deep">这条还没走过，走完会点亮一段新地图</p>}
              <button type="button" className="btn-primary mt-3 w-full" onClick={() => navigate({ name: 'walk', routeId: main.id })}>
                开始遛 <Icon name="chevron" size={20} />
              </button>
              <a href={hrefOf({ name: 'today' })} className="mt-2 block text-center text-[14px] font-extrabold text-ink-2 underline">换距离、水边或省力，看推荐怎么变</a>
            </>
          ) : outboundError ? (
            <button type="button" className="btn-ghost min-h-11" onClick={() => void askToday()}>推荐暂未取得，重新选路</button>
          ) : outboundStatus === 'ready' ? (
            <a className="btn-ghost min-h-11" href={hrefOf({ name: 'today' })}>暂无合适路线，去调整条件</a>
          ) : (
            <Spinner text="小号在挑路线…" />
          )}
        </section>
        <PublicRecords />
        <section className="card flex flex-col gap-2 px-5 py-4" aria-label="远期概念">
          <p className="flex items-center gap-2 text-[15px] font-black">以后还能做什么 <Badge text="概念" /></p>
          <a href={hrefOf({ name: 'visit' })} className="chip justify-between bg-cream-2"><span className="flex items-center gap-2"><Icon name="friends" size={18} /> 无宠访客：选一只本地狗</span><Icon name="chevron" size={16} /></a>
          <a href={hrefOf({ name: 'merchant' })} className="chip justify-between bg-cream-2"><span className="flex items-center gap-2"><Icon name="store" size={18} /> 商家：设置路过福利</span><Icon name="chevron" size={16} /></a>
        </section>
      </div>
      <Disclaimer />
    </div>
  );
}
