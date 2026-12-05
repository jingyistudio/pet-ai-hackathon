/**
 * 性格测验：前作的 7 题（算 8 型）＋ docs/16 的 3 道遛狗场景题（算社交电量和避雷标签）。
 * 捷径：测过的直接选 8 型，再答 3 道场景题（组长的建小号页也是这么做的）。
 * 公开版或没有建档草稿时是「试玩」：结果只显示，不保存。
 */
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { PERSONALITY_QUESTIONS, PERSONAS, personaFromPicks, type MbtiType } from '../../../shared/quiz/personality.js';
import { SCENE_QUESTIONS, scoreScene, type SceneChoice } from '../../../shared/quiz/scene.js';
import { defaultVoice } from '../../../shared/memory/profile.js';
import { PageHeader } from '../components/bits';
import { navigate } from '../lib/router';
import { IS_PUBLIC } from '../lib/services';
import { useApp } from '../lib/state';
import { PersonaCard } from './PersonaCard';

type Phase = 'personality' | 'pick' | 'scene' | 'trial';

interface Question {
  key: string;
  text: string;
  options: string[];
}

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

  // 答完最后一题到跳页之间还会渲染一次，下标越界时不出题
  const personalityQ = phase === 'personality' ? PERSONALITY_QUESTIONS[picks.length] : undefined;
  const sceneQ = phase === 'scene' ? SCENE_QUESTIONS[scene.length] : undefined;
  const question: Question | null = personalityQ
    ? { key: `p${picks.length}`, text: personalityQ.q, options: [...personalityQ.opts] }
    : sceneQ
      ? { key: sceneQ.id, text: sceneQ.q, options: sceneQ.opts.map((o) => `${o.key}. ${o.text}`) }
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
        <PageHeader title="试玩结果" />
        <div className="px-5 pb-8">
          <PersonaCard name="你家狗" mbti={mbti} socialBattery={s.social_battery} avoidTags={s.avoid_tags} voice={defaultVoice(s.social_battery)} />
          <p className="mt-3 text-center text-[13px] text-ink/80">试玩不保存。演示用示例小号「团子」。</p>
          <button type="button" className="btn-primary mt-5 w-full" onClick={() => navigate({ name: 'start' })}>回到开始</button>
        </div>
      </div>
    );
  }

  return (
    <div className="scroll-area flex flex-1 flex-col">
      <PageHeader title="性格测验" onBack={back} />
      <div className="px-6 pb-8">
        <p className="text-[13px] font-extrabold text-ink-2">{trial ? '试玩' : '第 2 步，共 3 步'}</p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-cream/60" aria-hidden="true">
          <motion.div className="h-full rounded-full bg-btn" animate={{ width: `${(done / total) * 100}%` }} />
        </div>
        {phase === 'pick' ? (
          <div className="card mt-5 p-5">
            <h2 className="text-[21px] font-black">测过了？直接选</h2>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {PERSONAS.map((p) => (
                <button key={p.type} type="button" className="rounded-[18px] bg-cream-2 px-3 py-3 text-left" onClick={() => { setMbti(p.type); setPhase('scene'); }}>
                  <span className="block text-[15px] font-black">{p.name}</span>
                  <span className="text-[12px] font-bold text-ink-3">{p.type}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          question && (
            // 只做进场动画：退场动画期间点到旧卡会吞掉答案
            <motion.div key={question.key} className="card mt-5 p-6" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.2 }}>
                <p className="text-[13px] font-extrabold text-ink-3">
                  {phase === 'scene' ? `遛狗场景题 ${scene.length + 1} / ${SCENE_QUESTIONS.length}` : `第 ${picks.length + 1} / ${PERSONALITY_QUESTIONS.length} 题`}
                </p>
                <h2 className="mb-5 mt-2 text-[22px] font-black leading-snug">{question.text}</h2>
                <div className="flex flex-col gap-2.5">
                  {question.options.map((opt, i) => (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={chosen === i}
                      onClick={() => answer(i)}
                      className="min-h-14 rounded-[18px] border-2 border-transparent bg-cream-2 px-4 py-3 text-left text-[16px] font-bold leading-snug hover:border-btn aria-pressed:bg-btn"
                    >
                      {opt}
                    </button>
                  ))}
                </div>
            </motion.div>
          )
        )}
        {phase === 'personality' && picks.length === 0 && (
          <button type="button" className="btn-ghost mt-4 w-full bg-cream/70" onClick={() => setPhase('pick')}>
            测过了，直接选 8 型
          </button>
        )}
        {phase === 'scene' && <p className="mt-4 text-center text-[12px] text-ink/80">场景题只估算社交电量和想避开的，不是行为诊断。</p>}
      </div>
    </div>
  );
}
