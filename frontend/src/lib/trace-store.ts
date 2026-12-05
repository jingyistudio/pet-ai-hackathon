/** 幕后面板的数据：每个接口调用记一条，面板按步骤取最近一次。 */
import { useSyncExternalStore } from 'react';
import type { CallRecord } from '../../../shared/api/walk-agent.js';
import type { CallInfo, StepKey } from './backstage';

type Listener = () => void;

let calls: ReadonlyArray<CallInfo> = [];
const listeners = new Set<Listener>();

export function stepOf(record: Pick<CallRecord, 'endpoint' | 'request'>): StepKey {
  if (record.endpoint === 'say') {
    const moment = (record.request as { moment?: string } | undefined)?.moment;
    return moment === 'departure' || moment === 'after' ? moment : 'outbound';
  }
  return record.endpoint;
}

export function recordCall(record: CallRecord): void {
  const info: CallInfo = { step: stepOf(record), origin: record.origin, fallbackReason: record.fallback_reason, ms: record.ms, data: record.data };
  calls = [...calls.filter((c) => c.step !== info.step), info];
  listeners.forEach((l) => l());
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCalls(): ReadonlyArray<CallInfo> {
  return useSyncExternalStore(subscribe, () => calls);
}
