import { hrefOf, type Route } from '../lib/router';
import { Icon, type IconName } from './Icon';

const TABS: ReadonlyArray<{ route: Route; label: string; icon: IconName }> = [
  { route: { name: 'today' }, label: '今天', icon: 'home' },
  { route: { name: 'trips' }, label: '远行', icon: 'compass' },
  { route: { name: 'me' }, label: '小号', icon: 'user' },
];

export function TabBar({ current }: { current: Route['name'] }) {
  return (
    <nav className="z-20 flex shrink-0 justify-around border-t border-ink/10 bg-cream-2 px-4 pb-[max(10px,env(safe-area-inset-bottom))] pt-2" aria-label="主导航">
      {TABS.map((t) => {
        const active = t.route.name === current;
        return (
          <a
            key={t.label}
            href={hrefOf(t.route)}
            aria-current={active ? 'page' : undefined}
            className={`flex min-h-12 min-w-16 flex-col items-center justify-center gap-0.5 rounded-2xl text-[12px] font-extrabold ${active ? 'text-ink' : 'text-ink-3'}`}
          >
            <span className={`flex h-8 w-14 items-center justify-center rounded-full ${active ? 'bg-btn' : ''}`}>
              <Icon name={t.icon} size={21} />
            </span>
            {t.label}
          </a>
        );
      })}
    </nav>
  );
}
