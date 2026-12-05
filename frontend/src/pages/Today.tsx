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
  const [askOpen, setAskOpen] = useState(false);
  const [askNote, setAskNote] = useState<string | null>(null);

  useEffect(() => {
    if (!outbound && outboundStatus === 'idle') void askToday();
  }, [outbound, outboundStatus, askToday]);

  if (!profile) return null;
  const main = outbound?.routes.find((r) => !r.alternate) ?? outbound?.routes[0];
  const alternates = outbound?.routes.filter((r) => r !== main) ?? [];
  const go = (routeId: string) => navigate({ name: 'walk', routeId });

  const openAsk = (note: string | null) => {
    setAskNote(note);
    setAskOpen(true);
  };

  return (
    <>
      <div className="scroll-area flex-1">
        <header className="px-5 pb-2 pt-5">
          <p className="text-[13px] font-extrabold text-ink/75">良渚街道某住宅小区附近</p>
          <h1 className="text-[28px] font-black">今天怎么遛</h1>
        </header>
        <div className="flex flex-col gap-4 px-4 pb-4">
          <AnimatePresence mode="wait">
            <motion.div key={outbound?.reply ?? outboundStatus} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              {outboundStatus === 'loading' && !outbound ? (
                <Speech name={profile.name}><Spinner text="在查天气、规定和上次的记录…" /></Speech>
              ) : outbound ? (
                <Speech name={profile.name}>
                  {outbound.reply}
                  <span className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Labels item={outbound} extra={outbound.fallback ? ['兜底文案'] : []} />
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
          {alternates.map((r) => (
            <AlternateCard key={r.id} route={r} onGo={() => go(r.id)} />
          ))}
          {outbound && <FactList facts={outbound.facts} />}
        </div>
        <Disclaimer />
      </div>
      <div className="flex shrink-0 gap-2 bg-gradient-to-t from-olive via-olive to-olive/0 px-4 pb-3 pt-2">
        {IS_PUBLIC ? (
          <button type="button" className="btn-primary flex-1" onClick={() => openAsk(null)}>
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
      <AskSheet open={askOpen} onClose={() => setAskOpen(false)} note={askNote} />
    </>
  );
}
