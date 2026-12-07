/**
 * 分享路线卡预览（TASKS 12-05 深夜）：写明别人会看到什么。署名只用宠物小号；起终点各裁约 200 米；
 * 只显示路线形状和地标；时间只写粗时段；不显示小区名；分享前单独勾选同意；全部是模拟，不真的发出去。
 */
import { useState } from 'react';
import { trimEnds } from '../../../../shared/walk/playback.js';
import { Badge } from '../../components/bits';
import { RouteMap } from '../../components/RouteMap';
import { GeographicMap } from '../../components/GeographicMap';
import { Sheet } from '../../components/Sheet';
import { coarseTime, formatDistance } from '../../lib/format';
import { IS_PUBLIC } from '../../lib/services';
import type { RouteDetail } from '../../lib/types';

const TRIM_M = 200;

interface ShareSheetProps {
  open: boolean;
  onClose: () => void;
  petName: string;
  route: RouteDetail;
  startedAt: string;
}

export function ShareSheet({ open, onClose, petName, route, startedAt }: ShareSheetProps) {
  const [agreed, setAgreed] = useState(false);
  const [done, setDone] = useState(false);
  const trimmed = IS_PUBLIC ? trimEnds(route.path, route.distance_m, TRIM_M) : [];
  const landmarks = IS_PUBLIC ? route.waypoints.filter((w) => !/出发|起点|终点|家/.test(w.name)) : [];

  return (
    <Sheet open={open} title="纪念地图预览" onClose={onClose}>
      <p className="mb-3 flex items-center gap-2 text-[14px] font-bold text-ink-2">
        <Badge text="模拟" /> 只是预览，不会真的发出去。
      </p>
      <div className="card overflow-hidden">
        {!IS_PUBLIC ? <GeographicMap view="share" routeId={route.id} expectedVersion={route.geometry_version} height={180} trimMeters={TRIM_M} /> : trimmed.length > 1 ? (
          <RouteMap route={{ id: `${route.id}-share`, path: trimmed, waypoints: landmarks, water: route.water }} compact height={180} />
        ) : (
          <p className="bg-cream-2 px-4 py-8 text-center text-[14px] text-ink-3">路线太短，裁掉起终点后不画形状</p>
        )}
        <div className="px-4 py-3">
          <p className="text-[17px] font-black">遛遛 · 和{petName}走过的路</p>
          <p className="text-[14px] font-bold text-ink-2">
            {coarseTime(startedAt)} · 约 {formatDistance(route.distance_m)}
            {landmarks.length > 0 && ` · 经过${landmarks.map((l) => l.name).join('、')}`}
          </p>
        </div>
      </div>
      <h3 className="mt-4 text-[15px] font-black">别人会看到</h3>
      <ul className="mt-1 list-disc pl-5 text-[14px] leading-relaxed text-ink-2">
        <li>署名只有宠物小号「{petName}」，没有你的名字和头像</li>
        <li>公开路段的中间轮廓；起点、终点各裁掉约 {TRIM_M} 米</li>
        <li>时间只写「{coarseTime(startedAt)}」这种粗时段</li>
        <li>不显示小区名，不显示精确位置</li>
      </ul>
      <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl bg-cream px-4 py-3">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-6 shrink-0 accent-[#C9CBF7]" />
        <span className="text-[14px] font-bold leading-relaxed">我看过上面的内容，同意分享这张路线卡</span>
      </label>
      <button type="button" className="btn-primary mt-4 w-full" disabled={!agreed} onClick={() => setDone(true)}>
        分享
      </button>
      {done && (
        <p className="mt-3 text-center text-[14px] font-bold" role="status">
          预览到这里为止：比赛版不接真实分享。
        </p>
      )}
    </Sheet>
  );
}
