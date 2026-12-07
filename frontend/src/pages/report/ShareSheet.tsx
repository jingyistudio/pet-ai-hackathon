/**
 * 分享纪念地图明信片预览：
 * 突出「卡通点亮地图 + 发光亮紫路线轮廓 + 手绘贴纸 + 宠物头像徽章 + 探索邮戳」核心特色，
 * 同时严格遵守隐私红线：署名只用宠物小号、起终点各裁约 200 米、时间只写粗时段、不显示小区名、分享前显式勾选同意。
 */
import { useState } from 'react';
import { trimEnds } from '../../../../shared/walk/playback.js';
import { Badge, MascotAvatar } from '../../components/bits';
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
  durationMin?: number;
  gainPct?: number;
  unlockedCount?: number;
}

export function ShareSheet({
  open,
  onClose,
  petName,
  route,
  startedAt,
  durationMin,
  gainPct,
  unlockedCount = 0,
}: ShareSheetProps) {
  const [agreed, setAgreed] = useState(false);
  const [done, setDone] = useState(false);
  const trimmed = IS_PUBLIC ? trimEnds(route.path, route.distance_m, TRIM_M) : [];
  const landmarks = IS_PUBLIC ? route.waypoints.filter((w) => !/出发|起点|终点|家/.test(w.name)) : [];

  return (
    <Sheet open={open} title="纪念地图明信片" onClose={onClose}>
      <p className="mb-3 flex items-center gap-2 text-[13px] font-bold text-ink-2">
        <Badge text="模拟" /> 收藏级明信片预览，不会真的发出去。
      </p>

      {/* 拍立得/明信片风格纪念地图卡 */}
      <div className="relative overflow-hidden rounded-[28px] border-2 border-white bg-white p-3 shadow-[0_18px_42px_rgb(75_46_31/0.16)]">
        {/* 点亮地图主角画框 */}
        <div className="relative overflow-hidden rounded-[22px] bg-[#EAF2E2] ring-1 ring-ink/[0.06]">
          {!IS_PUBLIC ? (
            <GeographicMap view="share" routeId={route.id} expectedVersion={route.geometry_version} height={224} trimMeters={TRIM_M} />
          ) : trimmed.length > 1 ? (
            <RouteMap route={{ id: `${route.id}-share`, path: trimmed, waypoints: landmarks, water: route.water }} compact height={224} />
          ) : (
            <p className="bg-cream-2 px-4 py-12 text-center text-[14px] text-ink-3">路线太短，裁掉起终点后不画形状</p>
          )}

          {/* 左上角点亮徽章 */}
          <span className="pointer-events-none absolute left-3 top-3 z-10 inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-[#FFB84D] to-[#F59326] px-3.5 py-1 text-[12px] font-black text-white shadow-[0_6px_14px_rgb(245_147_38/0.35)]">
            ✨ {gainPct && gainPct > 0 ? `新点亮 +${gainPct}%` : '点亮新路段'}
          </span>

          {/* 右上角宠物圆形头像徽章 */}
          <div className="pointer-events-none absolute right-3 top-3 z-10 rounded-full bg-white/90 p-0.5 shadow-[0_6px_18px_rgba(123,92,224,0.28)]">
            <MascotAvatar size={42} className="ring-2 ring-[#7B5CE0]/25" />
          </div>

          {/* 右下角手绘探索邮戳 */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-3 left-3 z-10 -rotate-6 rounded-full border-2 border-dashed border-[#6B4FD3]/60 bg-white/88 px-2.5 py-1 text-[10px] font-black tracking-wider text-[#6B4FD3] backdrop-blur-xs"
          >
            🐾 遛遛 · 良渚探索印章
          </div>
        </div>

        {/* 明信片底部文字与三色徽章 */}
        <div className="mt-3 border-t-2 border-dashed border-[#E8E3D8] px-1 pt-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[18px] font-black leading-tight text-ink">和「{petName}」点亮的新足迹</p>
              <p className="mt-0.5 text-[12px] font-bold text-ink-3">
                {coarseTime(startedAt)}
                {landmarks.length > 0 ? ` · 经过${landmarks.map((l) => l.name).join('、')}` : ' · 公开步道轮廓纪念'}
              </p>
            </div>
            <span className="shrink-0 rounded-full bg-[#F4F0FC] px-2.5 py-1 text-[11px] font-black text-[#6B4FD3]">
              🐾 遛遛
            </span>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <span className="rounded-full bg-[#F4F0FC] px-3 py-1 text-[12px] font-black text-[#5E48B2]">
              🐾 约 {formatDistance(route.distance_m)}
            </span>
            {durationMin !== undefined && (
              <span className="rounded-full bg-[#FFF4DA] px-3 py-1 text-[12px] font-black text-[#9A530B]">
                ⏱️ {durationMin} 分钟
              </span>
            )}
            {unlockedCount > 0 && (
              <span className="rounded-full bg-[#E9F8EE] px-3 py-1 text-[12px] font-black text-[#1F7A3E]">
                🎁 解锁 {unlockedCount} 处点位
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 隐私边界说明（合规保留） */}
      <h3 className="mt-4 text-[14px] font-black text-ink">别人会看到什么？</h3>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[13px] font-bold leading-relaxed text-ink-2">
        <li>署名只有宠物小号「{petName}」，没有你的名字和头像</li>
        <li>公开路段的中间轮廓；起点、终点各裁掉约 {TRIM_M} 米</li>
        <li>时间只写「{coarseTime(startedAt)}」这种粗时段，不显示小区名与精确位置</li>
      </ul>

      <label className="mt-3.5 flex cursor-pointer items-start gap-3 rounded-2xl bg-white px-4 py-3 ring-1 ring-ink/[0.06]">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#7B5CE0]" />
        <span className="text-[13px] font-extrabold leading-relaxed text-ink">我看过上面的内容，同意分享这张纪念地图明信片</span>
      </label>

      <button type="button" className="btn-primary mt-3.5 w-full" disabled={!agreed} onClick={() => setDone(true)}>
        ✨ 分享明信片
      </button>
      {done && (
        <p className="mt-2.5 text-center text-[13px] font-bold text-ink-2" role="status">
          预览到这里为止：比赛版不接真实分享。
        </p>
      )}
    </Sheet>
  );
}
