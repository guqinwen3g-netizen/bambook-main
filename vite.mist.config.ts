import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vite';
import referenceConfig from './dev-ui-preview/mist-atelier/app/vite.config';
import { mistDevelopmentProxy } from './scripts/mist-dev-target.mjs';
import { walkNoDialogsPlugin } from './scripts/walk-no-dialogs';

const worktreeHash = createHash('sha256').update(path.dirname(fileURLToPath(import.meta.url))).digest('hex').slice(0, 10);

// Both Mist ports run the same approved frontend source. Business adapters attach here.
export default defineConfig(
  mergeConfig(referenceConfig, {
    plugins: [walkNoDialogsPlugin()],
    // The runtime CLI must use the same auth/data proxy as the daily dev runner.
    define: {
      'import.meta.env.VITE_MIST_REFERENCE': JSON.stringify('false'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api'),
    },
    cacheDir: `/tmp/bambook-mist-runtime-cache-${worktreeHash}`,
    server: {
      port: 3001,
      host: '127.0.0.1',
      strictPort: true,
      // Production builds must not reload an in-progress local business form.
      watch: { ignored: ['**/dist/**', '**/dist-*/**', '**/out/**', '**/.git/**'] },
      proxy: mistDevelopmentProxy(),
    },
    preview: { port: 4174, host: '127.0.0.1', strictPort: true },
    // 依赖预扫描跳过构建产物（out/ 是旧 Electron 打包结果），避免启动时报不存在的依赖。
    optimizeDeps: { entries: ['**/*.html', '!**/node_modules/**', '!out/**', '!dist/**', '!dist-*/**'] },
  }),
);
