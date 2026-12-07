/**
 * 「为什么推荐这条」：后端返回的选路过程，一步一行：输入 → 命中的规则 → 路线怎么变。
 * 只有真实调用后端时才有 trace；公开版读 mock 没有这一段，就不显示。
 */
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { Badge } from '../../components/bits';
import type { TraceStep } from '../../lib/types';

export function WhyCard({ trace, writer }: { trace: TraceStep[]; writer?: string }) {
  const [open, setOpen] = useState(true);
  if (!trace.length) return null;
  return (
    <section className="card px-5 py-4" aria-label="为什么推荐这条">
      <button type="button" className="flex w-full items-center justify-between gap-2 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex items-center gap-2 text-[17px] font-black">
          <Icon name="route" size={20} /> 为什么推荐这条
        </span>
        <span className="flex items-center gap-1.5">
          {writer === 'rules' && <Badge text="规则生成" />}
          <Icon name="chevron" size={18} className={open ? 'rotate-90' : ''} />
        </span>
      </button>
      {open && (
        <ol className="mt-3 flex flex-col gap-2.5">
          {trace.map((t, i) => (
            <li key={`${i}-${t.input}`} className="rounded-2xl bg-cream-2 px-3 py-2">
              <p className="text-[14px] font-black">{t.input}</p>
              <p className="text-[12px] font-bold text-ink-3">{t.rule}</p>
              <p className="mt-0.5 text-[14px] font-bold text-ink-2">→ {t.effect}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
