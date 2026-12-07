/**
 * 按住说话（Q10）：录 16kHz 单声道 WAV（平台适配层 recorder，工单 14），转文字后当问题问小号。
 * 录音能力没接好、麦克风被拒、识别失败时，交给 onUnavailable 切回文字输入。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_RECORD_MS } from '../../../../shared/platform/h5-recorder.js';
import { Icon } from '../../components/Icon';
import { parseAsrText } from '../../lib/parse';
import { api, platform } from '../../lib/services';

type Phase = 'idle' | 'opening' | 'recording' | 'recognizing';

export function voiceErrorText(err: unknown): string {
  const e = err as { code?: string; name?: string } | null;
  if (e?.name === 'NotAllowedError') return '麦克风没打开，先打字问吧。';
  switch (e?.code) {
    case 'unsupported':
      return '当前浏览器无法录音，可以打字问。';
    case 'no_speech':
      return '录音太短或没有听清，可以打字问。';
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
  const phaseRef = useRef<Phase>('idle');
  const timer = useRef<number | null>(null);
  const generation = useRef(0);
  const transition = (value: Phase) => { phaseRef.current = value; setPhase(value); };
  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const cancel = useCallback(() => {
    generation.current++;
    clearTimer();
    platform.recorder.cancel?.();
    phaseRef.current = 'idle';
  }, []);
  const abandon = useCallback(() => { cancel(); setPhase('idle'); }, [cancel]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) abandon(); };
    window.addEventListener('blur', abandon);
    window.addEventListener('pagehide', abandon);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('blur', abandon);
      window.removeEventListener('pagehide', abandon);
      document.removeEventListener('visibilitychange', hidden);
      cancel();
    };
  }, [abandon, cancel]);

  const stop = async () => {
    if (phaseRef.current === 'opening') { abandon(); return; }
    if (phaseRef.current !== 'recording') return;
    const take = generation.current;
    clearTimer();
    transition('recognizing');
    try {
      const audio = await platform.recorder.stop();
      if (take !== generation.current) return;
      const { data } = await api.asr({ format: 'wav', sample_rate: 16000, audio_base64: audio.base64 });
      if (take !== generation.current) return;
      transition('idle');
      onText(parseAsrText(data));
    } catch (err) {
      if (take !== generation.current) return;
      abandon();
      onUnavailable(voiceErrorText(err));
    }
  };

  const start = async () => {
    if (phaseRef.current !== 'idle') return;
    const take = ++generation.current;
    transition('opening');
    try {
      await platform.recorder.start();
      if (take !== generation.current) return;
      transition('recording');
      timer.current = window.setTimeout(() => void stop(), MAX_RECORD_MS);
    } catch (err) {
      if (take !== generation.current) return;
      abandon();
      onUnavailable(voiceErrorText(err));
    }
  };

  const label = { idle: '按住说话', opening: '打开麦克风…', recording: '松开就问', recognizing: '识别中…' }[phase];
  return (
    <button
      type="button"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        void start();
      }}
      onPointerUp={(e) => { if (e.isPrimary) void stop(); }}
      onPointerCancel={abandon}
      onLostPointerCapture={() => { if (phaseRef.current === 'opening' || phaseRef.current === 'recording') abandon(); }}
      onBlur={() => { if (phaseRef.current === 'opening' || phaseRef.current === 'recording') abandon(); }}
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
