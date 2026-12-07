/** 小号性格卡（收藏级卡通宠物护照卡）：8 型名字＋插画形象＋社交电量＋想避开＋小号一句话。 */
import { personaOf, type MbtiType } from '../../../shared/quiz/personality.js';
import { MascotAvatar } from '../components/bits';
import { LEVEL_TEXT, avoidText } from '../lib/format';
import lawnDog from '../assets/design/dog-lawn.webp';
import openDog from '../assets/design/dog-open.webp';
import sniffDog from '../assets/design/dog-sniff.webp';
import shortDog from '../assets/design/dog-short.webp';

interface PersonaCardProps {
  name: string;
  mbti: MbtiType;
  socialBattery: 'high' | 'mid' | 'low';
  avoidTags: ReadonlyArray<string>;
  voice: string;
}

const BATTERY_LEVEL = { high: 5, mid: 3, low: 1 } as const;

const THEME_BY_MBTI: Record<string, { dog: string; gradient: string; badge: string; pill: string }> = {
  ENFP: { dog: lawnDog, gradient: 'from-[#FFF3D1] to-[#FFE4B5]', badge: '#D97706', pill: '#FFF4DA' },
  ESFP: { dog: lawnDog, gradient: 'from-[#FFEBD6] to-[#FFD8C2]', badge: '#EA580C', pill: '#FFEFE2' },
  ESTP: { dog: openDog, gradient: 'from-[#FFE5D9] to-[#FFD2C4]', badge: '#DC2626', pill: '#FFE8DE' },
  ENTP: { dog: openDog, gradient: 'from-[#F1E8FF] to-[#E3D4FF]', badge: '#7C3AED', pill: '#F4ECFF' },
  INFJ: { dog: sniffDog, gradient: 'from-[#E4F2FF] to-[#D4E7FF]', badge: '#2563EB', pill: '#E7F3FF' },
  INFP: { dog: sniffDog, gradient: 'from-[#EDE9FF] to-[#DCD4FF]', badge: '#6B4FD3', pill: '#F0EEFF' },
  ISFJ: { dog: shortDog, gradient: 'from-[#E2F7EC] to-[#CBEFD9]', badge: '#059669', pill: '#E5F7EE' },
  ISTJ: { dog: shortDog, gradient: 'from-[#EAF5E1] to-[#D7EBC7]', badge: '#4D7C0F', pill: '#EEF5E6' },
};

export function PersonaCard({ name, mbti, socialBattery, avoidTags, voice }: PersonaCardProps) {
  const persona = personaOf(mbti);
  const theme = THEME_BY_MBTI[mbti] ?? THEME_BY_MBTI.INFJ;
  const filledBars = BATTERY_LEVEL[socialBattery];

  return (
    <article className="overflow-hidden rounded-[30px] border-2 border-white bg-white shadow-[0_16px_40px_rgb(75_46_31/0.14)]">
      {/* 顶部柔和卡通插画护照横幅 */}
      <div className={`relative flex items-center justify-between gap-3 bg-gradient-to-br ${theme.gradient} px-5 pb-4 pt-5`}>
        <span className="pointer-events-none absolute right-2 top-1 rotate-12 text-[46px] opacity-[0.12]" aria-hidden="true">🐾</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="rounded-full px-2.5 py-0.5 text-[12px] font-black tracking-wide text-white shadow-xs" style={{ backgroundColor: theme.badge }}>
              {mbti}
            </span>
            <span className="text-[12px] font-extrabold text-ink/75">{name} 的汪星护照</span>
          </div>
          <h2 className="mt-1.5 text-[26px] font-black leading-tight text-ink">{persona?.name ?? mbti}</h2>
          {persona && <p className="mt-1 text-[13px] font-bold leading-snug text-ink-2">{persona.tagline}</p>}
        </div>
        <img src={theme.dog} alt="" className="h-[92px] w-[72px] shrink-0 object-contain drop-shadow-md" />
      </div>

      <div className="px-5 pb-5 pt-4">
        {persona && (
          <ul className="flex flex-wrap gap-1.5">
            {persona.tags.map((t) => (
              <li
                key={t}
                style={{ backgroundColor: theme.pill }}
                className="rounded-full px-3 py-1 text-[12px] font-black text-ink"
              >
                # {t}
              </li>
            ))}
          </ul>
        )}

        {/* 社交电量格 + 避雷 */}
        <dl className="mt-4 grid gap-3 rounded-[20px] bg-[#FAF9F5] p-3.5 ring-1 ring-ink/[0.05]">
          <div>
            <dt className="flex items-center justify-between text-[13px] font-black text-ink">
              <span>⚡ 社交电量</span>
              <span className="text-[#6B4FD3]">{LEVEL_TEXT[socialBattery]}（估算）</span>
            </dt>
            <dd className="mt-2 grid grid-cols-5 gap-1.5" aria-hidden="true">
              {[1, 2, 3, 4, 5].map((idx) => (
                <span
                  key={idx}
                  className={`h-2.5 rounded-full transition-colors ${
                    idx <= filledBars ? 'bg-gradient-to-r from-[#8C6FE6] to-[#F59326]' : 'bg-ink/10'
                  }`}
                />
              ))}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-ink/[0.06] pt-2.5 text-[13px]">
            <dt className="font-black text-ink">🛡️ 想避开</dt>
            <dd className="text-right font-extrabold text-ink-2">{avoidText(avoidTags)}</dd>
          </div>
        </dl>

        {/* 小狗专属口头禅 */}
        <blockquote className="mt-4 flex items-center gap-3 rounded-[22px] bg-[#F4F0FC] px-4 py-3 text-[15px] font-black leading-snug text-[#4B368C]">
          <MascotAvatar size={40} className="ring-2 ring-white shadow-xs" />
          <span>「{voice}」</span>
        </blockquote>

        <p className="mt-3 text-[11px] font-bold leading-relaxed text-ink-3">性格测验沿用 7 道性格题 + 3 道遛狗场景题，均为估算，仅供参考。</p>
      </div>
    </article>
  );
}
