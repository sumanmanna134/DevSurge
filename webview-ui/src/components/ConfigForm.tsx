/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

import React, { useState, useCallback, useId } from 'react';
import type { BurstTestConfig, HeaderEntry, HttpMethod, SavedProfile } from '../../../src/types';

interface ConfigFormProps {
  config: Partial<BurstTestConfig>;
  profiles: SavedProfile[];
  isRunning: boolean;
  onStart: (config: BurstTestConfig) => void;
  onSaveProfile: (name: string) => void;
  onLoadProfile: (name: string) => void;
  onDeleteProfile: (name: string) => void;
}

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

const ChevronDown = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/>
  </svg>
);

const PlusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <path d="M19 13H13v6h-2v-6H5v-2h6V5h2v6h6v2z"/>
  </svg>
);

export function ConfigForm({
  config,
  profiles,
  isRunning,
  onStart,
  onSaveProfile,
  onLoadProfile,
  onDeleteProfile
}: ConfigFormProps): React.ReactElement {
  const formId = useId();

  const [method, setMethod] = useState<HttpMethod>(config.method ?? 'GET');
  const [url, setUrl] = useState(config.url ?? '');
  const [headers, setHeaders] = useState<HeaderEntry[]>(config.headers ?? []);
  const [body, setBody] = useState(config.body ?? '');
  const [bodyType, setBodyType] = useState<BurstTestConfig['bodyType']>(config.bodyType ?? 'json');
  const [authType, setAuthType] = useState(config.auth?.type ?? 'none');
  const [bearerToken, setBearerToken] = useState('');
  const [basicUser, setBasicUser] = useState('');
  const [basicPass, setBasicPass] = useState('');
  const [apiKeyHeader, setApiKeyHeader] = useState('X-API-Key');
  const [apiKeyValue, setApiKeyValue] = useState('');
  const [concurrency, setConcurrency] = useState(config.concurrency ?? 10);
  const [durationSeconds, setDurationSeconds] = useState(config.durationSeconds ?? 30);
  const [totalRequests, setTotalRequests] = useState(config.totalRequests ?? 0);
  const [targetRps, setTargetRps] = useState(config.targetRps ?? 50);
  const [rampUpSeconds, setRampUpSeconds] = useState(config.rampUpSeconds ?? 0);
  const [timeoutMs, setTimeoutMs] = useState(config.timeoutMs ?? 10000);
  const [retryCount, setRetryCount] = useState(config.retryCount ?? 0);
  const [followRedirects, setFollowRedirects] = useState(config.followRedirects ?? true);
  const [insecure, setInsecure] = useState(config.insecure ?? false);
  const [profileName, setProfileName] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showProfiles, setShowProfiles] = useState(true);
  const [validationError, setValidationError] = useState<string | null>(null);

  // ── Header management ──────────────────────────────────────────────────────

  const addHeader = useCallback(() => {
    setHeaders(h => [...h, { key: '', value: '', enabled: true }]);
  }, []);

  const updateHeader = useCallback((index: number, field: keyof HeaderEntry, value: string | boolean) => {
    setHeaders(h => h.map((entry, i) => i === index ? { ...entry, [field]: value } : entry));
  }, []);

  const removeHeader = useCallback((index: number) => {
    setHeaders(h => h.filter((_, i) => i !== index));
  }, []);

  // ── Build config ───────────────────────────────────────────────────────────

  const buildConfig = useCallback((): BurstTestConfig | null => {
    if (!url.trim()) { setValidationError('URL is required.'); return null; }
    try { new URL(url.trim()); } catch {
      setValidationError('Please enter a valid URL (including http:// or https://).');
      return null;
    }
    if (concurrency < 1) { setValidationError('Concurrency must be at least 1.'); return null; }
    if (durationSeconds <= 0 && totalRequests <= 0) {
      setValidationError('Set either a duration or a total request count.');
      return null;
    }
    setValidationError(null);

    let auth: BurstTestConfig['auth'];
    switch (authType) {
      case 'bearer': auth = { type: 'bearer', token: bearerToken }; break;
      case 'basic':  auth = { type: 'basic', username: basicUser, password: basicPass }; break;
      case 'api-key': auth = { type: 'api-key', headerName: apiKeyHeader, value: apiKeyValue }; break;
      default: auth = { type: 'none' };
    }

    return {
      id: `run-${Date.now()}`,
      name: profileName || 'Unnamed Run',
      url: url.trim(),
      method, headers, body: body || undefined, bodyType, auth,
      concurrency, durationSeconds, totalRequests, targetRps,
      timeoutMs, retryCount, retryDelayMs: 500,
      followRedirects, insecure, rampUpSeconds
    };
  }, [
    url, method, headers, body, bodyType, authType, bearerToken, basicUser, basicPass,
    apiKeyHeader, apiKeyValue, concurrency, durationSeconds, totalRequests, targetRps,
    timeoutMs, retryCount, followRedirects, insecure, rampUpSeconds, profileName
  ]);

  const handleStart = useCallback(() => {
    const cfg = buildConfig();
    if (cfg) { onStart(cfg); }
  }, [buildConfig, onStart]);

  const handleSaveProfile = useCallback(() => {
    if (!profileName.trim()) { setValidationError('Enter a profile name first.'); return; }
    onSaveProfile(profileName.trim());
  }, [profileName, onSaveProfile]);

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="config-form">

      {validationError && (
        <div className="error-banner" role="alert" style={{ margin: '12px 18px 0' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style={{ flexShrink: 0 }}>
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/>
          </svg>
          <span>{validationError}</span>
          <button className="error-dismiss" onClick={() => setValidationError(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      {/* ── Request Target ─────────────────────────────────────────────────── */}
      <div className="form-section">
        <div className="form-section-title">Request</div>
        <div className="form-input-group">
          <select
            className="form-select method-select"
            value={method}
            onChange={e => setMethod(e.target.value as HttpMethod)}
            disabled={isRunning}
          >
            {HTTP_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <input
            className="form-input url-input"
            type="url"
            placeholder="https://api.example.com/endpoint"
            value={url}
            onChange={e => setUrl(e.target.value)}
            disabled={isRunning}
            aria-label="Target URL"
          />
        </div>
      </div>

      {/* ── Headers ────────────────────────────────────────────────────────── */}
      <div className="form-section">
        <div className="form-section-header">
          <span className="form-section-title">Headers</span>
          <button className="btn btn-secondary" onClick={addHeader} disabled={isRunning}
            style={{ padding: '4px 10px', fontSize: 12, gap: 4 }}>
            <PlusIcon /> Add
          </button>
        </div>
        {headers.length === 0 && (
          <div className="empty-state" style={{ padding: '10px 0' }}>No headers added</div>
        )}
        {headers.map((header, i) => (
          <div key={i} className="header-row">
            <input
              type="checkbox"
              className="header-checkbox"
              checked={header.enabled}
              onChange={e => updateHeader(i, 'enabled', e.target.checked)}
              disabled={isRunning}
              aria-label="Enable header"
            />
            <input
              className="form-input"
              placeholder="Key"
              value={header.key}
              onChange={e => updateHeader(i, 'key', e.target.value)}
              disabled={isRunning}
            />
            <input
              className="form-input"
              placeholder="Value"
              value={header.value}
              onChange={e => updateHeader(i, 'value', e.target.value)}
              disabled={isRunning}
            />
            <button
              className="btn-remove-header"
              onClick={() => removeHeader(i)}
              disabled={isRunning}
              aria-label="Remove header"
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {/* ── Body (only for methods that send a body) ─────────────────────── */}
      {['POST', 'PUT', 'PATCH'].includes(method) && (
        <div className="form-section">
          <div className="form-section-title">Body</div>
          <div className="form-col" style={{ marginBottom: 10 }}>
            <label className="form-label" htmlFor={`${formId}-bodytype`}>Content Type</label>
            <select
              id={`${formId}-bodytype`}
              className="form-select"
              value={bodyType}
              onChange={e => setBodyType(e.target.value as BurstTestConfig['bodyType'])}
              disabled={isRunning}
            >
              <option value="json">JSON</option>
              <option value="text">Plain Text</option>
              <option value="form-urlencoded">Form URL Encoded</option>
              <option value="none">None</option>
            </select>
          </div>
          <textarea
            className="form-textarea"
            placeholder='{"key": "value"}'
            value={body}
            onChange={e => setBody(e.target.value)}
            disabled={isRunning}
          />
        </div>
      )}

      {/* ── Authentication ─────────────────────────────────────────────────── */}
      <div className="form-section">
        <div className="form-section-title">Authentication</div>
        <div className="form-col" style={{ marginBottom: authType !== 'none' ? 10 : 0 }}>
          <label className="form-label" htmlFor={`${formId}-auth`}>Type</label>
          <select
            id={`${formId}-auth`}
            className="form-select"
            value={authType}
            onChange={e => setAuthType(e.target.value as any)}
            disabled={isRunning}
          >
            <option value="none">None</option>
            <option value="bearer">Bearer Token</option>
            <option value="basic">Basic Auth</option>
            <option value="api-key">API Key Header</option>
          </select>
        </div>
        {authType === 'bearer' && (
          <div className="form-col">
            <label className="form-label">Token</label>
            <input
              className="form-input"
              type="password"
              placeholder="Enter bearer token"
              value={bearerToken}
              onChange={e => setBearerToken(e.target.value)}
              disabled={isRunning}
            />
          </div>
        )}
        {authType === 'basic' && (
          <div className="form-row">
            <div className="form-col">
              <label className="form-label">Username</label>
              <input className="form-input" placeholder="Username" value={basicUser}
                onChange={e => setBasicUser(e.target.value)} disabled={isRunning} />
            </div>
            <div className="form-col">
              <label className="form-label">Password</label>
              <input className="form-input" type="password" placeholder="Password" value={basicPass}
                onChange={e => setBasicPass(e.target.value)} disabled={isRunning} />
            </div>
          </div>
        )}
        {authType === 'api-key' && (
          <div className="form-row">
            <div className="form-col">
              <label className="form-label">Header Name</label>
              <input className="form-input" placeholder="X-API-Key" value={apiKeyHeader}
                onChange={e => setApiKeyHeader(e.target.value)} disabled={isRunning} />
            </div>
            <div className="form-col">
              <label className="form-label">Value</label>
              <input className="form-input" type="password" placeholder="API key value" value={apiKeyValue}
                onChange={e => setApiKeyValue(e.target.value)} disabled={isRunning} />
            </div>
          </div>
        )}
      </div>

      {/* ── Load Parameters ────────────────────────────────────────────────── */}
      <div className="form-section">
        <div className="form-section-title">Load Parameters</div>
        <div className="form-row">
          <div className="form-col">
            <label className="form-label" htmlFor={`${formId}-concurrency`}>Concurrent Workers</label>
            <input
              id={`${formId}-concurrency`}
              className="form-input" type="number" min={1} max={500}
              value={concurrency} onChange={e => setConcurrency(parseInt(e.target.value) || 1)}
              disabled={isRunning}
            />
          </div>
          <div className="form-col">
            <label className="form-label" htmlFor={`${formId}-rps`}>Target RPS</label>
            <input
              id={`${formId}-rps`}
              className="form-input" type="number" min={0}
              value={targetRps} onChange={e => setTargetRps(parseInt(e.target.value) || 0)}
              disabled={isRunning}
              placeholder="0 = unlimited"
            />
          </div>
        </div>
        <div className="form-row">
          <div className="form-col">
            <label className="form-label" htmlFor={`${formId}-duration`}>Duration (seconds)</label>
            <input
              id={`${formId}-duration`}
              className="form-input" type="number" min={0}
              value={durationSeconds} onChange={e => setDurationSeconds(parseInt(e.target.value) || 0)}
              disabled={isRunning}
              placeholder="0 = unlimited"
            />
          </div>
          <div className="form-col">
            <label className="form-label" htmlFor={`${formId}-total`}>Total Requests</label>
            <input
              id={`${formId}-total`}
              className="form-input" type="number" min={0}
              value={totalRequests} onChange={e => setTotalRequests(parseInt(e.target.value) || 0)}
              disabled={isRunning}
              placeholder="0 = unlimited"
            />
          </div>
        </div>
        <div className="form-col">
          <label className="form-label" htmlFor={`${formId}-rampup`}>Ramp-up Period (seconds)</label>
          <input
            id={`${formId}-rampup`}
            className="form-input" type="number" min={0}
            value={rampUpSeconds} onChange={e => setRampUpSeconds(parseInt(e.target.value) || 0)}
            disabled={isRunning}
          />
        </div>
      </div>

      {/* ── Advanced (collapsible) ──────────────────────────────────────────── */}
      <div className="form-section">
        <button
          className="form-section-title toggle-btn"
          onClick={() => setShowAdvanced(v => !v)}
          aria-expanded={showAdvanced}
        >
          Advanced Settings
          <ChevronDown />
        </button>
        {showAdvanced && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="form-row">
              <div className="form-col">
                <label className="form-label">Timeout (ms)</label>
                <input className="form-input" type="number" min={100}
                  value={timeoutMs} onChange={e => setTimeoutMs(parseInt(e.target.value) || 10000)}
                  disabled={isRunning}
                />
              </div>
              <div className="form-col">
                <label className="form-label">Retry Count</label>
                <input className="form-input" type="number" min={0} max={5}
                  value={retryCount} onChange={e => setRetryCount(parseInt(e.target.value) || 0)}
                  disabled={isRunning}
                />
              </div>
            </div>
            <label className="checkbox-field">
              <input type="checkbox" checked={followRedirects}
                onChange={e => setFollowRedirects(e.target.checked)} disabled={isRunning} />
              Follow redirects
            </label>
            <label className="checkbox-field">
              <input type="checkbox" checked={insecure}
                onChange={e => setInsecure(e.target.checked)} disabled={isRunning} />
              Skip TLS verification (insecure)
            </label>
          </div>
        )}
      </div>

      {/* ── Actions ────────────────────────────────────────────────────────── */}
      <div className="form-actions">
        <button
          className="btn btn-primary"
          onClick={handleStart}
          disabled={isRunning}
          style={{ flex: 1, padding: '10px 16px', fontSize: 14 }}
        >
          {isRunning ? (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ animation: 'spin 1s linear infinite' }}>
                <path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/>
              </svg>
              Running…
            </>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5v14l11-7z"/>
              </svg>
              Start Run
            </>
          )}
        </button>
      </div>

      {/* ── Profiles ───────────────────────────────────────────────────────── */}
      <div className="profiles-panel">
        <button
          className="form-section-title toggle-btn"
          onClick={() => setShowProfiles(v => !v)}
          aria-expanded={showProfiles}
        >
          Saved Profiles
          <ChevronDown />
        </button>
        {showProfiles && (
          <>
            <div className="profiles-save-row">
              <input
                className="form-input"
                placeholder="Profile name"
                value={profileName}
                onChange={e => setProfileName(e.target.value)}
                style={{ flex: 1 }}
              />
              <button className="btn btn-secondary" onClick={handleSaveProfile}
                style={{ flexShrink: 0, padding: '7px 14px' }}>
                Save
              </button>
            </div>
            {profiles.length === 0 ? (
              <div className="empty-state">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 3c1.93 0 3.5 1.57 3.5 3.5S13.93 13 12 13s-3.5-1.57-3.5-3.5S10.07 6 12 6zm7 13H5v-.23c0-.62.28-1.2.76-1.58C7.47 15.82 9.64 15 12 15s4.53.82 6.24 2.19c.48.38.76.97.76 1.58V19z"/>
                </svg>
                No saved profiles
              </div>
            ) : (
              <ul className="profile-list">
                {profiles.map(p => (
                  <li key={p.name} className="profile-item">
                    <span className="profile-item__name">{p.name}</span>
                    <span className="profile-item__date">
                      {new Date(p.updatedAt).toLocaleDateString()}
                    </span>
                    <div className="profile-item__actions">
                      <button className="btn btn-secondary"
                        style={{ padding: '3px 10px', fontSize: 11 }}
                        onClick={() => onLoadProfile(p.name)}>
                        Load
                      </button>
                      <button className="btn btn-danger"
                        style={{ padding: '3px 10px', fontSize: 11 }}
                        onClick={() => onDeleteProfile(p.name)}>
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      <style>{`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
}
