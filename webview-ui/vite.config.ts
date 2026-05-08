/**
 * vite.config.ts — Webview UI Build Configuration
 *
 * WHY Vite over Create React App / webpack?
 * ─────────────────────────────────────────
 * Vite is 10-20x faster in dev mode (ESM-based HMR vs webpack's full bundle).
 * For production builds, it uses Rollup which produces smaller, tree-shaken
 * bundles than webpack's defaults. This matters because the webview script
 * must be served over VS Code's internal protocol — smaller = faster load.
 *
 * Output location:
 * ─────────────────
 * We output to ../../dist/webview-ui (relative to this file, which is in
 * webview-ui/). This places the compiled bundle inside the extension's dist/
 * directory, exactly where BurstTestPanel.buildHtml() expects to find it.
 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  // Tell Vite the project root is this directory (where index.html lives)
  root: __dirname,
  build: {
    outDir: path.resolve(__dirname, '../dist/webview-ui'),
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'index.html'),
      output: {
        // Use predictable filenames (no content hashes) so BurstTestPanel
        // can reference them by static path (index.js, index.css).
        entryFileNames: 'index.js',
        assetFileNames: 'index.[ext]'
      }
    }
  },
  define: {
    // VS Code webview environment: no `process` global
    'process.env.NODE_ENV': JSON.stringify('production')
  }
});