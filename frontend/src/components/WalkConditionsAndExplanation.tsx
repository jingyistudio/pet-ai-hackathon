import { useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/state';

type Weather = {
  provider: string; provider_url: string; kind: string; observed_at: string; area: string;
  temperature_c: number; condition: string; advice: string;
  forecast: { date: string; low_c: number; high_c: number; condition: string }[];
};
type Answer = { question: string; text: string; model: string; provider: string; generated_at: string; mode: 'recorded' | 'live'; cached?: boolean };
type ModelStatus = { recorded: Answer | null; live_available: boolean };

async function fromApi<T>(path: string, signal?: AbortSignal, body?: string): Promise<T> {
  const response = await fetch('/api/' + path, body !== undefined
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal }
    : { signal });
  if (response.status === 429) throw Error('小号正在解释另一条路线，请稍后再试。');
  if (!response.ok) throw Error('服务暂不可用');
  return response.json() as Promise<T>;
}

const when = (timestamp: string) => new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(timestamp));

function AskRoute({ body, recorded, buttonText }: { body: string; recorded?: Answer | null; buttonText: string }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const ask = async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setProblem('');
    try {
      const result = await fromApi<Answer>('route-explanation', controller.signal, body);
      if (!controller.signal.aborted) setAnswer(result);
    } catch (err) {
      if (!controller.signal.aborted) setProblem(err instanceof Error ? err.message : '模型暂未答复，请再试一次。');
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const last = answer ?? recorded;
  return <div>
    <button className="btn-ghost mt-2 min-h-11" type="button" onClick={ask} disabled={busy}>
      {busy ? '小号正在想…' : buttonText}
    </button>
    {last && <div className="mt-2" aria-live="polite">
      <p className="text-[14px] leading-relaxed">{last.text}</p>
      <p className="mt-2 text-[12px] text-ink-3">{last.mode === 'recorded' ? '上次实测回答' : last.cached ? '最近生成的回答' : '本次生成'} · {last.provider} · {last.model} · {when(last.generated_at)}</p>
    </div>}
    {problem && <p role="status" className="mt-2 text-[13px]">{problem}</p>}
  </div>;
}

export function WalkConditionsAndExplanation({ route }: { route?: { id: string; name: string } }) {
  const { profile, filters } = useApp();
  const [revision, setRevision] = useState(0);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [weatherFailed, setWeatherFailed] = useState(false);
  const [model, setModel] = useState<ModelStatus | null>(null);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setWeatherFailed(false);
    setWeather(null);
    fromApi<Weather>('walk-conditions', signal).then(setWeather).catch(() => { if (!signal.aborted) setWeatherFailed(true); });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    fromApi<ModelStatus>('route-explanation', controller.signal).then(setModel).catch(() => {
      if (!controller.signal.aborted) setProblem(true);
    });
    return () => controller.abort();
  }, []);
  const request = route && profile ? JSON.stringify({
    route_id: route.id, walk_distance: filters.walk_distance, prefer_water: filters.prefer_water, save_effort: filters.save_effort,
    social_battery: profile.social_battery, avoid_tags: profile.avoid_tags, age_stage: profile.age_stage,
  }) : null;
  return (
    <section className="card flex flex-col gap-3 p-4 text-ink" aria-label="出门前的天气和小号答复">
      <div>
        <h2 className="text-[17px] font-black">良渚天气</h2>
        {weather && <>
          <p className="mt-1 text-[20px] font-black">{weather.temperature_c}°C · {weather.condition}</p>
          <p className="mt-1 text-[14px]">{weather.advice}</p>
          <p className="mt-2 text-[13px] text-ink-2">{weather.forecast.map(day => day.date.slice(5) + ' ' + day.condition + ' ' + day.low_c + '–' + day.high_c + '°C').join('　')}</p>
          <p className="mt-2 text-[12px] text-ink-3"><a className="underline" href={weather.provider_url} target="_blank" rel="noreferrer">{weather.provider}</a> · {weather.kind} · {when(weather.observed_at)}（杭州）</p>
        </>}
        {!weather && <p role="status" className="mt-2 text-[14px]">{weatherFailed ? <>暂未取得天气。 <button className="min-h-11 underline" onClick={() => setRevision(n => n + 1)}>重试天气</button></> : '正在查询良渚天气…'}</p>}
      </div>
      {route && request && model?.live_available && <div className="border-t border-ink/10 pt-3">
        <p className="text-[14px] font-bold">{route.name}</p>
        <p className="mt-1 text-[13px] text-ink-2">小号结合路线资料和你的偏好解释，现场人流请到场确认。</p>
        <AskRoute key={request} body={request} buttonText="请小号解释这条路线" />
      </div>}
      <details className="border-t border-ink/10 pt-2">
        <summary className="min-h-11 cursor-pointer py-3 text-[14px] font-bold">问小号：只有 20 分钟，想安静走</summary>
        <p className="text-[13px] text-ink-2">示例犬奶盖 · 社交电量低 · 想避开大型犬</p>
        {model?.live_available && <AskRoute body="{}" recorded={model.recorded} buttonText="用奶盖的资料实时问一次" />}
        {model?.recorded && !model.live_available && <div className="mt-2">
          <p className="text-[14px] leading-relaxed">{model.recorded.text}</p>
          <p className="mt-2 text-[12px] text-ink-3">上次实测回答 · {model.recorded.provider} · {model.recorded.model} · {when(model.recorded.generated_at)}</p>
        </div>}
        {model && !model.live_available && <p className="mt-2 text-[12px] text-ink-3">当前服务未配置实时模型。</p>}
        {problem && <p role="status" className="mt-2 text-[13px]">模型服务暂不可用。</p>}
      </details>
    </section>
  );
}
