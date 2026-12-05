/**
 * 外框（Q4）：电脑上居中放 390×844 手机框，右侧幕后面板，手机框按窗口高度自动缩放（投屏）；
 * 手机上全屏，幕后面板收进「看出处」按钮。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Backstage } from './Backstage';
import { Sheet } from './Sheet';
import { Icon } from './Icon';

const FRAME_W = 390;
const FRAME_H = 844;
const DESKTOP_MIN_W = 900;

function useViewport() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight });
  const [vp, setVp] = useState(read);
  useEffect(() => {
    const onResize = () => setVp(read());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return vp;
}

export function Shell({ children }: { children: ReactNode }) {
  const { w, h } = useViewport();
  const desktop = w >= DESKTOP_MIN_W;
  const [panelOpen, setPanelOpen] = useState(false);

  if (!desktop) {
    return (
      <div className="relative mx-auto flex h-dvh max-w-[520px] flex-col overflow-hidden bg-olive">
        {children}
        <button
          type="button"
          onClick={() => setPanelOpen(true)}
          className="absolute right-3 top-14 z-30 inline-flex min-h-9 items-center gap-1 rounded-full bg-cream/95 px-3 text-[13px] font-extrabold shadow-[var(--shadow-soft)]"
        >
          <Icon name="info" size={16} />
          看出处
        </button>
        <Sheet open={panelOpen} title="出处和数据" onClose={() => setPanelOpen(false)} tall>
          <Backstage />
        </Sheet>
      </div>
    );
  }

  const scale = Math.min(1, (h - 40) / FRAME_H);
  return (
    <div className="flex min-h-dvh items-center justify-center gap-8 px-6 py-5">
      <div style={{ width: FRAME_W * scale, height: FRAME_H * scale }} className="shrink-0">
        <div
          className="relative flex flex-col overflow-hidden rounded-[52px] bg-olive shadow-[0_30px_80px_rgb(60_40_20/0.35)] ring-[10px] ring-ink"
          style={{ width: FRAME_W, height: FRAME_H, transform: `scale(${scale})`, transformOrigin: 'top left' }}
        >
          {children}
        </div>
      </div>
      <aside className="card flex w-[400px] shrink-0 flex-col p-5" style={{ height: FRAME_H * scale }} aria-label="幕后面板">
        <Backstage />
      </aside>
    </div>
  );
}
