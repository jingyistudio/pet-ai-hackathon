/** 我的小号：档案、最近遛狗、同路提醒开关（默认关闭，单独同意才开）、说明页入口、清空本机数据。 */
import { useState } from 'react';
import { Icon } from '../components/Icon';
import { Badge, Disclaimer, Labels } from '../components/bits';
import { Sheet } from '../components/Sheet';
import { formatDistance, formatMinutes, formatWalkTime } from '../lib/format';
import { navigate } from '../lib/router';
import { IS_PUBLIC, repo } from '../lib/services';
import { useApp } from '../lib/state';
import { PersonaCard } from './PersonaCard';

const CONSENT_POINTS = [
  '只显示到小区或路段一级，不显示精确位置和住址',
  '只有互相加了好友的狗主人能看到',
  '不实时刷新，延后显示，防止别人反推你在哪',
  '位置记录 24 小时后删除，随时可以关掉',
] as const;

function ConsentSheet({ open, onClose, onAgree }: { open: boolean; onClose: () => void; onAgree: () => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <Sheet open={open} title="打开同路提醒" onClose={onClose}>
      <p className="text-[15px] font-bold leading-relaxed">同路提醒会告诉你：常和你走同一条路的狗今天也出门了。打开前请看清楚：</p>
      <ul className="mt-3 flex flex-col gap-2">
        {CONSENT_POINTS.map((p) => (
          <li key={p} className="flex items-start gap-2 rounded-2xl bg-cream px-3 py-2 text-[14px] font-bold">
            <Icon name="lock" size={18} className="mt-px shrink-0" /> {p}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[13px] text-ink-3">比赛版只记下你的选择，不读取定位；路上的「同路缘分」卡片仍是模拟。</p>
      <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl bg-cream px-4 py-3">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 size-6 shrink-0 accent-[#C9CBF7]" />
        <span className="text-[14px] font-bold">我看过上面四条，单独同意打开同路提醒</span>
      </label>
      <button type="button" className="btn-primary mt-4 w-full" disabled={!checked} onClick={onAgree}>
        打开
      </button>
    </Sheet>
  );
}

export function MePage() {
  const { profile, resetAll } = useApp();
  const [settings, setSettings] = useState(() => repo.getSettings());
  const [consentOpen, setConsentOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  if (!profile) return null;
  const walks = repo.listWalks();

  const toggleSameRoute = () => {
    if (settings.same_route_enabled) setSettings(repo.saveSettings({ same_route_enabled: false }));
    else setConsentOpen(true);
  };

  return (
    <>
      <div className="scroll-area flex-1">
        <header className="px-5 pb-3 pt-5">
          <h1 className="text-[28px] font-black">我的小号</h1>
        </header>
        <div className="flex flex-col gap-4 px-4">
          <PersonaCard name={profile.name} mbti={profile.mbti_type} socialBattery={profile.social_battery} avoidTags={profile.avoid_tags} voice={profile.voice} />
          <section className="card px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-[17px] font-black">同路提醒</h2>
                <p className="text-[13px] font-bold text-ink-3">默认关闭，单独同意才开</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.same_route_enabled}
                aria-label="同路提醒"
                onClick={toggleSameRoute}
                className={`relative h-9 w-16 shrink-0 rounded-full transition-colors ${settings.same_route_enabled ? 'bg-olive-deep' : 'bg-sand'}`}
              >
                <span className={`absolute top-1 size-7 rounded-full bg-cream-2 shadow transition-transform ${settings.same_route_enabled ? 'translate-x-8' : 'translate-x-1'}`} />
              </button>
            </div>
          </section>
          <section className="card px-5 py-4">
            <h2 className="text-[17px] font-black">最近遛狗</h2>
            {walks.length === 0 && <p className="mt-2 text-[14px] text-ink-3">还没有记录</p>}
            <ul className="mt-2 divide-y divide-ink/10">
              {walks.map((w) => (
                <li key={w.id} className="flex items-center gap-2 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-black">{w.route_name}</p>
                    <p className="text-[12px] font-bold text-ink-3">
                      {formatWalkTime(w.started_at)} · {formatMinutes(w.duration_min)} · {formatDistance(w.distance_m)}
                      {w.note ? ` · 「${w.note}」` : ''}
                    </p>
                  </div>
                  {w.rating && <Badge text={w.rating === 'good' ? '好' : '不好'} />}
                  <Labels item={w} />
                </li>
              ))}
            </ul>
          </section>
          <a href="#/about" className="card flex items-center justify-between px-5 py-4 text-[16px] font-black">
            数据来源与位置保护说明 <Icon name="chevron" />
          </a>
          {!IS_PUBLIC && (
            <button type="button" className="btn-ghost bg-cream/70" onClick={() => navigate({ name: 'profile' })}>
              重新建小号
            </button>
          )}
          {confirmReset ? (
            <div className="card flex flex-col gap-2 p-4">
              <p className="text-[15px] font-bold">清空后，这台电脑上的档案和遛狗记录都会删掉，不能恢复。</p>
              <div className="flex gap-2">
                <button type="button" className="btn-ghost flex-1" onClick={() => setConfirmReset(false)}>不清空</button>
                <button type="button" className="btn-ghost flex-1 bg-[#F6E6DA] text-alert" onClick={resetAll}>确定清空</button>
              </div>
            </div>
          ) : (
            <button type="button" className="text-[14px] font-extrabold text-ink/80 underline" onClick={() => setConfirmReset(true)}>
              清空本机数据
            </button>
          )}
        </div>
        <Disclaimer />
      </div>
      <ConsentSheet
        open={consentOpen}
        onClose={() => setConsentOpen(false)}
        onAgree={() => {
          setSettings(repo.saveSettings({ same_route_enabled: true }));
          setConsentOpen(false);
        }}
      />
    </>
  );
}
