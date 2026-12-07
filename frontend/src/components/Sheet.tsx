/** 底部弹出面板：定位在手机框里（absolute），电脑投屏时不会盖住右侧幕后面板。 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';

interface SheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  tall?: boolean;
}

export function Sheet({ open, title, onClose, children, tall = false }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const dialog = panel.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
      )).filter(el => el.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === dialog || document.activeElement === first)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    dialog.addEventListener('keydown', onKey);
    return () => {
      dialog.removeEventListener('keydown', onKey);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end">
      <button
        type="button"
        aria-label="关闭"
        tabIndex={-1}
        className="absolute inset-0 bg-ink/30"
        onClick={onClose}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`walk-action-panel relative flex flex-col rounded-t-[28px] bg-cream-2 shadow-2xl outline-none ${tall ? 'h-[88%]' : 'max-h-[88%]'}`}
      >
        <div className="flex items-center justify-between px-5 pb-2 pt-4">
          <h2 className="text-[19px] font-black">{title}</h2>
          <button type="button" onClick={onClose} aria-label="关闭" className="flex size-11 items-center justify-center rounded-full bg-cream">
            <Icon name="close" />
          </button>
        </div>
        <div className="scroll-area flex-1 px-5 pb-6">{children}</div>
      </div>
    </div>
  );
}
