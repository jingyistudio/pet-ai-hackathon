/**
 * 风格化 SVG 路线图（Q9）：没有高德 key 时的地图档，也给战报缩略图用。
 * 背景街区是装饰，不代表真实地物；path_source 为 sketch 时由页面写「路线形状为示意」。
 */
import { useId, useMemo } from 'react';
import { pathUntil, pointAtFraction } from '../../../shared/walk/playback.js';
import type { LngLat, RouteDetail } from '../lib/types';
import { mascotUrl } from './bits';
import { ExplorationVeil } from './ExplorationVeil';
import { FlagSticker, MapBase } from './MapArt';
import { IS_PUBLIC } from '../lib/services';
import { GeographicMap } from './GeographicMap';

interface RouteMapProps {
  route: Pick<RouteDetail, 'id' | 'path' | 'waypoints' | 'water' | 'geometry_version'>;
  /** 已走比例 0–1；不传就是静态图 */
  progress?: number;
  /** 事件卡位置（0–1）和是否已出现 */
  markers?: ReadonlyArray<{ id: string; at: number; seen: boolean; highlight?: boolean }>;
  width?: number;
  height?: number;
  compact?: boolean;
  /** 填满父容器高度（用于全屏遛狗页） */
  fill?: boolean;
}

type XY = [number, number];

/** 经纬度投到画布：按纬度修正经度比例，保持形状不变形，四周留白。 */
export function makeProjection(points: LngLat[], w: number, h: number, pad: number) {
  const lngs = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...lngs), Math.max(...lngs), Math.min(...lats), Math.max(...lats)];
  const k = Math.cos(((minY + maxY) / 2) * (Math.PI / 180));
  const spanX = Math.max((maxX - minX) * k, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const s = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const ox = (w - spanX * s) / 2;
  const oy = (h - spanY * s) / 2;
  return (p: LngLat): XY => [ox + (p[0] - minX) * k * s, h - (oy + (p[1] - minY) * s)];
}

export const toD = (pts: XY[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');

export function RouteMap(props: RouteMapProps) {
  if (IS_PUBLIC) return <IllustratedRoute {...props} />;
  return <GeographicMap view={props.progress === undefined ? 'detail' : 'walk'} routeId={props.route.id} expectedVersion={props.route.geometry_version} height={props.fill ? undefined : (props.height ?? 300)} progress={props.progress} />;
}

function IllustratedRoute({ route, progress, markers = [], width = 350, height = 300, compact = false, fill = false }: RouteMapProps) {
  const uid = useId().replace(/:/g, '');
  const project = useMemo(
    () => makeProjection([...route.path, ...route.waypoints.map((w): LngLat => [w.lng, w.lat])], width, height, compact ? 22 : 40),
    [route, width, height, compact],
  );
  const full = useMemo(() => route.path.map(project), [route.path, project]);
  const walked = progress === undefined ? null : pathUntil(route.path, progress).map(project);
  const dog = progress === undefined ? null : project(pointAtFraction(route.path, progress));
  const start = full[0];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={fill ? 'xMidYMid slice' : undefined} className={fill ? 'block h-full w-full' : 'block h-auto w-full'} role="img" aria-label="路线示意图">
      <defs>
        <clipPath id={`dog-${uid}`}>
          <circle r="17" cx="0" cy="0" />
        </clipPath>
      </defs>
      <MapBase seed={route.id} width={width} height={height} />
      {walked && <ExplorationVeil width={width} height={height} corridors={[toD(walked)]} />}
      <path d={toD(full)} fill="none" stroke="#FAF7F2" strokeWidth={compact ? 9 : 14} strokeLinecap="round" strokeLinejoin="round" />
      <path
        d={toD(full)}
        fill="none"
        stroke="#8A6F5C"
        strokeWidth={compact ? 4 : 5}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={walked ? '2 9' : undefined}
        opacity={walked ? 0.8 : 1}
      />
      {walked && walked.length > 1 && (
        <>
          <path d={toD(walked)} fill="none" stroke="#dcd0f4" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" opacity="0.75" />
          <path d={toD(walked)} fill="none" stroke="#7554bb" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {!compact &&
        route.waypoints.map((w) => {
          const [x, y] = project([w.lng, w.lat]);
          return (
            <g key={`l-${w.name}`} transform={`translate(${x} ${y})`}>
              <text y="-12" textAnchor="middle" fontSize="12" fontWeight="800" fill="#6B4430" stroke="#F5F1EA" strokeWidth="3" paintOrder="stroke">
                {w.name}
              </text>
            </g>
          );
        })}
      {markers.map((m) => {
        const [x, y] = project(pointAtFraction(route.path, m.at));
        return (
          <circle key={m.id} cx={x} cy={y} r={m.highlight ? 9 : 6} fill={m.seen ? '#C9CBF7' : '#FAF7F2'} stroke="#4B2E1F" strokeWidth="2.5" />
        );
      })}
      <circle cx={start[0]} cy={start[1]} r={compact ? 5 : 7} fill="#6F7448" stroke="#FAF7F2" strokeWidth="3" />
      {!compact && <FlagSticker x={start[0]} y={start[1]} />}
      {dog && (
        <g transform={`translate(${dog[0]} ${dog[1]})`}>
          <circle r="21" fill="#FAF7F2" />
          <g clipPath={`url(#dog-${uid})`}>
            <image href={mascotUrl} x="-32" y="-26" width="64" height="86" preserveAspectRatio="xMidYMin slice" />
          </g>
          <circle r="18" fill="none" stroke="#4B2E1F" strokeWidth="2" />
        </g>
      )}
    </svg>
  );
}
