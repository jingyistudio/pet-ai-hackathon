/** 路上的事件卡：节奏借 Pikmin Bloom 的明信片——走到点上从底部升起，停一会儿收进下方列表。 */
import { Icon, type IconName } from '../../components/Icon';
import { Labels, SourceToggle } from '../../components/bits';
import type { EventCard } from '../../lib/types';

const KIND: Record<string, { icon: IconName; tone: string }> = {
  avoid_alert: { icon: 'shield', tone: 'border-alert bg-[#F6E6DA]' },
  clinic_nearby: { icon: 'clinic', tone: 'border-olive-deep bg-cream-2' },
  time_reminder: { icon: 'clock', tone: 'border-ink-3 bg-cream-2' },
  scent_note: { icon: 'nose', tone: 'border-transparent bg-cream-2' },
  same_route: { icon: 'friends', tone: 'border-transparent bg-cream-2' },
};

const fallbackKind = { icon: 'paw' as IconName, tone: 'border-transparent bg-cream-2' };

interface EventCardViewProps {
  card: EventCard;
  paused?: boolean;
  onToggle?: () => void;
  onDismiss?: () => void;
}

export function EventCardView({ card, paused = false, onToggle, onDismiss }: EventCardViewProps) {
  const k = KIND[card.kind] ?? fallbackKind;
  return (
    <article className={`walk-event-card rounded-[24px] border-2 p-4 shadow-[var(--shadow-soft)] ${k.tone}`}>
      <div className="flex items-start gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-cream">
          <Icon name={k.icon} size={24} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-[18px] font-black">{card.title}</h3>
            <Labels item={card} />
          </div>
          <p className="mt-1 text-[16px] font-bold leading-relaxed">{card.text}</p>
          <SourceToggle sources={card.sources} />
        </div>
      </div>
      {(onToggle || onDismiss) && (
        <div className="mt-3 flex gap-2">
          {onToggle && (
            <button type="button" className="btn-ghost flex-1 bg-cream" onClick={onToggle}>
              <Icon name={paused ? 'play' : 'pause'} size={18} />
              {paused ? '接着走' : '停一下'}
            </button>
          )}
          {onDismiss && (
            <button type="button" className="btn-ghost flex-1 bg-cream" onClick={onDismiss}>
              <Icon name="check" size={18} />
              知道了
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export function CardChip({ card }: { card: EventCard }) {
  const k = KIND[card.kind] ?? fallbackKind;
  return (
    <li className="flex items-center gap-2 rounded-2xl bg-cream/90 px-3 py-2">
      <Icon name={k.icon} size={18} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-[14px] font-extrabold">{card.title}</span>
      <Labels item={card} />
    </li>
  );
}
