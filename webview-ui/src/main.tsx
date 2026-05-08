/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * App.tsx — Root React component for the DevSurge webview
 *
 * Architecture within the webview:
 * ─────────────────────────────────
 * App
 * ├── useVsCodeBridge()      — custom hook: wraps postMessage + onMessage
 * ├── ConfigForm             — URL, method, headers, load params, auth
 * ├── ProfilePanel           — saved profiles list (load/save/delete)
 * ├── RunControls            — start/stop buttons, run status
 * └── MetricsDashboard       — live Chart.js charts (rendered only during/after run)
 *     ├── RpsChart           — current & avg RPS over time (line chart)
 *     ├── LatencyChart       — P50/P95/P99 over time (line chart)
 *     ├── StatusCodeChart    — status code distribution (doughnut)
 *     └── SummaryCards       — total requests, errors, throughput (stat cards)
 *
 * State management strategy:
 * ───────────────────────────
 * We use React's built-in useState/useReducer — no Redux or Zustand.
 * Rationale: the state tree is shallow (config + currentStats + profiles).
 * Adding a state management library would double the bundle size and add
 * complexity for no gain. If the dashboard grows complex, Zustand is the
 * preferred choice (minimal API, no boilerplate).
 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './components/App';
import './index.css';

/**
 * Mount the React app into the #root div injected by BurstTestPanel.buildHtml().
 * React 18's createRoot enables concurrent features (automatic batching,
 * Suspense, transitions) which we'll use for the live chart updates.
 */
const root = document.getElementById('root');
if (!root) {
  throw new Error(
    '#root element not found — check BurstTestPanel.buildHtml() for missing <div id="root">'
  );
}

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
