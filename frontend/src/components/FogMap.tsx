import { useId, useLayoutEffect, useRef, useState } from 'react';
import { pointAtFraction } from '../../../shared/walk/playback.js';
import dogAvatar from '../assets/design/dog-short.webp';
import type { LngLat, RouteDetail } from '../lib/types';
import { BowlSticker, ChestSticker, CupSticker, FlagSticker, MapBase, Pill } from './MapArt';
import { makeProjection, toD } from './RouteMap';
import { IS_PUBLIC } from '../lib/services';
import { GeographicMap } from './GeographicMap';

interface FogMapProps {
  routes: ReadonlyArray<RouteDetail>;
  litIds: ReadonlySet<string>;
  focusId?: string;
  mode: 'focus' | 'all';
  samples?: boolean;
  width?: number;
  height?: number;
  label?: string;
}

type Point = [number, number];
const landmarks = (route: Pick<RouteDetail, 'waypoints'>) =>
  route.waypoints.filter((point) => !/出发|起点|终点|入口|家/.test(point.name));

export function fogTaskCount(route: Pick<RouteDetail, 'waypoints'> | undefined, samples = false) {
  return route ? landmarks(route).length + (samples ? 2 : 0) : 0;
}

// Keep the two illustrative tasks out of the way of real route geometry and its labels.
function samplePosition(candidates: Point[], occupied: Point[]): Point {
  const clearance = ([x, y]: Point) => Math.min(...occupied.map(([px, py]) =>
    Math.hypot((x - px) / 90, (y - py) / 68)));
  return candidates.reduce((best, next) => clearance(best) >= 1 || clearance(best) >= clearance(next) ? best : next);
}

export function FogMap(props: FogMapProps) {
  if (IS_PUBLIC) return <IllustratedFogMap {...props} />;
  return <GeographicMap routeId={props.focusId} expectedVersion={props.routes.find(r => r.id === props.focusId)?.geometry_version}
    litIds={props.litIds} view={props.mode === 'all' ? 'overview' : props.samples ? 'today' : 'report'} />;
}

function IllustratedFogMap({ routes, litIds, focusId, mode, samples = false, width: initialWidth = 390, height: initialHeight = 520, label }: FogMapProps) {
  const uid = useId().replace(/:/g, '');
  const svg = useRef<SVGSVGElement>(null);
  const [{ width, height }, setSize] = useState({ width: initialWidth, height: initialHeight });
  useLayoutEffect(() => {
    if (!svg.current) return;
    const node = svg.current;
    const update = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      if (width && height) setSize((old) => old.width === width && old.height === height ? old : { width, height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const focus = routes.find((r) => r.id === focusId && r.path.length);
  const shown = mode === 'focus' && focus ? [focus] : routes.filter((r) => r.path.length);
  const points = shown.flatMap((r) => [...r.path, ...r.waypoints.map((w): LngLat => [w.lng, w.lat])]);
  const padding = Math.min(mode === 'focus' ? 58 : 43, Math.min(width, height) * 0.19);
  const project = makeProjection(points, width, height, padding);
  const clear = shown.filter((r) => litIds.has(r.id) || r.id === focusId);
  const dog = focus && mode === 'focus' ? project(pointAtFraction(focus.path, 0.62)) : null;
  const flag = focus && mode === 'focus' ? project(focus.path[0]) : null;
  const pins = shown.flatMap((r) => landmarks(r).map((w) => ({
    key: r.id + w.name, name: w.name.replace(/（示意）/g, ''), lit: litIds.has(r.id), pos: project([w.lng, w.lat]),
  })));
  const occupied = pins.map((pin) => pin.pos);
  if (flag) occupied.push(flag);
  if (dog) occupied.push(dog);
  const cup = samplePosition([[width * 0.79, height * 0.29], [width * 0.77, height * 0.18], [width * 0.78, height * 0.59]], occupied);
  const chest = samplePosition([[width * 0.20, height * 0.64], [width * 0.21, height * 0.27], [width * 0.50, height * 0.69]], [...occupied, cup]);

  return (
    <svg ref={svg} viewBox={`0 0 ${width} ${height}`} className="block h-full w-full" role="img" aria-label={label ?? '路线地图（示意）'}>
      <defs>
        <filter id={`fogblur-${uid}`}><feGaussianBlur stdDeviation="13" /></filter>
        <mask id={`fog-${uid}`}>
          <rect width={width} height={height} fill="white" />
          <g filter={`url(#fogblur-${uid})`}>
            {clear.map((r) => <path key={r.id} d={toD(r.path.map(project))} fill="none" stroke="black" strokeWidth="102" strokeLinecap="round" strokeLinejoin="round" />)}
          </g>
        </mask>
        <clipPath id={`dog-${uid}`}><circle r="20" /></clipPath>
      </defs>
      <MapBase width={width} height={height} />
      <rect width={width} height={height} fill="#F7F9F4" opacity="0.58" mask={`url(#fog-${uid})`} />

      {shown.map((r) => {
        const d = toD(r.path.map(project));
        const featured = r.id === focusId;
        const lit = litIds.has(r.id);
        const dash = lit || (featured && mode === 'focus') ? undefined : featured ? '7 7' : '2 7';
        return <g key={r.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
          {(featured || lit) && <path d={d} stroke="#FFFFFF" strokeWidth={mode === 'focus' ? 11.5 : 8} />}
          <path d={d} stroke={featured || lit ? '#7B5CE0' : '#9D8C7D'} strokeWidth={mode === 'focus' ? 6 : featured || lit ? 4.2 : 3} strokeDasharray={dash} />
        </g>;
      })}

      {pins.map(({ key, name, lit, pos: [x, y] }) => {
        const status = lit ? '水碗 · 已解锁' : '水碗 · 待探索';
        const sticker = mode === 'focus' || lit;
        return <g key={key}>
          <title>{name} · {status}</title>
          {sticker ? <BowlSticker x={x} y={y} /> : <circle cx={x} cy={y} r="5" fill="#FBF9F4" stroke="#79695C" strokeWidth="2" />}
          <Pill x={x} y={y + (sticker ? 22 : 9)} text={mode === 'focus' ? status : name} tone={lit ? 'unlocked' : 'white'} maxWidth={width} />
        </g>;
      })}

      {samples && focus && <>
        <CupSticker x={cup[0]} y={cup[1]} />
        <Pill x={cup[0]} y={cup[1] + 23} text="咖啡馆 · 待探索" maxWidth={width} />
        <ChestSticker x={chest[0]} y={chest[1]} />
        <Pill x={chest[0]} y={chest[1] + 23} text="宝箱 · 待探索" maxWidth={width} />
      </>}
      {flag && <g>
        <FlagSticker x={flag[0]} y={flag[1]} />
        <Pill x={flag[0]} y={flag[1] + 5} text="出发" tone="violet" maxWidth={width} />
      </g>}
      {dog && <g transform={`translate(${dog[0]} ${dog[1]})`} className="map-sticker">
        <circle r="29" fill="#7B5CE0" opacity="0.2" />
        <circle r="24" fill="white" />
        <g clipPath={`url(#dog-${uid})`}>
          <circle r="20" fill="#F5E8D9" />
          <image href={dogAvatar} x="-25" y="-18" width="50" height="67" />
        </g>
      </g>}
    </svg>
  );
}
