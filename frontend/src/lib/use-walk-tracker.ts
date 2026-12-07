/**
 * 定位记录散步：用户在散步页单独同意后才调用浏览器定位（watchPosition）。
 * 点只放在内存和本机记录里，不发给后端，也不给别人看。需要 HTTPS 或 localhost。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { emptyTrack, pathLength, pushFix, simplifyTrack, type Fix, type TrackState } from '../../../shared/walk/track.js';
import type { LngLat } from './types';

export type TrackStatus = 'idle' | 'starting' | 'tracking' | 'paused' | 'denied' | 'unavailable' | 'insecure';

export interface FinishedTrack {
  track: LngLat[];
  distanceM: number;
  durationMin: number;
  startedAt: number;
}

const ll = (f: Fix): LngLat => [f.lng, f.lat];

export function useWalkTracker() {
  const [status, setStatus] = useState<TrackStatus>('idle');
  const [track, setTrack] = useState<TrackState>(emptyTrack);
  const points = track.points;
  const [live, setLive] = useState<LngLat>();
  const [accuracy, setAccuracy] = useState<number>();
  const [elapsedMs, setElapsedMs] = useState(0);
  const watchId = useRef<number | null>(null);
  const paused = useRef(false);
  const startedAt = useRef(0);
  const pausedTotal = useRef(0);
  const pausedSince = useRef(0);

  const clear = useCallback(() => {
    if (watchId.current !== null) navigator.geolocation?.clearWatch(watchId.current);
    watchId.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  useEffect(() => {
    if (status !== 'tracking' && status !== 'starting') return;
    const timer = window.setInterval(() => {
      if (!paused.current && startedAt.current) setElapsedMs(Date.now() - startedAt.current - pausedTotal.current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  const start = useCallback(() => {
    if (typeof window !== 'undefined' && !window.isSecureContext) { setStatus('insecure'); return; }
    if (!('geolocation' in navigator)) { setStatus('unavailable'); return; }
    clear();
    setTrack(emptyTrack());
    setElapsedMs(0);
    paused.current = false;
    pausedTotal.current = 0;
    startedAt.current = Date.now();
    setStatus('starting');
    watchId.current = navigator.geolocation.watchPosition(
      (pos) => {
        const fix: Fix = { lng: pos.coords.longitude, lat: pos.coords.latitude, t: pos.timestamp || Date.now(), acc: pos.coords.accuracy };
        setLive([fix.lng, fix.lat]);
        setAccuracy(fix.acc);
        if (paused.current) return;
        setTrack((prev) => pushFix(prev, fix));
        setStatus((s) => (s === 'starting' ? 'tracking' : s));
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) { clear(); setStatus('denied'); }
        else if (err.code === err.POSITION_UNAVAILABLE) setStatus((s) => (s === 'starting' ? 'unavailable' : s));
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
    );
  }, [clear]);

  const togglePause = useCallback(() => {
    if (paused.current) {
      paused.current = false;
      pausedTotal.current += Date.now() - pausedSince.current;
      setStatus('tracking');
    } else {
      paused.current = true;
      pausedSince.current = Date.now();
      setStatus('paused');
    }
  }, []);

  /** 停止定位，返回精简后的轨迹；点不够时返回 null */
  const finish = useCallback((): FinishedTrack | null => {
    clear();
    if (paused.current) pausedTotal.current += Date.now() - pausedSince.current;
    const raw = points.map(ll);
    const minutes = Math.max(1, Math.round((Date.now() - startedAt.current - pausedTotal.current) / 60000));
    setStatus('idle');
    setLive(undefined);
    if (raw.length < 2) return null;
    return { track: simplifyTrack(raw), distanceM: Math.round(pathLength(raw)), durationMin: minutes, startedAt: startedAt.current };
  }, [clear, points]);

  const cancel = useCallback(() => {
    clear();
    setStatus('idle');
    setTrack(emptyTrack());
    setLive(undefined);
  }, [clear]);

  const path = points.map(ll);
  return { status, path, live, accuracy, elapsedMs, skipped: track.skipped, distanceM: pathLength(path), start, togglePause, finish, cancel };
}
