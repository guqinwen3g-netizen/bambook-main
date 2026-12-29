import path from 'node:path';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { mistVersionPlugin } from '../../../scripts/mist-version';
import { mobileIconsPlugin } from '../../../scripts/mobile-icons';
import { manualSitePlugin } from '../../../scripts/manual-site';

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appRoot, '../../..');
const worktreeHash = createHash('sha256').update(repoRoot).digest('hex').slice(0, 10);
// Managed worktrees share installed dependencies via a symlink. Allow only the
// real dependency directory as well as this checkout, not the whole parent repo.
const dependencyRoot = realpathSync(path.join(repoRoot, 'node_modules'));
/**
 * Mist Atelier 参考应用（独立构建，不影响主应用）。
 *   开发：npx vite --config dev-ui-preview/mist-atelier/app/vite.config.ts   → http://localhost:3130
 *   构建：npx vite build --config dev-ui-preview/mist-atelier/app/vite.config.ts
 */
export default defineConfig({
  define: { 'import.meta.env.VITE_MIST_REFERENCE': JSON.stringify('true') },
  root: appRoot,
  publicDir: path.join(repoRoot, 'public'),
  plugins: [react(), mistVersionPlugin(repoRoot), mobileIconsPlugin(repoRoot), manualSitePlugin(repoRoot)],
  resolve: { alias: { '@': repoRoot } },
  cacheDir: `/tmp/bambook-mist-vite-cache-${worktreeHash}`,
  server: {
    port: 3130, host: '127.0.0.1', fs: { allow: [repoRoot, dependencyRoot] },
    proxy: {
      '/api/mist': { target: 'http://127.0.0.1:8082', changeOrigin: true },
      '/api': { target: 'http://127.0.0.1:8082', changeOrigin: true },
    },
    // Native file events are unavailable to this desktop execution environment.
    watch: { usePolling: true, interval: 250 },
  },
  build: {
    outDir: `/tmp/bambook-mist-build-${worktreeHash}`,
    emptyOutDir: true,
    assetsInlineLimit: 100000000,
    cssCodeSplit: false,
    ...(process.env.MIST_SINGLE_FILE === '1' ? { rollupOptions: { output: { inlineDynamicImports: true } } } : {}),
  },
});
