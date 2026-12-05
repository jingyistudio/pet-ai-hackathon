/** 建档：名字、体型、年龄段、精力。不做上传照片（不做照片转形象）。 */
import { useState } from 'react';
import { PageHeader } from '../components/bits';
import { AGE_TEXT, LEVEL_TEXT, SIZE_TEXT } from '../lib/format';
import { navigate } from '../lib/router';
import { useApp, type Draft } from '../lib/state';

interface SegProps<K extends string> {
  label: string;
  hint?: string;
  options: Record<K, string>;
  value: K;
  onChange: (v: K) => void;
}

function Seg<K extends string>({ label, hint, options, value, onChange }: SegProps<K>) {
  return (
    <fieldset className="mt-5">
      <legend className="mb-2 flex items-baseline gap-2 text-[16px] font-black">
        {label}
        {hint && <small className="text-[12px] font-bold text-ink/70">{hint}</small>}
      </legend>
      <div className="flex gap-1 rounded-full bg-cream p-1">
        {(Object.keys(options) as K[]).map((k) => (
          <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)} className="chip flex-1 justify-center bg-transparent aria-pressed:bg-btn aria-pressed:text-ink">
            {options[k]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const ENERGY_TEXT = { high: `精力${LEVEL_TEXT.high}`, mid: `精力${LEVEL_TEXT.mid}`, low: `精力${LEVEL_TEXT.low}` } as const;

export function ProfilePage() {
  const { draft, setDraft } = useApp();
  const [form, setForm] = useState<Draft>(draft ?? { name: '', size: 'small', age_stage: 'adult', energy: 'mid' });
  const name = form.name.trim();
  const valid = name.length > 0 && name.length <= 12;

  const next = () => {
    if (!valid) return;
    setDraft({ ...form, name });
    navigate({ name: 'quiz' });
  };

  return (
    <div className="scroll-area flex flex-1 flex-col">
      <PageHeader title="建小号" onBack={() => navigate({ name: 'start' })} />
      <div className="px-6 pb-8">
        <p className="text-[13px] font-extrabold text-ink-2">第 1 步，共 3 步</p>
        <h2 className="mt-1 text-[24px] font-black leading-tight">先认识一下你家狗</h2>
        <label className="mt-5 block">
          <span className="mb-2 block text-[16px] font-black">名字</span>
          <input
            value={form.name}
            maxLength={12}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="比如：团子"
            className="h-14 w-full rounded-[18px] border-2 border-transparent bg-cream px-4 text-[17px] font-bold placeholder:text-ink-3/70 focus:border-btn focus:outline-none"
          />
        </label>
        <Seg label="体型" options={SIZE_TEXT} value={form.size} onChange={(size) => setForm({ ...form, size })} />
        <Seg label="年龄段" hint="幼犬、老年犬会自动少走一点" options={AGE_TEXT} value={form.age_stage} onChange={(age_stage) => setForm({ ...form, age_stage })} />
        <Seg label="精力" hint="平时在家闹不闹" options={ENERGY_TEXT} value={form.energy} onChange={(energy) => setForm({ ...form, energy })} />
        <button type="button" className="btn-primary mt-8 w-full" disabled={!valid} onClick={next}>
          下一步：性格测验
        </button>
        <p className="mt-3 text-center text-[12px] text-ink/80">只存在这台电脑的浏览器里，不上传。</p>
      </div>
    </div>
  );
}
