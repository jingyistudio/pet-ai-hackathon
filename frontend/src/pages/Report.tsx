/**
 * 战报：版式借 Strava / Apple 健身的活动详情（路线图在上、两列数据），不出现分数、等级、连续天数。
 * 评「好 / 不好」后存进浏览器本地，下次问「今天怎么遛」时请求里带上这条记录。
 */
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Icon } from '../components/Icon';
import { Badge, Disclaimer, Labels, PageHeader, SourceToggle, Speech, Spinner } from '../components/bits';
import { RouteMap } from '../components/RouteMap';
import { formatDistance, formatMinutes, formatWalkTime } from '../lib/format';
import { parseAfter, parseRoute } from '../lib/parse';
import { navigate } from '../lib/router';
import { api, repo } from '../lib/services';
import { useApp } from '../lib/state';
import type { After, RouteDetail } from '../lib/types';
import { seenCardsOf } from '../lib/walk-session';
import { ShareSheet } from './report/ShareSheet';

const NOTES = ['狗太多', '人太多', '闻得很开心', '主人走累了'] as const;

export function ReportPage({ walkId }: { walkId: string }) {
  const { profile, refreshToday } = useApp();
  const [walk, setWalk] = useState(() => repo.getWalk(walkId));
  const [after, setAfter] = useState<After | null>(null);
  const [route, setRoute] = useState<RouteDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    if (!profile || !walk) return;
    let alive = true;
    const { note: _ignored, ...plain } = walk;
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
      .catch((err) => console.error('[report] 路线缩略图取不到', err));
    return () => {
      alive = false;
    };
    // 只在进入页面时生成一次战报，评分不重新请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, walkId]);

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

  return (
    <>
      <div className="scroll-area flex-1">
        <PageHeader title="战报" onBack={() => navigate({ name: 'today' })} right={<Labels item={walk} />} />
        <div className="flex flex-col gap-4 px-4 pb-4">
          <article className="card overflow-hidden">
            <div className="bg-cream-2">{route ? <RouteMap route={route} compact height={180} /> : <div className="h-[156px] bg-sand/60" />}</div>
            <div className="px-5 pb-5 pt-4">
              <p className="text-[13px] font-extrabold text-ink-3">{formatWalkTime(walk.started_at)}</p>
              <h2 className="text-[22px] font-black leading-tight">{after?.report.title ?? walk.route_name}</h2>
              <dl className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-2xl bg-cream-2 px-3 py-2">
                  <dt className="text-[12px] font-extrabold text-ink-3">时长</dt>
                  <dd className="text-[22px] font-black">{formatMinutes(walk.duration_min)}</dd>
                </div>
                <div className="rounded-2xl bg-cream-2 px-3 py-2">
                  <dt className="text-[12px] font-extrabold text-ink-3">距离</dt>
                  <dd className="text-[22px] font-black">{formatDistance(walk.distance_m)}</dd>
                </div>
              </dl>
            </div>
          </article>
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
            <p className="text-[15px] font-bold text-alert" role="alert">{error}</p>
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
              <button type="button" className="btn-ghost flex-1 bg-cream" onClick={() => setShareOpen(true)} disabled={!route}>
                <Icon name="share" size={18} /> 分享路线卡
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
      {route && profile && <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} petName={profile.name} route={route} startedAt={walk.started_at} />}
    </>
  );
}
