/** 在线路线来自同源目录，离线演示使用随包的四条示意路线。 */
import { useEffect, useState } from 'react';
import { ROUTE_IDS } from './lit';
import { parseRoute } from './parse';
import { api, client, IS_PUBLIC } from './services';
import type { RouteDetail } from './types';

let cache: Promise<RouteDetail[]> | null = null;

function loadAll(): Promise<RouteDetail[]> {
  const load = async () => {
    if (IS_PUBLIC) return Promise.all(ROUTE_IDS.map((id) => api.route(id).then((r) => parseRoute(r.data))));
    const payload = await client.get('/api/routes');
    if (!payload || typeof payload !== 'object' || !('items' in payload) || !Array.isArray(payload.items)) {
      throw new Error('路线目录格式异常');
    }
    return payload.items.map(parseRoute);
  };
  cache ??= load().catch((err) => {
    cache = null;
    throw err;
  });
  return cache;
}

export function useAllRoutes() {
  const [routes, setRoutes] = useState<RouteDetail[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    loadAll()
      .then((r) => alive && setRoutes(r))
      .catch((err) => {
        console.error('[map] 路线取不到', err);
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);
  const retry = () => {
    cache = null;
    setError(false);
    setRoutes(null);
    setAttempt((n) => n + 1);
  };
  return { routes, error, retry };
}
