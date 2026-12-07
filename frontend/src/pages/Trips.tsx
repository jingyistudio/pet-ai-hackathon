/**
 * 周末远行：小红书式双列卡片，没有封面照片就用图标色块；全部标「示例」，不做预订，不写任何暗示商家合作的话。
 */
import { useEffect, useState } from 'react';
import { Icon, type IconName } from '../components/Icon';
import { Disclaimer, Labels, Notices, SourceToggle, Spinner } from '../components/bits';
import { Sheet } from '../components/Sheet';
import { parseTrips } from '../lib/parse';
import { api, IS_PUBLIC } from '../lib/services';
import type { Trip, Trips } from '../lib/types';

const KIND: Record<string, { icon: IconName; text: string; bg: string }> = {
  hotel: { icon: 'hotel', text: '酒店民宿', bg: 'bg-[#E4DDCC]' },
  food: { icon: 'food', text: '餐厅商圈', bg: 'bg-[#EADCC8]' },
  hike: { icon: 'hike', text: '徒步露营', bg: 'bg-olive-soft' },
  water: { icon: 'water', text: '水边', bg: 'bg-[#D7DED8]' },
};
const fallback = { icon: 'compass' as IconName, text: '去处', bg: 'bg-sand' };

function TripCard({ trip, onOpen, tall }: { trip: Trip; onOpen: () => void; tall: boolean }) {
  const k = KIND[trip.kind] ?? fallback;
  return (
    <button type="button" onClick={onOpen} className="card mb-3 block w-full overflow-hidden text-left">
      <div className={`flex items-center justify-center ${k.bg} ${tall ? 'h-36' : 'h-24'}`}>
        <Icon name={k.icon} size={tall ? 44 : 36} strokeWidth={1.6} className="text-ink-2" />
      </div>
      <div className="px-3 pb-3 pt-2">
        <p className="line-clamp-2 text-[15px] font-black leading-snug">{trip.name}</p>
        <p className="mt-1 text-[12px] font-bold text-ink-3">{trip.area} · {k.text}</p>
        <div className="mt-1.5 flex flex-wrap gap-1">
          <Labels item={trip} />
          {trip.water && <span className="rounded-full bg-cream-2 px-2 text-[12px] font-extrabold leading-6">有水域</span>}
        </div>
      </div>
    </button>
  );
}

function TripDetail({ trip }: { trip: Trip }) {
  return (
    <div className="flex flex-col gap-3">
      <Labels item={trip} />
      <dl className="grid gap-2 text-[15px]">
        <div><dt className="text-[12px] font-extrabold text-ink-3">在哪</dt><dd className="font-bold">{[trip.area, trip.drive_time].filter(Boolean).join('，')}</dd></div>
        <div><dt className="text-[12px] font-extrabold text-ink-3">对狗的规矩</dt><dd className="font-bold">{trip.pet_rules}</dd></div>
        {trip.facilities.length > 0 && (
          <div><dt className="text-[12px] font-extrabold text-ink-3">狗能用的</dt><dd className="font-bold">{trip.facilities.join('、')}</dd></div>
        )}
      </dl>
      <Notices notices={trip.notices} />
      <SourceToggle sources={trip.sources} />
    </div>
  );
}

export function TripsPage() {
  const [trips, setTrips] = useState<Trips | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Trip | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    api
      .trips()
      .then(({ data }) => alive && setTrips(parseTrips(data)))
      .catch((err) => {
        console.error('[trips] 周末远行取不到', err);
        if (alive) setError('周末远行的卡片没取到，稍后再试。');
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const cols: [Trip[], Trip[]] = [[], []];
  trips?.items.forEach((t, i) => cols[i % 2].push(t));

  return (
    <>
      <div className="scroll-area flex-1">
        <header className="px-5 pb-3 pt-5">
          <h1 className="text-[28px] font-black">周末远行</h1>
          <p className="text-[14px] font-bold text-ink/80">{IS_PUBLIC ? '示例目的地' : '杭州目的地资料'} · 出发前向场地方确认携犬时段和准入条件。</p>
        </header>
        <div className="px-4">
          {error && <div role="status"><p className="font-bold text-alert">{error}</p><button type="button" className="btn-ghost mt-2 min-h-11" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>重新读取</button></div>}
          {!trips && !error && <Spinner text="在翻周末去处…" />}
          {trips && (
            <>
              <Notices notices={trips.notices} />
              {trips.items.length === 0 && <p className="py-4">暂无可展示的目的地。</p>}
              <div className="mt-3 grid grid-cols-2 gap-3">
                {cols.map((col, c) => (
                  <div key={c}>
                    {col.map((t, i) => (
                      <TripCard key={t.id} trip={t} tall={(i + c) % 2 === 0} onOpen={() => setOpen(t)} />
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        <Disclaimer />
      </div>
      <Sheet open={open !== null} title={open?.name ?? ''} onClose={() => setOpen(null)}>
        {open && <TripDetail trip={open} />}
      </Sheet>
    </>
  );
}
