import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execFileSync } from 'node:child_process';

const sourceRevision = () => {
  const configured = String(process.env.VITE_SOURCE_REVISION ?? '').trim().toLowerCase();
  if (/^[0-9a-f]{40}$/.test(configured)) return configured;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().toLowerCase();
  } catch {
    return 'unknown';
  }
};

export default defineConfig({
  root: 'renderer',
  base: '/',
  plugins: [react()],
  build: {
    outDir: '../dist/renderer',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    // Stream's browser client is published as one pre-bundled module. Keep the
    // warning threshold tight around that reviewed vendor chunk while splitting
    // every independently addressable runtime below it.
    chunkSizeWarningLimit: 550,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'stream-client', test: /node_modules[\\/]@stream-io[\\/]video-client[\\/]/ },
            { name: 'stream-bindings', test: /node_modules[\\/]@stream-io[\\/]video-(?:react-bindings|filters-web)[\\/]/ },
            { name: 'stream-react', test: /node_modules[\\/]@stream-io[\\/]video-react-sdk[\\/]/ },
            { name: 'react-runtime', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
  define: {
    'import.meta.env.VITE_SOURCE_REVISION': JSON.stringify(sourceRevision()),
    'import.meta.env.VITE_BUILD_IDENTIFIER': JSON.stringify(
      process.env.VITE_BUILD_IDENTIFIER ?? 'local',
    ),
  },
});
