/** 全局状态：档案、建档草稿、筛选、最近一次「今天怎么遛」的回答、播放速度。 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Profile } from '../../../shared/memory/profile.js';
import { api, repo } from './services';
import { parseOutbound } from './parse';
import { filtersForQuestion } from './question-filters';
import type { Outbound, WalkDistance } from './types';

export interface Filters {
  walk_distance: WalkDistance;
  prefer_water: boolean;
  save_effort: boolean;
}

export interface Draft {
  name: string;
  size: Profile['size'];
  age_stage: Profile['age_stage'];
  energy: Profile['energy'];
}

export interface Exchange {
  question: string;
  reply: string;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

interface AppState {
  profile: Profile | null;
  saveProfile: (input: Profile) => Profile;
  loadDemo: () => Promise<void>;
  resetAll: () => void;
  draft: Draft | null;
  setDraft: (draft: Draft | null) => void;
  filters: Filters;
  setFilters: (next: Filters) => void;
  outbound: Outbound | null;
  outboundStatus: Status;
  outboundError: string | null;
  exchanges: Exchange[];
  askToday: (question?: string, filters?: Filters) => Promise<void>;
  /** 遛狗记录变了（评过分）：下次进首页重新问，让小号引用这条记录。 */
  refreshToday: () => void;
  speed: 1 | 2;
  setSpeed: (speed: 1 | 2) => void;
}

const Ctx = createContext<AppState | null>(null);

const DEFAULT_FILTERS: Filters = { walk_distance: 'short', prefer_water: false, save_effort: false };

function errorText(err: unknown): string {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'timeout' || code === 'network') return '网络不太好，再试一次？';
  return '小号这会儿没答上来，稍后再试。';
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(() => repo.getProfile());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [outbound, setOutbound] = useState<Outbound | null>(null);
  const [outboundStatus, setStatus] = useState<Status>('idle');
  const [outboundError, setError] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const requestSeq = useRef(0);

  const saveProfile = useCallback((input: Profile) => {
    const saved = repo.saveProfile(input);
    requestSeq.current++;
    setStatus('idle');
    setError(null);
    setProfile(saved);
    setOutbound(null);
    setExchanges([]);
    return saved;
  }, []);

  const loadDemo = useCallback(async () => {
    const demo = (await api.demoMemory()) as { profile: unknown; walks: unknown };
    const { profile: p } = repo.loadDemo(demo);
    requestSeq.current++;
    setStatus('idle');
    setError(null);
    setProfile(p);
    setOutbound(null);
    setExchanges([]);
  }, []);

  const resetAll = useCallback(() => {
    repo.clear();
    requestSeq.current++;
    setStatus('idle');
    setError(null);
    setProfile(null);
    setDraft(null);
    setOutbound(null);
    setExchanges([]);
    setFilters(DEFAULT_FILTERS);
  }, []);

  const askToday = useCallback(
    async (question?: string, selected: Filters = filters) => {
      const current = repo.getProfile();
      if (!current) return;
      const next = question ? filtersForQuestion(question, selected) : selected;
      const seq = ++requestSeq.current;
      if (next !== filters) setFilters(next);
      setStatus('loading');
      setOutbound(null);
      setError(null);
      try {
        const body = {
          moment: 'outbound' as const,
          profile: current,
          ...next,
          ...(question ? { question } : {}),
          // 定位轨迹只留在本机：发给后端前去掉 track
          recent_walks: repo.listWalks().map((w) => { const { track: _track, ...rest } = w as typeof w & { track?: unknown }; return rest; }),
          preferences: repo.preferences(),
        };
        const { data } = await api.say(body);
        if (seq !== requestSeq.current) return;
        const parsed = parseOutbound(data, next.prefer_water);
        setOutbound(parsed);
        setStatus('ready');
        if (question) setExchanges((list) => [...list, { question, reply: parsed.reply }]);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        console.error('[today] 出门前调用失败', err);
        setError(errorText(err));
        setStatus('error');
      }
    },
    [filters],
  );

  const refreshToday = useCallback(() => {
    requestSeq.current++;
    setOutbound(null);
    setStatus('idle');
  }, []);

  const value = useMemo<AppState>(
    () => ({
      profile, saveProfile, loadDemo, resetAll, draft, setDraft, filters, setFilters,
      outbound, outboundStatus, outboundError, exchanges, askToday, refreshToday, speed, setSpeed,
    }),
    [profile, saveProfile, loadDemo, resetAll, draft, filters, outbound, outboundStatus, outboundError, exchanges, askToday, refreshToday, speed],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useApp 要在 AppStateProvider 里用');
  return ctx;
}
