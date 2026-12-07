/** 底部导航（照 12-07 定稿）：悬浮的奶白圆角条，图标与文字并排提供导航语义。 */
import { hrefOf, type Route } from '../lib/router';
import { Icon, type IconName } from './Icon';

const TABS: ReadonlyArray<{ route: Route; label: string; icon: IconName }> = [
  { route: { name: 'today' }, label: '今天', icon: 'home' },
  { route: { name: 'map' }, label: '地图', icon: 'map' },
  { route: { name: 'me' }, label: '小号', icon: 'user' },
  { route: { name: 'trips' }, label: '附近远行', icon: 'locate' },
];

export function TabBar({ current }: { current: Route['name'] }) {
  return (
    <nav className="pointer-events-none absolute inset-x-0 bottom-0 z-30 px-4 pb-[max(12px,env(safe-area-inset-bottom))]" aria-label="主导航">
      <div className="pointer-events-auto flex justify-around rounded-[30px] bg-cream px-3 py-2 shadow-[0_6px_18px_rgb(75_46_31/0.12)] ring-1 ring-ink/[0.05]">
        {TABS.map((t) => {
          const active = t.route.name === current;
          return (
            <a
              key={t.label}
              href={hrefOf(t.route)}
              aria-label={t.label}
              title={t.label}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-12 min-w-14 flex-col items-center justify-center gap-0.5 rounded-2xl px-1.5 transition-colors ${active ? 'bg-btn text-ink' : 'text-ink'}`}
            >
              <Icon name={t.icon} size={21} strokeWidth={2.2} />
              <span className="text-[11px] font-bold leading-tight">{t.label}</span>
            </a>
          );
        })}
      </div>
    </nav>
  );
}
