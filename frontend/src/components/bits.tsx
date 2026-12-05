/** 小部件：标签、出处、提醒、页脚免责、吉祥物头像和对话气泡、页头。 */
import { useState, type ReactNode } from 'react';
import { labelsFor } from '../../../shared/format/labels.js';
import { formatSource } from '../../../shared/format/sources.js';
// 吉祥物定稿 v1（prototype/visual/assets/mascot-v1.jpeg）缩到 720 宽，公开版扫码时少下 1.8 MB
import mascotUrl from '../assets/mascot-v1-720.jpg';
import type { Flags, Source } from '../lib/types';
import { Icon } from './Icon';

export { mascotUrl };

const LABEL_STYLE: Record<string, string> = {
  模拟: 'bg-sand text-ink-2 border border-dashed border-ink-3/50',
  示例: 'bg-olive-soft text-ink',
  历史统计: 'bg-cream-2 text-ink-2 border border-ink-3/40',
  示意: 'bg-cream-2 text-ink-2 border border-dashed border-ink-3/40',
};

export function Badge({ text }: { text: string }) {
  return (
    <span className={`inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[12px] font-extrabold ${LABEL_STYLE[text] ?? 'bg-sand text-ink-2'}`}>
      {text}
    </span>
  );
}

/** 按数据上的 simulated / sample / historical 字段显示标签（shared/format/labels.js）。 */
export function Labels({ item, extra = [] }: { item: Flags | null | undefined; extra?: string[] }) {
  const all = [...labelsFor(item), ...extra];
  if (!all.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {all.map((t) => (
        <Badge key={t} text={t} />
      ))}
    </span>
  );
}

/** 出处列表。没有名称的出处 formatSource 返回 null，不展示。 */
export function SourceList({ sources, compact = false }: { sources: Source[]; compact?: boolean }) {
  const items = sources.map(formatSource).filter((x): x is { text: string; href: string | null } => x !== null);
  if (!items.length) return <p className="text-[13px] text-ink-3">这条没有外部出处（模拟内容）</p>;
  return (
    <ul className={`flex flex-col ${compact ? 'gap-1' : 'gap-1.5'}`}>
      {items.map((s) => (
        <li key={s.text} className="text-[13px] leading-snug text-ink-2">
          {s.href ? (
            <a href={s.href} target="_blank" rel="noreferrer noopener" className="underline decoration-ink-3/40 underline-offset-2">
              {s.text}
            </a>
          ) : (
            s.text
          )}
        </li>
      ))}
    </ul>
  );
}

/** 「看出处」折叠：每条说法都能展开看出处（Q6）。 */
export function SourceToggle({ sources, label = '看出处' }: { sources: Source[]; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex min-h-8 items-center gap-1 text-[13px] font-extrabold text-ink-3">
        {label}
        <Icon name="chevron" size={14} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="mt-1 rounded-2xl bg-cream-2 px-3 py-2">
          <SourceList sources={sources} compact />
        </div>
      )}
    </div>
  );
}

export function Notices({ notices }: { notices: string[] }) {
  if (!notices.length) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {notices.map((n) => (
        <li key={n} className="flex items-start gap-2 rounded-2xl bg-cream-2 px-3 py-2 text-[14px] font-bold leading-snug text-ink">
          <Icon name="info" size={18} className="mt-px shrink-0 text-alert" />
          {n}
        </li>
      ))}
    </ul>
  );
}

/** 页脚免责四句（红线）。 */
export function Disclaimer() {
  return (
    <p className="px-5 pb-6 pt-2 text-center text-[12px] leading-relaxed text-ink/80">
      仅供参考和教育；不替代执业兽医；不对据此做的决定担责；急症立即就医。
    </p>
  );
}

export function MascotAvatar({ size = 56, className = '' }: { size?: number; className?: string }) {
  return (
    <span className={`relative inline-block shrink-0 overflow-hidden rounded-full bg-olive ring-4 ring-cream ${className}`} style={{ width: size, height: size }}>
      <img src={mascotUrl} alt="" className="absolute max-w-none" style={{ width: size * 1.9, left: -size * 0.45, top: -size * 0.42 }} />
    </span>
  );
}

/** 吉祥物说话：头像＋奶油气泡，口吻参考多邻国，短句。 */
export function Speech({ children, name, size = 56 }: { children: ReactNode; name?: string; size?: number }) {
  return (
    <div className="flex items-end gap-3">
      <MascotAvatar size={size} />
      <div className="relative flex-1 rounded-[22px] rounded-bl-md bg-cream px-4 py-3 shadow-[var(--shadow-soft)]">
        {name && <p className="mb-0.5 text-[12px] font-extrabold text-ink-3">{name}</p>}
        <div className="text-[16px] font-bold leading-relaxed">{children}</div>
      </div>
    </div>
  );
}

export function PageHeader({ title, onBack, right }: { title: string; onBack?: () => void; right?: ReactNode }) {
  return (
    <header className="relative flex h-14 shrink-0 items-center justify-center px-4">
      {onBack && (
        <button type="button" onClick={onBack} aria-label="返回" className="absolute left-2 flex size-11 items-center justify-center rounded-full">
          <Icon name="back" size={26} />
        </button>
      )}
      <h1 className="text-[19px] font-black">{title}</h1>
      {right && <div className="absolute right-3">{right}</div>}
    </header>
  );
}

export function Spinner({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 py-6 text-[15px] font-bold text-ink-2" role="status">
      <span className="size-5 animate-spin rounded-full border-[3px] border-ink-3/30 border-t-ink" />
      {text}
    </div>
  );
}
