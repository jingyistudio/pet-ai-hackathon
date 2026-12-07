import type { LngLat } from './types';

/** Both points are independently checked public walking endpoints in the AMap coordinate system. */
export interface AmapWalkEndpoints {
  origin: LngLat;
  destination: LngLat;
}

export interface AmapWalkingSdk {
  plugin(name: string, ready: () => void): void;
  Walking: new () => {
    search(origin: LngLat, destination: LngLat, done: (status: string, result: unknown) => void): void;
  };
}

interface AmapWalk {
  path: LngLat[];
  distanceM: number;
  durationS: number;
}

function asCoordinate(value: unknown): LngLat | undefined {
  if (!Array.isArray(value) || value.length !== 2) return;
  const [lng, lat] = value;
  if (typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng) <= 180 &&
      typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= 90) return [lng, lat];
}

function readWalk(value: unknown): AmapWalk | undefined {
  if (!value || typeof value !== 'object' || !('routes' in value) || !Array.isArray(value.routes)) return;
  const route = value.routes[0];
  if (!route || !Number.isFinite(route.distance) || route.distance <= 0 ||
      !Number.isFinite(route.time) || route.time < 0 || !Array.isArray(route.steps)) return;
  const path: LngLat[] = [];
  for (const step of route.steps) {
    if (!step || !Array.isArray(step.path) || !step.path.length) return;
    for (const position of step.path) {
      const coord = position && typeof position.getLng === 'function' && typeof position.getLat === 'function'
        ? asCoordinate([position.getLng(), position.getLat()]) : undefined;
      if (!coord) return;
      const last = path.at(-1);
      if (!last || coord[0] !== last[0] || coord[1] !== last[1]) path.push(coord);
    }
  }
  if (path.length >= 2) return { path, distanceM: route.distance, durationS: route.time };
}

// Query with the JS SDK so the result can be rendered on that same AMap instance.
// The calling component owns rendering and discards the plan when the map closes.
export function requestAmapWalk(sdk: AmapWalkingSdk, endpoints: AmapWalkEndpoints, signal?: AbortSignal): Promise<AmapWalk> {
  return new Promise((resolve, reject) => {
    if (!asCoordinate(endpoints.origin) || !asCoordinate(endpoints.destination) ||
        endpoints.origin.every((n, index) => n === endpoints.destination[index])) {
      reject(new Error('步行起终点需要核实'));
      return;
    }
    let finished = false;
    function finish(result: AmapWalk | Error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (result instanceof Error) reject(result);
      else resolve(result);
    }
    const abort = () => finish(new DOMException('地图已关闭', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('高德步行规划超时')), 12_000);
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    const unavailable = () => finish(new Error('暂未取得高德步行路线'));
    function onResult(status: string, response: unknown) {
      if (finished) return;
      if (status !== 'complete') { unavailable(); return; }
      try {
        const walk = readWalk(response);
        if (walk) finish(walk);
        else unavailable();
      } catch { unavailable(); }
    }
    function search() {
      if (finished) return;
      try {
        new sdk.Walking().search(endpoints.origin, endpoints.destination, onResult);
      } catch { unavailable(); }
    }
    try {
      sdk.plugin('AMap.Walking', search);
    } catch { unavailable(); }
  });
}
