import { PageHeader } from '../components/bits';
import { navigate } from '../lib/router';
import { useApp } from '../lib/state';
import { PersonaCard } from './PersonaCard';
import { routeStyle } from '../lib/route-style';
import lawnDog from '../assets/design/dog-lawn.webp';
import openDog from '../assets/design/dog-open.webp';
import sniffDog from '../assets/design/dog-sniff.webp';
import shortDog from '../assets/design/dog-short.webp';

const EXAMPLES = [
  { type: 'ENFP', title: '社交小太阳', name: '草坪交流线', dog: lawnDog, color: 'var(--color-p-sun)', path: 'M11 33 Q7 21 17 22 T32 14 Q44 9 50 19 L58 34 Q58 42 47 41 L22 42 Q13 43 11 33Z' },
  { type: 'ESTP', title: '拆家冒险家', name: '开阔探索线', dog: openDog, color: 'var(--color-p-coral)', path: 'M8 26 H68' },
  { type: 'INFJ', title: '温柔守护者', name: '安静嗅闻线', dog: sniffDog, color: 'var(--color-p-sky)', path: 'M10 38 Q20 18 31 29 C49 47 62 21 47 17 Q38 10 57 7' },
  { type: 'ISFJ', title: '暖心管家', name: '平路短慢线', dog: shortDog, color: 'var(--color-p-mint)', path: 'M13 40 Q15 31 38 29 C64 26 51 20 37 18 Q24 15 51 8' },
] as const;

export function PersonaPage() {
  const { profile } = useApp();
  if (!profile) return null;
  const style = routeStyle(profile);
  return (
    <div className="scroll-area flex flex-1 flex-col">
      <PageHeader title="小号性格卡" />
      <div className="px-5 pb-8">
        <PersonaCard name={profile.name} mbti={profile.mbti_type} socialBattery={profile.social_battery} avoidTags={profile.avoid_tags} voice={profile.voice} />
        <section className="mt-4 rounded-[26px] px-5 py-4" style={{ background: style.color }} aria-label="适合它的路线风格">
          <p className="text-[13px] font-extrabold text-ink-2">适合它的路线风格（按档案估算）</p>
          <p className="text-[22px] font-black">{style.name}</p>
          <p className="mt-1 text-[13px] font-bold text-ink-2">{style.why}</p>
        </section>
        <button type="button" className="btn-primary mt-6 w-full" onClick={() => navigate({ name: 'today' })}>
          看适合{profile.name}的路线
        </button>
        <section className="mt-7" aria-labelledby="style-examples">
          <h2 id="style-examples" className="mb-1 text-[20px] font-black">四种路线风格</h2>
          <p className="mb-3 text-[13px] leading-relaxed text-ink-3">团队路线规则 · 性格与路线为模拟示例</p>
          <div className="persona-examples">
            {EXAMPLES.map((item) => (
              <figure key={item.type} className="persona-example" style={{ backgroundColor: item.color }}>
                <div className="persona-art">
                  <img src={item.dog} alt="" width="130" height="174" loading="lazy" />
                  <svg className="persona-path" aria-hidden="true" viewBox="0 0 76 50">
                    <path d={item.path} fill="none" stroke="#fffbee" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
                <figcaption>
                  <strong>{item.type} {item.title}</strong>
                  <span>{item.name}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
