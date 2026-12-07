/**
 * 平台、接口、记忆仓库的单例。页面只通过这里拿数据，业务逻辑都在 shared/。
 * 本机版请求同源接口并报告失败。静态演示版使用显式标注的示例。
 */
import { createApiClient } from '../../../shared/api/client.js';
import { createWalkAgentApi } from '../../../shared/api/walk-agent.js';
import { createMemoryRepo } from '../../../shared/memory/repo.js';
import { createH5Platform } from '../../../shared/platform/h5.js';
import { recordCall } from './trace-store';

export type DataMode = 'api' | 'mock';

export const DATA_MODE: DataMode = import.meta.env.VITE_DATA_SOURCE === 'mock' ? 'mock' : 'api';
export const IS_PUBLIC = DATA_MODE === 'mock';

export const platform = createH5Platform();

export const client = createApiClient({ request: platform.request, headers: { 'x-demo-user': 'demo' } });

export const api = createWalkAgentApi({
  client,
  mode: DATA_MODE,
  allowMockFallback: false,
  mockBase: IS_PUBLIC ? './mock' : '/mock',
  onCall: recordCall,
});

export const repo = createMemoryRepo(platform.storage);
