/**
 * 按住说话（Q10）：录 16kHz 单声道 WAV（平台适配层 recorder，工单 14），转文字后当问题问小号。
 * 录音能力没接好、麦克风被拒、识别失败时，交给 onUnavailable 切回文字输入。
 */
import { useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { parseAsrText } from '../../lib/parse';
import { api, platform } from '../../lib/services';

const MAX_RECORD_MS = 20000;

type Phase = 'idle' | 'recording' | 'recognizing';

export function voiceErrorText(err: unknown): string {
  const e = err as { code?: string; name?: string } | null;
  if (e?.name === 'NotAllowedError') return '麦克风没打开，先打字问吧。';
  switch (e?.code) {
    case 'unsupported':
      return '语音还没接好，先打字问吧。';
    case 'body_too_large':
      return '说得有点长，短一点再试。';
    case 'not_configured':
    case 'upstream_failed':
      return '语音识别暂时用不了，先打字问吧。';
    default:
      return '没听清，先打字问吧。';
  }
}

interface HoldToTalkProps {
  onText: (text: string) => void;
  onUnavailable: (message: string) => void;
}

export function HoldToTalk({ onText, onUnavailable }: HoldToTalkProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const timer = useRef<number | null>(null);
  const active = useRef(false);

  const fail = (err: unknown) => {
    console.warn('[voice] 语音不可用，切回文字输入', err);
    active.current = false;
    setPhase('idle');
    onUnavailable(voiceErrorText(err));
  };

  const stop = async () => {
    if (!active.current) return;
    active.current = false;
    if (timer.current !== null) window.clearTimeout(timer.current);
    setPhase('recognizing');
    try {
      const audio = await platform.recorder.stop();
      const { data } = await api.asr({ format: 'wav', sample_rate: 16000, audio_base64: audio.base64 });
      setPhase('idle');
      onText(parseAsrText(data));
    } catch (err) {
      fail(err);
    }
  };

  const start = async () => {
    if (phase !== 'idle') return;
    try {
      await Promise.resolve().then(() => platform.recorder.start());
      active.current = true;
      setPhase('recording');
      timer.current = window.setTimeout(stop, MAX_RECORD_MS);
    } catch (err) {
      fail(err);
    }
  };

  const label = phase === 'recording' ? '松开就问' : phase === 'recognizing' ? '在听…' : '按住说话';
  return (
    <button
      type="button"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        void start();
      }}
      onPointerUp={() => void stop()}
      onPointerCancel={() => void stop()}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          void start();
        }
      }}
      onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && void stop()}
      onContextMenu={(e) => e.preventDefault()}
      aria-label="按住说话，松开后问小号"
      className={`btn-primary flex-1 select-none touch-none ${phase === 'recording' ? 'scale-[1.03] bg-[#B9BCF2]' : ''}`}
    >
      <span className={`flex size-8 items-center justify-center rounded-full bg-cream-2 ${phase === 'recording' ? 'animate-pulse' : ''}`}>
        <Icon name="mic" size={19} />
      </span>
      {label}
    </button>
  );
}
