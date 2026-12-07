/** 哈希路由（Q2）：#/today 这种，后端不用做单页回退，公开版放哪个静态托管都能用。 */
import { useEffect, useState } from 'react';

export type Route =
  | { name: 'start' }
  | { name: 'profile' }
  | { name: 'quiz' }
  | { name: 'persona' }
  | { name: 'today' }
  | { name: 'map' }
  | { name: 'board' }
  | { name: 'visit' }
  | { name: 'merchant' }
  | { name: 'walk'; routeId: string }
  | { name: 'report'; walkId: string }
  | { name: 'trips' }
  | { name: 'me' }
  | { name: 'about' };

const SIMPLE = ['start', 'profile', 'quiz', 'persona', 'today', 'map', 'board', 'visit', 'merchant', 'trips', 'me', 'about'] as const;
const ID = /^[A-Za-z0-9_]{1,64}$/;

export function parseHash(hash: string): Route | null {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [head, id, ...rest] = parts;
  if (rest.length) return null;
  if (!head) return { name: 'today' };
  if ((SIMPLE as readonly string[]).includes(head) && !id) return { name: head } as Route;
  if (head === 'walk' && id && ID.test(id)) return { name: 'walk', routeId: id };
  if (head === 'report' && id && ID.test(id)) return { name: 'report', walkId: id };
  return null;
}

export function hrefOf(route: Route): string {
  if (route.name === 'walk') return `#/walk/${route.routeId}`;
  if (route.name === 'report') return `#/report/${route.walkId}`;
  return `#/${route.name}`;
}

export function navigate(route: Route): void {
  window.location.hash = hrefOf(route);
}

export function useRoute(): Route | null {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
