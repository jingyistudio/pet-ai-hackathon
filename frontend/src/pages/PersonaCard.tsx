/** 小号性格卡：8 型名字＋社交电量＋想避开＋小号一句话。电量是估算值，不是生理数据。 */
import { personaOf, type MbtiType } from '../../../shared/quiz/personality.js';
import { MascotAvatar } from '../components/bits';
import { LEVEL_TEXT, avoidText } from '../lib/format';

interface PersonaCardProps {
  name: string;
  mbti: MbtiType;
  socialBattery: 'high' | 'mid' | 'low';
  avoidTags: ReadonlyArray<string>;
  voice: string;
}

const BATTERY_WIDTH = { high: '88%', mid: '56%', low: '26%' } as const;

export function PersonaCard({ name, mbti, socialBattery, avoidTags, voice }: PersonaCardProps) {
  const persona = personaOf(mbti);
  return (
    <article className="card overflow-hidden">
      <div className="flex items-center gap-4 bg-cream-2 px-5 pb-4 pt-5">
        <MascotAvatar size={72} />
        <div className="min-w-0">
          <p className="text-[13px] font-extrabold text-ink-3">{name} 的小号</p>
          <h2 className="text-[26px] font-black leading-tight">{persona?.name ?? mbti}</h2>
          <p className="text-[13px] font-bold text-ink-3">{mbti}</p>
        </div>
      </div>
      <div className="px-5 pb-5 pt-4">
        {persona && <p className="text-[15px] font-bold leading-relaxed text-ink-2">{persona.tagline}</p>}
        {persona && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {persona.tags.map((t) => (
              <li key={t} className="rounded-full bg-sand px-3 py-1 text-[13px] font-extrabold">{t}</li>
            ))}
          </ul>
        )}
        <dl className="mt-4 grid gap-3">
          <div>
            <dt className="flex justify-between text-[14px] font-black">
              社交电量<span>{LEVEL_TEXT[socialBattery]}（估算）</span>
            </dt>
            <dd className="mt-1.5 h-3 overflow-hidden rounded-full bg-sand">
              <span className="block h-full rounded-full bg-olive-deep" style={{ width: BATTERY_WIDTH[socialBattery] }} />
            </dd>
          </div>
          <div className="flex justify-between gap-4 text-[14px]">
            <dt className="font-black">想避开</dt>
            <dd className="text-right font-bold text-ink-2">{avoidText(avoidTags)}</dd>
          </div>
        </dl>
        <blockquote className="mt-4 rounded-[18px] bg-btn/50 px-4 py-3 text-[16px] font-black leading-snug">「{voice}」</blockquote>
        <p className="mt-3 text-[12px] leading-relaxed text-ink-3">性格测验沿用已有的 7 题；社交电量和想避开来自 3 道遛狗场景题，都是估算，仅供参考。</p>
      </div>
    </article>
  );
}
