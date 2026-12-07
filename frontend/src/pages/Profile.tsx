/**
 * 建档（卡通宠物证件卡版）：名字、体型、年龄段、精力。
 * 顶部实时预览「宠物通行证」，下方用带图标和按压质感的卡通卡片代替枯燥表单。
 */
import { useState } from 'react';
import { motion } from 'motion/react';
import { MascotAvatar, PageHeader } from '../components/bits';
import { AGE_TEXT, LEVEL_TEXT, SIZE_TEXT } from '../lib/format';
import { navigate } from '../lib/router';
import { useApp, type Draft } from '../lib/state';

interface OptionMeta {
  icon: string;
  sub: string;
}

const SIZE_META: Record<keyof typeof SIZE_TEXT, OptionMeta> = {
  small: { icon: '🐩', sub: '抱在怀里走' },
  medium: { icon: '🐕', sub: '撒欢主力军' },
  large: { icon: '🦮', sub: '大步流星型' },
};

const AGE_META: Record<keyof typeof AGE_TEXT, OptionMeta> = {
  puppy: { icon: '🍼', sub: '短途慢探索' },
  adult: { icon: '🦴', sub: '活力全开期' },
  senior: { icon: '☁️', sub: '温和散步派' },
};

const ENERGY_META: Record<'high' | 'mid' | 'low', OptionMeta> = {
  high: { icon: '⚡', sub: '永动机选手' },
  mid: { icon: '☀️', sub: '动静刚刚好' },
  low: { icon: '🌙', sub: '佛系慢慢闻' },
};

function CartoonChoiceGrid<K extends string>({
  label,
  hint,
  options,
  meta,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  options: Record<K, string>;
  meta: Record<K, OptionMeta>;
  value: K;
  onChange: (v: K) => void;
}) {
  return (
    <fieldset className="mt-5">
      <legend className="mb-2.5 flex items-baseline justify-between gap-2">
        <span className="text-[16px] font-black text-ink">{label}</span>
        {hint && <small className="text-[12px] font-bold text-ink-3">{hint}</small>}
      </legend>
      <div className="grid grid-cols-3 gap-2">
        {(Object.keys(options) as K[]).map((k) => {
          const active = value === k;
          return (
            <motion.button
              key={k}
              type="button"
              whileTap={{ scale: 0.96 }}
              aria-pressed={active}
              onClick={() => onChange(k)}
              className={`flex flex-col items-center justify-center rounded-[20px] border-2 px-2 py-3 text-center transition-all ${
                active
                  ? 'border-[#F59326] bg-[#FFF4E0] shadow-[0_3px_0_#F59326]'
                  : 'border-ink/[0.06] bg-white/95 shadow-[0_3px_0_rgba(75,46,31,0.08)]'
              }`}
            >
              <span className="text-[24px] leading-none" aria-hidden="true">{meta[k].icon}</span>
              <span className={`mt-1.5 text-[14px] font-black ${active ? 'text-[#9A530B]' : 'text-ink'}`}>{options[k]}</span>
              <span className="mt-0.5 text-[11px] font-bold text-ink-3">{meta[k].sub}</span>
            </motion.button>
          );
        })}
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
      <PageHeader title="建宠物小号" onBack={() => navigate({ name: 'start' })} />
      <div className="px-5 pb-8">
        {/* 顶部实时卡通宠物证件卡 */}
        <motion.div
          layout
          className="relative overflow-hidden rounded-[28px] border-2 border-white bg-gradient-to-br from-[#FFF9EC] via-[#FFFDF7] to-[#F3EEFC] p-4 shadow-[0_12px_28px_rgb(75_46_31/0.10)]"
        >
          <span className="pointer-events-none absolute -right-2 -top-2 rotate-12 text-[52px] opacity-[0.08]" aria-hidden="true">🐾</span>
          <div className="flex items-center gap-3.5">
            <motion.div key={`${form.size}-${form.energy}`} initial={{ scale: 0.92 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 360, damping: 18 }}>
              <MascotAvatar size={64} className="ring-white shadow-md" />
            </motion.div>
            <div className="min-w-0 flex-1">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#F2EEFC] px-2.5 py-0.5 text-[11px] font-black text-[#6B4FD3]">
                🐾 遛遛探索证 · 第 1 / 3 步
              </span>
              <h2 className="mt-1 truncate text-[22px] font-black leading-tight text-ink">
                {name || '给毛孩子起个昵称'}
              </h2>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-extrabold text-ink-2 ring-1 ring-ink/[0.06]">
                  {SIZE_META[form.size].icon} {SIZE_TEXT[form.size]}
                </span>
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-extrabold text-ink-2 ring-1 ring-ink/[0.06]">
                  {AGE_META[form.age_stage].icon} {AGE_TEXT[form.age_stage]}
                </span>
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-extrabold text-ink-2 ring-1 ring-ink/[0.06]">
                  {ENERGY_META[form.energy].icon} {ENERGY_TEXT[form.energy]}
                </span>
              </div>
            </div>
          </div>
        </motion.div>

        {/* 昵称输入卡 */}
        <label className="mt-5 block">
          <span className="mb-2 flex items-center justify-between text-[16px] font-black text-ink">
            <span>小狗叫什么名字？</span>
            <span className="text-[12px] font-bold text-ink-3">{name.length} / 12</span>
          </span>
          <input
            value={form.name}
            maxLength={12}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="比如：团子、可乐、奶盖…"
            className="h-14 w-full rounded-[20px] border-2 border-ink/[0.08] bg-white px-4 text-[17px] font-extrabold text-ink shadow-[0_3px_0_rgba(75,46,31,0.06)] placeholder:text-ink-3/60 focus:border-[#7B5CE0] focus:outline-none"
          />
        </label>

        <CartoonChoiceGrid label="体型大小" options={SIZE_TEXT} meta={SIZE_META} value={form.size} onChange={(size) => setForm({ ...form, size })} />
        <CartoonChoiceGrid label="年龄阶段" hint="幼犬/老年犬自动少走一点" options={AGE_TEXT} meta={AGE_META} value={form.age_stage} onChange={(age_stage) => setForm({ ...form, age_stage })} />
        <CartoonChoiceGrid label="平时精力" hint="决定路线长度与节奏" options={ENERGY_TEXT} meta={ENERGY_META} value={form.energy} onChange={(energy) => setForm({ ...form, energy })} />

        <button type="button" className="btn-primary mt-7 w-full" disabled={!valid} onClick={next}>
          下一步：测测它的汪星 MBTI ✨
        </button>
        <p className="mt-3 text-center text-[12px] font-bold text-ink-3">档案只存在本机浏览器里，不上传服务器。</p>
      </div>
    </div>
  );
}
