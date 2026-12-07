/**
 * 定位记录（实走）：用户单独同意后才开定位，轨迹画在高德底图上（坐标换成 GCJ-02），
 * 只存在这台设备。走完按覆盖团队步道的比例决定这段地图亮不亮。
 */
import { GeographicMap } from '../../components/GeographicMap';
import { Icon } from '../../components/Icon';
import { Notices } from '../../components/bits';
import { formatDistance } from '../../lib/format';
import { navigate } from '../../lib/router';
import { repo } from '../../lib/services';
import type { RouteDetail } from '../../lib/types';
import { useWalkTracker, type TrackStatus } from '../../lib/use-walk-tracker';
import { routeCoverage, TRACK_RULES } from '../../../../shared/walk/track.js';
import { useState } from 'react';

const STATUS_TEXT: Record<TrackStatus, string> = {
  idle: '',
  starting: '正在取定位…到室外、离开高楼会快一些。',
  tracking: '正在记录这次散步。',
  paused: '已暂停记录，定位点暂不计入。',
  denied: '没有拿到定位权限。可以在浏览器设置里允许，或改用模拟回放。',
  unavailable: '这台设备暂时取不到定位。可以到室外再试，或改用模拟回放。',
  insecure: '定位只能在 https 或本机地址（localhost）下使用。手机请用 https 打开，或改用模拟回放。',
};

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export function GpsWalk({ route }: { route: RouteDetail }) {
  const tracker = useWalkTracker();
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const active = tracker.status === 'starting' || tracker.status === 'tracking' || tracker.status === 'paused';
  const coverage = tracker.path.length > 1 ? routeCoverage(tracker.path, route.path) : 0;

  const finish = () => {
    const done = tracker.finish();
    if (!done) {
      setProblem('还没有记到有效的定位点（精度差于 40 米或一直没动的点不记）。可以再走一段，或改用模拟回放。');
      return;
    }
    const cover = Math.round(routeCoverage(done.track, route.path) * 100) / 100;
    const walk = repo.saveWalk({
      route_id: route.id, route_name: route.name, geometry_version: route.geometry_version,
      duration_min: done.durationMin, distance_m: done.distanceM, simulated: false,
      source: 'gps', track: done.track, coverage: cover,
    } as Parameters<typeof repo.saveWalk>[0]);
    navigate({ name: 'report', walkId: walk.id });
  };

  if (!active) {
    return (
      <div className="scroll-area flex-1 px-4 pb-6">
        <section className="card px-5 py-5" aria-label="定位记录说明">
          <h2 className="text-[20px] font-black">用定位记录这次散步</h2>
          <ul className="mt-2 list-disc pl-5 text-[14px] font-bold leading-relaxed text-ink-2">
            <li>只记录你和{'它'}这一次走的路线，存在这台手机的浏览器里，不上传，也不给别人看。</li>
            <li>随时可以暂停或结束；结束后才写进「我的地图」。</li>
            <li>沿「{route.name}」走到 {Math.round(TRACK_RULES.litCoverage * 100)}% 以上，这段地图才会点亮。</li>
            <li>室内和高楼旁精度会差，差于 {TRACK_RULES.maxAccuracyM} 米的点不记。</li>
          </ul>
          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl bg-cream-2 px-4 py-3">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-6 shrink-0 accent-[#C8D5F2]" />
            <span className="text-[14px] font-bold leading-relaxed">我同意这次散步使用定位，轨迹只存在本机</span>
          </label>
          <button type="button" className="btn-primary mt-4 w-full" disabled={!agreed} onClick={() => { setProblem(null); tracker.start(); }}>
            <Icon name="locate" /> 开始记录
          </button>
          {tracker.status !== 'idle' && <p className="mt-3 text-[14px] font-bold text-alert" role="alert">{STATUS_TEXT[tracker.status]}</p>}
          {problem && <p className="mt-3 text-[14px] font-bold text-alert" role="alert">{problem}</p>}
        </section>
        <div className="mt-3"><Notices notices={route.notices} /></div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-4 overflow-hidden rounded-[28px] bg-cream-2 shadow-[var(--shadow-soft)]">
        <div className="h-[320px]">
          <GeographicMap view="walk" routeId={route.id} expectedVersion={route.geometry_version} track={tracker.path} live={tracker.live} />
        </div>
        <dl className="grid grid-cols-3 gap-2 px-4 py-3 text-center">
          <div><dt className="text-[12px] font-extrabold text-ink-3">已走</dt><dd className="text-[20px] font-black tabular-nums">{formatDistance(tracker.distanceM)}</dd></div>
          <div><dt className="text-[12px] font-extrabold text-ink-3">用时</dt><dd className="text-[20px] font-black tabular-nums">{clock(tracker.elapsedMs)}</dd></div>
          <div><dt className="text-[12px] font-extrabold text-ink-3">覆盖步道</dt><dd className="text-[20px] font-black tabular-nums">{Math.round(coverage * 100)}%</dd></div>
        </dl>
      </div>
      <div className="scroll-area mt-3 flex-1 px-4 pb-4">
        <p className="text-[14px] font-bold text-ink-2" role="status" aria-live="polite">
          {STATUS_TEXT[tracker.status]}
          {tracker.accuracy !== undefined && ` 当前精度约 ±${Math.round(tracker.accuracy)} 米。`}
          {tracker.skipped > 0 && ` 已跳过 ${tracker.skipped} 个漂移或精度差的点。`}
        </p>
        <p className="mt-1 text-[13px] font-bold text-ink-3">轨迹画在高德底图上（已换成高德坐标），团队步道来自 OpenStreetMap。</p>
        {problem && <p className="mt-2 text-[14px] font-bold text-alert" role="alert">{problem}</p>}
      </div>
      <div className="flex shrink-0 gap-2 px-4 pb-4">
        <button type="button" className="btn-ghost min-h-14 flex-1 bg-cream" onClick={tracker.togglePause}>
          <Icon name={tracker.status === 'paused' ? 'play' : 'pause'} /> {tracker.status === 'paused' ? '继续记录' : '暂停'}
        </button>
        <button type="button" className="btn-primary min-h-14 flex-1" onClick={finish}>结束并看战报</button>
      </div>
    </div>
  );
}
