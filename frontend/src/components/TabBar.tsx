/** 底部导航（照 12-07 定稿）：悬浮的奶白圆角条，四个图标，不写字；读屏用 aria-label。 */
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
      <div className="pointer-events-auto flex justify-around rounded-[30px] bg-white/92 px-3 py-2 shadow-[0_8px_24px_rgb(75_46_31/0.12)] ring-1 ring-ink/[0.06] backdrop-blur-md">
        {TABS.map((t) => {
          const active = t.route.name === current;
          return (
            <a
              key={t.label}
              href={hrefOf(t.route)}
              aria-label={t.label}
              title={t.label}
              aria-current={active ? 'page' : undefined}
              className={`flex size-14 items-center justify-center rounded-full transition-colors ${active ? 'bg-[#FFF0D6] text-[#D97716] ring-1 ring-[#F59326]/25' : 'text-ink/80 hover:text-ink'}`}
            >
              <Icon name={t.icon} size={26} strokeWidth={2.2} />
            </a>
          );
        })}
      </div>
    </nav>
  );
}
