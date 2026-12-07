/**
 * 宠物 MBTI 性格测验（可爱卡通互动版）：
 * - 小狗头像随进度奔跑的彩色爪印进度条
 * - 宠物小号萌趣提示气泡 + 3D 触感彩色大选项卡
 * - 「测过了，直接选 8 型」升级为带 4 只手绘插画小狗的 8 型卡通图鉴盲盒卡池
 */
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { PERSONALITY_QUESTIONS, PERSONAS, personaFromPicks, type MbtiType } from '../../../shared/quiz/personality.js';
import { SCENE_QUESTIONS, scoreScene, type SceneChoice } from '../../../shared/quiz/scene.js';
import { defaultVoice } from '../../../shared/memory/profile.js';
import { MascotAvatar, PageHeader } from '../components/bits';
import { navigate } from '../lib/router';
import { IS_PUBLIC } from '../lib/services';
import { useApp } from '../lib/state';
import { PersonaCard } from './PersonaCard';
import lawnDog from '../assets/design/dog-lawn.webp';
import openDog from '../assets/design/dog-open.webp';
import sniffDog from '../assets/design/dog-sniff.webp';
import shortDog from '../assets/design/dog-short.webp';

type Phase = 'personality' | 'pick' | 'scene' | 'trial';

interface Question {
  key: string;
  text: string;
  options: string[];
}

const OPTION_BADGES = [
  { letter: 'A', bg: '#FFF0D6', fg: '#B45309' },
  { letter: 'B', bg: '#F2EEFC', fg: '#6B4FD3' },
  { letter: 'C', bg: '#E6F7EE', fg: '#1F7A3E' },
  { letter: 'D', bg: '#E6F2FF', fg: '#2563EB' },
] as const;

const MBTI_VISUAL: Record<string, { dog: string; bg: string; badge: string; emoji: string }> = {
  ENFP: { dog: lawnDog, bg: '#FFF4DA', badge: '#D97706', emoji: '🌻' },
  ESFP: { dog: lawnDog, bg: '#FFEFE2', badge: '#EA580C', emoji: '🎉' },
  ESTP: { dog: openDog, bg: '#FFE8DE', badge: '#DC2626', emoji: '⚡' },
  ENTP: { dog: openDog, bg: '#F4ECFF', badge: '#7C3AED', emoji: '🧭' },
  INFJ: { dog: sniffDog, bg: '#E7F3FF', badge: '#2563EB', emoji: '🌿' },
  INFP: { dog: sniffDog, bg: '#F0EEFF', badge: '#6B4FD3', emoji: '☁️' },
  ISFJ: { dog: shortDog, bg: '#E5F7EE', badge: '#059669', emoji: '🧸' },
  ISTJ: { dog: shortDog, bg: '#EEF5E6', badge: '#4D7C0F', emoji: '🛡️' },
};

const MASCOT_TIPS = [
  '闭上眼想一下它平时出门的样子~',
  '没有标准答案，选最戳中你家毛孩子的！',
  '快猜出它的汪星 MBTI 啦 🐾',
  '马上就能匹配专属遛弯路线咯 ✨',
];

