/** 追问面板（Q6、Q10）：问题带着当前筛选重新调一次「出门前」，没有另造聊天接口。 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import { Labels, Speech, Spinner } from '../../components/bits';
import { Sheet } from '../../components/Sheet';
import { IS_PUBLIC } from '../../lib/services';
import { useApp } from '../../lib/state';

export const QUICK_QUESTIONS = ['今天怎么遛？', '我今天有点累，少走点', '想去水边'] as const;

interface AskSheetProps {
  open: boolean;
  onClose: () => void;
  note: string | null;
}

export function AskSheet({ open, onClose, note }: AskSheetProps) {
  const { profile, exchanges, askToday, outboundStatus, outbound, filters } = useApp();
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) window.setTimeout(() => input.current?.focus(), 250);
  }, [open]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [exchanges.length, outboundStatus]);

  const ask = (q: string) => {
    const question = q.trim();
    if (!question || outboundStatus === 'loading') return;
    setText('');
    const next = question.includes('水边') ? { ...filters, prefer_water: true } : question.includes('累') ? { ...filters, save_effort: true } : filters;
    void askToday(question, next);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask(text);
  };

  return (
    <Sheet open={open} title={`问问${profile?.name ?? '小号'}`} onClose={onClose} tall>
      <div className="flex min-h-full flex-col">
        {note && <p className="mb-3 rounded-2xl bg-sand px-3 py-2 text-[14px] font-bold" role="status">{note}</p>}
        {IS_PUBLIC && <p className="mb-3 text-[13px] text-ink-3">公开版是写死的示例回答，不调用 Agent。</p>}
        <div className="flex flex-1 flex-col gap-4">
          {exchanges.map((x, i) => (
            <div key={i} className="flex flex-col gap-2">
              <p className="self-end rounded-[20px] rounded-br-md bg-btn px-4 py-2.5 text-[15px] font-bold">{x.question}</p>
              <Speech size={40}>{x.reply}</Speech>
            </div>
          ))}
          {outboundStatus === 'loading' && <Spinner text={`${profile?.name ?? '小号'}在查天气和规定…`} />}
          {outbound && exchanges.length > 0 && outboundStatus === 'ready' && (
            <p className="flex items-center gap-1.5 text-[13px] font-bold text-ink-3">
              <Labels item={outbound} /> 推荐路线已在首页更新
            </p>
          )}
          <div ref={bottom} />
        </div>
        <div className="sticky bottom-0 mt-4 bg-cream-2 pt-2">
          <div className="mb-2 flex flex-wrap gap-2">
            {QUICK_QUESTIONS.map((q) => (
              <button key={q} type="button" className="chip min-h-10 bg-cream text-[14px]" onClick={() => ask(q)}>
                {q}
              </button>
            ))}
          </div>
          <form onSubmit={submit} className="flex gap-2">
            <input
              ref={input}
              value={text}
              maxLength={60}
              onChange={(e) => setText(e.target.value)}
              placeholder="打字问，比如：晚上人多吗？"
              aria-label="问小号的话"
              className="h-13 min-w-0 flex-1 rounded-full border-2 border-transparent bg-cream px-4 text-[16px] font-bold focus:border-btn focus:outline-none"
            />
            <button type="submit" aria-label="发送" className="btn-primary min-h-13 w-13 shrink-0 px-0" disabled={!text.trim()}>
              <Icon name="send" />
            </button>
          </form>
        </div>
      </div>
    </Sheet>
  );
}
