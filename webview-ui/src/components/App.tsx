/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

import React, { useCallback, useReducer } from 'react';
import { useVsCodeBridge } from '../hooks/useVsCodeBridge';
import { ConfigForm } from './ConfigForm';
import { MetricsDashboard } from './MetricsDashboard';
import type {
  BurstTestConfig,
  ExtensionToWebviewMessage,
  RunStats,
  SavedProfile
} from '../../../src/types';

// ── State ──────────────────────────────────────────────────────────────────────

interface AppState {
  config: Partial<BurstTestConfig>;
  currentRunId: string | null;
  isRunning: boolean;
  stats: RunStats | null;
  finalStats: RunStats | null;
  profiles: SavedProfile[];
  errorMessage: string | null;
}

const initialState: AppState = {
  config: {
    method: 'GET',
    headers: [],
    auth: { type: 'none' },
    concurrency: 10,
    durationSeconds: 30,
    totalRequests: 0,
    targetRps: 50,
    timeoutMs: 10000,
    retryCount: 0,
    retryDelayMs: 500,
    followRedirects: true,
    insecure: false,
    rampUpSeconds: 0
  },
  currentRunId: null,
  isRunning: false,
  stats: null,
  finalStats: null,
  profiles: [],
  errorMessage: null
};

// ── Reducer ────────────────────────────────────────────────────────────────────

type AppAction =
  | { type: 'SET_CONFIG'; config: Partial<BurstTestConfig> }
  | { type: 'RUN_STARTED'; runId: string; config: BurstTestConfig }
  | { type: 'STATS_UPDATE'; stats: RunStats }
  | { type: 'RUN_COMPLETED'; finalStats: RunStats }
  | { type: 'RUN_ERROR'; message: string }
  | { type: 'PROFILES_LOADED'; profiles: SavedProfile[] }
  | { type: 'CLEAR_ERROR' }
  | { type: 'STOP_REQUESTED' };

function reducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SET_CONFIG':
      return { ...state, config: { ...state.config, ...action.config } };
    case 'RUN_STARTED':
      return { ...state, currentRunId: action.runId, isRunning: true, stats: null, finalStats: null, errorMessage: null };
    case 'STATS_UPDATE':
      return { ...state, stats: action.stats };
    case 'RUN_COMPLETED':
      return { ...state, isRunning: false, currentRunId: null, finalStats: action.finalStats, stats: action.finalStats };
    case 'RUN_ERROR':
      return { ...state, isRunning: false, currentRunId: null, errorMessage: action.message };
    case 'PROFILES_LOADED':
      return { ...state, profiles: action.profiles };
    case 'CLEAR_ERROR':
      return { ...state, errorMessage: null };
    case 'STOP_REQUESTED':
      return { ...state, isRunning: false, currentRunId: null };
    default:
      return state;
  }
}

// ── Component ──────────────────────────────────────────────────────────────────

export function App(): React.ReactElement {
  const [state, dispatch] = useReducer(reducer, initialState);

  const onMessage = useCallback((msg: ExtensionToWebviewMessage) => {
    switch (msg.type) {
      case 'runStarted':
        dispatch({ type: 'RUN_STARTED', runId: msg.runId, config: msg.config });
        break;
      case 'statsUpdate':
        dispatch({ type: 'STATS_UPDATE', stats: msg.stats });
        break;
      case 'runCompleted':
        dispatch({ type: 'RUN_COMPLETED', finalStats: msg.finalStats });
        break;
      case 'runError':
        dispatch({ type: 'RUN_ERROR', message: msg.message });
        break;
      case 'profilesLoaded':
        dispatch({ type: 'PROFILES_LOADED', profiles: msg.profiles });
        break;
      case 'configLoaded':
        dispatch({ type: 'SET_CONFIG', config: msg.config });
        break;
    }
  }, []);

  const { postMessage } = useVsCodeBridge(onMessage);

  const handleStartRun = useCallback((config: BurstTestConfig) => {
    dispatch({ type: 'SET_CONFIG', config });
    postMessage({ type: 'startRun', config });
  }, [postMessage]);

  const handleStopRun = useCallback(() => {
    postMessage({ type: 'stopRun', runId: state.currentRunId ?? '' });
    dispatch({ type: 'STOP_REQUESTED' });
  }, [postMessage, state.currentRunId]);

  const handleSaveProfile = useCallback((name: string) => {
    const config = state.config as BurstTestConfig;
    postMessage({
      type: 'saveProfile',
      profile: { name, config, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    });
  }, [postMessage, state.config]);

  const handleLoadProfile = useCallback((name: string) => {
    postMessage({ type: 'loadProfile', name });
  }, [postMessage]);

  const handleDeleteProfile = useCallback((name: string) => {
    postMessage({ type: 'deleteProfile', name });
  }, [postMessage]);

  React.useEffect(() => {
    postMessage({ type: 'requestProfiles' });
  }, [postMessage]);

  const showDashboard = state.stats !== null || state.finalStats !== null;

  return (
    <div className="app-root">
      {/* ── Top App Bar ────────────────────────────────────────────────────── */}
      <header className="app-header">
        <h1 className="app-title">
          <span className="title-icon">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
            </svg>
          </span>
          DevSurge
          <span className="title-badge">Load Test</span>
        </h1>

        <div className="run-controls">
          {state.isRunning && (
            <>
              <span className="run-badge running">Live</span>
              <button className="btn btn-stop" onClick={handleStopRun}>
                <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
                  <rect x="1" y="1" width="8" height="8" rx="1.5"/>
                </svg>
                Stop Run
              </button>
            </>
          )}
          {!state.isRunning && state.finalStats && (
            <span className="run-badge done">
              {state.finalStats.totalRequests.toLocaleString()} requests completed
            </span>
          )}
        </div>
      </header>

      {/* ── Error Banner ───────────────────────────────────────────────────── */}
      {state.errorMessage && (
        <div className="error-banner" role="alert">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style={{ flexShrink: 0 }}>
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/>
          </svg>
          <span><strong>Error:</strong> {state.errorMessage}</span>
          <button className="error-dismiss" onClick={() => dispatch({ type: 'CLEAR_ERROR' })} aria-label="Dismiss">×</button>
        </div>
      )}

      {/* ── Body ───────────────────────────────────────────────────────────── */}
      <div className={`app-body ${showDashboard ? 'has-dashboard' : ''}`}>
        <aside className="config-col">
          <ConfigForm
            config={state.config}
            profiles={state.profiles}
            isRunning={state.isRunning}
            onStart={handleStartRun}
            onSaveProfile={handleSaveProfile}
            onLoadProfile={handleLoadProfile}
            onDeleteProfile={handleDeleteProfile}
          />
        </aside>

        {showDashboard && (
          <main className="dashboard-col">
            <MetricsDashboard
              stats={state.stats ?? state.finalStats!}
              isRunning={state.isRunning}
            />
          </main>
        )}
      </div>
    </div>
  );
}