export function QuizPage() {
  const { draft, saveProfile } = useApp();
  const trial = IS_PUBLIC || !draft;
  const [phase, setPhase] = useState<Phase>('personality');
  const [picks, setPicks] = useState<number[]>([]);
  const [mbti, setMbti] = useState<MbtiType | null>(null);
  const [scene, setScene] = useState<SceneChoice[]>([]);
  const [chosen, setChosen] = useState<number | null>(null);

  const total = (mbti && picks.length < PERSONALITY_QUESTIONS.length ? 1 : PERSONALITY_QUESTIONS.length) + SCENE_QUESTIONS.length;
  const done = phase === 'scene' ? (mbti && picks.length < PERSONALITY_QUESTIONS.length ? 1 : PERSONALITY_QUESTIONS.length) + scene.length : picks.length;
  const progressPct = Math.max(8, Math.min(100, Math.round((done / total) * 100)));

  const personalityQ = phase === 'personality' ? PERSONALITY_QUESTIONS[picks.length] : undefined;
  const sceneQ = phase === 'scene' ? SCENE_QUESTIONS[scene.length] : undefined;
  const question: Question | null = personalityQ
    ? { key: `p${picks.length}`, text: personalityQ.q, options: [...personalityQ.opts] }
    : sceneQ
      ? { key: sceneQ.id, text: sceneQ.q, options: sceneQ.opts.map((o) => o.text) }
      : null;

  const finish = (type: MbtiType, answers: SceneChoice[]) => {
    if (trial || !draft) {
      setPhase('trial');
      return;
    }
    const s = scoreScene(answers, type);
    saveProfile({ ...draft, mbti_type: type, social_battery: s.social_battery, avoid_tags: s.avoid_tags, voice: defaultVoice(s.social_battery) });
    navigate({ name: 'persona' });
  };

  const answer = (i: number) => {
    if (chosen !== null) return;
    setChosen(i);
    window.setTimeout(() => {
      setChosen(null);
      if (phase === 'personality') {
        const next = [...picks, i];
        setPicks(next);
        if (next.length === PERSONALITY_QUESTIONS.length) {
          setMbti(personaFromPicks(next).type);
          setPhase('scene');
        }
      } else if (phase === 'scene' && mbti) {
        const next = [...scene, SCENE_QUESTIONS[scene.length].opts[i].key];
        setScene(next);
        if (next.length === SCENE_QUESTIONS.length) finish(mbti, next);
      }
    }, 170);
  };

  const back = () => {
    if (phase === 'scene' && scene.length > 0) return setScene(scene.slice(0, -1));
    if (phase === 'scene') {
      setMbti(null);
      setPhase(picks.length === PERSONALITY_QUESTIONS.length ? 'personality' : 'pick');
      return setPicks(picks.slice(0, -1));
    }
    if (phase === 'personality' && picks.length > 0) return setPicks(picks.slice(0, -1));
    if (phase === 'pick') return setPhase('personality');
    navigate(trial ? { name: 'start' } : { name: 'profile' });
  };

  useEffect(() => {
    if (!trial && !draft) navigate({ name: 'profile' });
  }, [trial, draft]);

  if (phase === 'trial' && mbti) {
    const s = scoreScene(scene, mbti);
    return (
      <div className="scroll-area flex flex-1 flex-col">
        <PageHeader title="汪星 MBTI 试玩结果" />
        <div className="px-5 pb-8">
          <PersonaCard name="你家狗" mbti={mbti} socialBattery={s.social_battery} avoidTags={s.avoid_tags} voice={defaultVoice(s.social_battery)} />
          <p className="mt-3 text-center text-[13px] font-bold text-ink-3">试玩不保存。演示用示例小号「团子」。</p>
          <button type="button" className="btn-primary mt-5 w-full" onClick={() => navigate({ name: 'start' })}>回到开始</button>
        </div>
      </div>
    );
  }

  const petLabel = draft?.name || '小狗';
  const tipText = phase === 'scene' ? `再答 ${SCENE_QUESTIONS.length - scene.length} 道遛弯小情景，就能解锁 ${petLabel} 的路线风格！` : MASCOT_TIPS[picks.length % MASCOT_TIPS.length];

  return (
    <div className="scroll-area flex flex-1 flex-col">
      <PageHeader title="汪星 MBTI 测验" onBack={back} />
      <div className="px-5 pb-8">
        {/* 小狗头像奔跑的彩色进度条 */}
        <div className="flex items-center justify-between text-[12px] font-extrabold text-ink-3">
          <span>{trial ? '🐾 趣味试玩' : `🐾 第 2 步 · 为 ${petLabel} 解锁性格`}</span>
          <span className="tabular-nums text-[#6B4FD3]">{done} / {total}</span>
        </div>
        <div className="relative mt-3 h-3 rounded-full bg-white/90 shadow-inner ring-1 ring-ink/[0.06]" aria-hidden="true">
          <motion.div
            className="h-full rounded-full bg-gradient-to-r from-[#8C6FE6] via-[#F59326] to-[#FFB84D]"
            animate={{ width: `${progressPct}%` }}
            transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          />
          <motion.div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2"
            animate={{ left: `${progressPct}%` }}
            transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          >
            <MascotAvatar size={26} className="ring-2 ring-white shadow-sm" />
          </motion.div>
        </div>

        {/* 宠物小助手互动气泡 */}
        {phase !== 'pick' && (
          <div className="mt-5 flex items-center gap-2.5">
            <MascotAvatar size={42} className="ring-2 ring-white shadow-xs" />
            <div className="relative flex-1 rounded-[18px] rounded-bl-sm bg-white/95 px-3.5 py-2 text-[13px] font-extrabold text-ink-2 shadow-[0_4px_14px_rgb(75_46_31/0.07)]">
              {tipText}
            </div>
          </div>
        )}

        {phase === 'pick' ? (
          <div className="mt-5">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[21px] font-black text-ink">直接认领汪星 MBTI</h2>
              <span className="text-[12px] font-extrabold text-[#6B4FD3]">8 型图鉴</span>
            </div>
            <p className="mt-1 text-[13px] font-bold text-ink-3">选一张最像 {petLabel} 的卡通性格卡，接着答 3 道遛弯场景题</p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              {PERSONAS.map((p) => {
                const v = MBTI_VISUAL[p.type] ?? { dog: lawnDog, bg: '#FFF4DA', badge: '#6B4FD3', emoji: '🐾' };
                return (
                  <motion.button
                    key={p.type}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => { setMbti(p.type); setPhase('scene'); }}
                    style={{ backgroundColor: v.bg }}
                    className="group relative flex flex-col overflow-hidden rounded-[24px] border-2 border-white p-3.5 text-left shadow-[0_6px_0_rgba(75,46,31,0.08)] transition-transform hover:-translate-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="rounded-full px-2.5 py-0.5 text-[11px] font-black text-white" style={{ backgroundColor: v.badge }}>
                        {p.type}
                      </span>
                      <span className="text-[16px]" aria-hidden="true">{v.emoji}</span>
                    </div>
                    <img src={v.dog} alt="" className="mx-auto my-1.5 h-[84px] w-auto object-contain drop-shadow-sm transition-transform group-hover:scale-105" loading="lazy" />
                    <span className="block text-[15px] font-black leading-tight text-ink">{p.name}</span>
                    <span className="mt-0.5 line-clamp-1 text-[11px] font-bold text-ink-2/85">{p.tagline}</span>
                  </motion.button>
                );
              })}
            </div>
            <button type="button" className="btn-ghost mt-4 w-full bg-white/85" onClick={() => setPhase('personality')}>
              不确定？回去做 7 道趣味问答
            </button>
          </div>
        ) : (
          question && (
            <motion.div
              key={question.key}
              className="mt-4 rounded-[28px] border-2 border-white bg-white/96 p-5 shadow-[0_12px_32px_rgb(75_46_31/0.10)]"
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2 }}
            >
              <span className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-black ${phase === 'scene' ? 'bg-[#FFF0D6] text-[#9A530B]' : 'bg-[#F2EEFC] text-[#6B4FD3]'}`}>
                {phase === 'scene' ? `🌳 遛狗场景题 ${scene.length + 1} / ${SCENE_QUESTIONS.length}` : `✨ 性格问答 ${picks.length + 1} / ${PERSONALITY_QUESTIONS.length}`}
              </span>
              <h2 className="mb-4 mt-2.5 text-[20px] font-black leading-snug text-ink">{question.text}</h2>
              <div className="flex flex-col gap-2.5">
                {question.options.map((opt, i) => {
                  const badge = OPTION_BADGES[i % OPTION_BADGES.length];
                  const isChosen = chosen === i;
                  return (
                    <motion.button
                      key={opt}
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      aria-pressed={isChosen}
                      onClick={() => answer(i)}
                      className={`flex min-h-14 items-center gap-3 rounded-[20px] border-2 px-3.5 py-3 text-left text-[15px] font-extrabold leading-snug transition-all ${
                        isChosen
                          ? 'border-[#F59326] bg-[#FFF4E0] shadow-[0_3px_0_#F59326]'
                          : 'border-ink/[0.06] bg-[#FAF9F5] shadow-[0_3px_0_rgba(75,46,31,0.07)] hover:border-[#7B5CE0]/40'
                      }`}
                    >
                      <span
                        className="grid size-8 shrink-0 place-items-center rounded-full text-[13px] font-black"
                        style={{ backgroundColor: isChosen ? '#F59326' : badge.bg, color: isChosen ? '#FFFFFF' : badge.fg }}
                      >
                        {badge.letter}
                      </span>
                      <span className="flex-1 text-ink">{opt}</span>
                    </motion.button>
                  );
                })}
              </div>
            </motion.div>
          )
        )}

        {phase === 'personality' && picks.length === 0 && (
          <button
            type="button"
            className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-dashed border-[#7B5CE0]/35 bg-white/80 px-4 text-[14px] font-black text-[#6B4FD3] transition-colors hover:bg-[#F4F0FC]"
            onClick={() => setPhase('pick')}
          >
            🃏 测过了？直接打开 8 型卡通图鉴选
          </button>
        )}
        {phase === 'scene' && <p className="mt-4 text-center text-[12px] font-bold text-ink-3">场景题只估算社交电量和想避开的，不是行为诊断。</p>}
      </div>
    </div>
  );
}
