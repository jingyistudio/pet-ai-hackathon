/** 幕后面板（Q4）：电脑上放手机框右侧；手机上收进「看出处」按钮。 */
import { useMemo, type ReactNode } from 'react';
import { deriveBackstage, type BackstageView } from '../lib/backstage';
import { DATA_MODE } from '../lib/services';
import { useApp } from '../lib/state';
import { useCalls } from '../lib/trace-store';
import { Badge } from './bits';

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-3">
      <h4 className="mb-1 text-[12px] font-black tracking-wide text-ink-3">{title}</h4>
      {children}
    </div>
  );
}

function SourceLines({ items, empty }: { items: BackstageView['sources']; empty: string }) {
  if (!items.length) return <p className="text-[13px] text-ink-3">{empty}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((s) => (
        <li key={s.text} className="text-[13px] leading-snug">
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

function StepCard({ view, latest }: { view: BackstageView; latest: boolean }) {
  return (
    <section className={`rounded-[20px] bg-cream-2 p-4 ${latest ? 'ring-2 ring-btn' : 'opacity-80'}`} aria-live={latest ? 'polite' : undefined}>
      <h3 className="text-[16px] font-black">{view.title}</h3>
      <p className="mt-0.5 text-[12px] font-bold text-ink-3">{view.originText}</p>
      <Block title="用了哪些公共数据">
        <SourceLines items={view.publicData} empty="这一步没用公共数据" />
      </Block>
      <Block title="Agent 调了哪些工具">
        {view.tools.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {view.tools.map((t, i) => (
              <li key={`${t.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-cream px-2.5 py-1 text-[12px] font-bold">
                {view.toolsAreSample && <Badge text="示例" />}
                {t.label || t.name}
                {typeof t.ms === 'number' ? ` · ${t.ms}ms` : ''}
                {t.ok === false ? ' · 失败' : ''}
              </li>
            ))}
          </ul>
        )}
        {view.toolNote && <p className="text-[13px] text-ink-2">{view.toolNote}</p>}
        {!view.tools.length && !view.toolNote && <p className="text-[13px] text-ink-3">这一步不经过 Agent</p>}
      </Block>
      <Block title="出处">
        <SourceLines items={view.sources} empty="没有外部出处" />
      </Block>
      <Block title="哪些是模拟或示例">
        {view.labeled.length ? (
          <ul className="flex flex-col gap-1">
            {view.labeled.map((x, i) => (
              <li key={`${x.text}-${i}`} className="flex items-start gap-1.5 text-[13px] leading-snug">
                <span className="flex shrink-0 gap-1">
                  {x.labels.map((l) => (
                    <Badge key={l} text={l} />
                  ))}
                </span>
                <span className="line-clamp-2">{x.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-ink-3">没有</p>
        )}
      </Block>
    </section>
  );
}

export function Backstage() {
  const calls = useCalls();
  const { speed, setSpeed } = useApp();
  // 最近一步排最上面，讲解时不用翻；之前的步骤按时间倒序留在下面
  const views = useMemo(
    () => [...calls].reverse().map((call, i) => ({ step: call.step, view: deriveBackstage(call), latest: i === 0 })),
    [calls],
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 pb-3">
        <div>
          <h2 className="text-[20px] font-black">幕后</h2>
          <p className="text-[12px] font-bold text-ink-3">{DATA_MODE === 'api' ? '本机版使用同源 API，接口不可用时显示错误。' : '静态演示使用随包示例。'}</p>
        </div>
        <div className="flex items-center gap-1 rounded-full bg-cream-2 p-1" role="group" aria-label="模拟遛狗速度">
          {([1, 2] as const).map((s) => (
            <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className="chip min-h-8 whitespace-nowrap px-3 text-[13px]">
              {s} 倍速
            </button>
          ))}
        </div>
      </div>
      <div className="scroll-area flex flex-1 flex-col gap-3 pb-4">
        {views.length ? views.map(({ step, view, latest }) => <StepCard key={step} view={view} latest={latest} />) : (
          <p className="rounded-[20px] bg-cream-2 p-4 text-[14px] text-ink-2">点「今天怎么遛」之后，这里显示每一步用了哪些数据和出处。</p>
        )}
      </div>
    </div>
  );
}
