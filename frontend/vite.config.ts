/// <reference types="vitest/config" />
import { cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const BACKEND = process.env.LIULIU_BACKEND_URL || 'http://localhost:8787';

/** 公开版是纯静态：把 mock/ 原样复制进产物，页面用相对路径 ./mock/... 读。 */
function copyMock(outDir: string): Plugin {
  return {
    name: 'copy-mock',
    apply: 'build',
    async closeBundle() {
      await cp(`${REPO_ROOT}mock`, `${outDir}/mock`, { recursive: true });
    },
  };
}

/**
 * 两种构建（Q3）：
 * - 默认（本机版）：base /app/，由 backend 托管 frontend/dist；业务接口失败时页面显示失败并支持重试。
 * - --mode public（公开版）：base ./，只读 mock，产物在 dist-public，可放任何静态托管。
 */
export default defineConfig(({ command, mode }) => {
  const isPublic = mode === 'public';
  const outDir = isPublic ? 'dist-public' : 'dist';
  return {
    base: command === 'build' ? (isPublic ? './' : '/app/') : '/',
    plugins: [react(), tailwindcss(), ...(isPublic ? [copyMock(fileURLToPath(new URL(outDir, import.meta.url)))] : [])],
    define: {
      'import.meta.env.VITE_DATA_SOURCE': JSON.stringify(isPublic ? 'mock' : 'api'),
    },
    build: { outDir, emptyOutDir: true, sourcemap: !isPublic },
    server: {
      port: 5173,
      strictPort: true,
      // shared/ 在 frontend/ 外面，开发服务器要放行上一级目录
      fs: { allow: ['..'] },
      proxy: {
        '/api': BACKEND,
        '/_AMapService': BACKEND,
        '/mock': BACKEND,
      },
    },
    test: {
      include: ['src/**/*.test.ts'],
      environment: 'node',
    },
  };
});
