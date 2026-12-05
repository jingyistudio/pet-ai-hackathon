/** 公共数据简报：每条一句话，带标签，能展开看出处。 */
import { Icon, type IconName } from '../../components/Icon';
import { Labels, SourceToggle } from '../../components/bits';
import type { Fact } from '../../lib/types';

const KIND_ICON: Record<string, IconName> = {
  weather: 'sparkle',
  crowd: 'friends',
  clinic: 'clinic',
  rule: 'clock',
  safety: 'water',
  memory: 'paw',
};

const KIND_TEXT: Record<string, string> = {
  weather: '天气',
  crowd: '人流',
  clinic: '犬伤门诊',
  rule: '规定',
  safety: '安全',
  memory: '上次',
};

export function FactList({ facts }: { facts: Fact[] }) {
  if (!facts.length) return null;
  return (
    <section className="card px-5 py-4">
      <h3 className="text-[17px] font-black">小号查了这些</h3>
      <ul className="mt-2 divide-y divide-ink/10">
        {facts.map((f) => (
          <li key={`${f.kind}-${f.text}`} className="py-3">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-cream-2">
                <Icon name={KIND_ICON[f.kind] ?? 'info'} size={19} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12px] font-extrabold text-ink-3">{KIND_TEXT[f.kind] ?? '提示'}</span>
                  <Labels item={f} />
                </div>
                <p className="mt-0.5 text-[15px] font-bold leading-snug">{f.text}</p>
                <SourceToggle sources={f.sources} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
