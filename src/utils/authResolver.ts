/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * authResolver.ts — Resolves auth config into concrete HTTP headers
 *
 * WHY a dedicated resolver?
 * ─────────────────────────
 * Auth header construction lives in one place, making it easy to add new
 * auth types (OAuth2, AWS Sig4, mTLS) without touching the worker or controller.
 * The controller calls this once before spawning workers, passing resolved
 * headers directly — workers never see raw auth config.
 *
 * SecretStorage integration:
 * ───────────────────────────
 * The config object reaching this function may have empty secret fields if the
 * user loaded a profile (secrets are stripped before WorkspaceState storage).
 * We always try to fetch the live secret from SecretStorage first, falling
 * back to whatever's in the config (covers the case where the user typed
 * a token directly in the form without saving a profile).
 */

import * as vscode from 'vscode';
import { BurstTestConfig } from '../types';

const SECRET_KEY_PREFIX = 'apiBurstTester.secret.';

/**
 * Build the final `Record<string, string>` headers to attach to every request.
 * Called once per run, before worker threads are spawned.
 *
 * @param config  - The full test configuration (may have redacted auth fields)
 * @param secrets - VS Code SecretStorage handle for retrieving stored tokens
 * @returns       - Headers object to pass to WorkerInitMessage.resolvedHeaders
 */
export async function resolveAuthHeaders(
  config: BurstTestConfig,
  secrets: vscode.SecretStorage
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};

  switch (config.auth.type) {
    case 'none':
      // No auth — return empty headers (user's custom headers applied by worker)
      break;

    case 'bearer': {
      // Try SecretStorage first (profile-loaded token), fall back to config field
      const storedToken = await secrets.get(SECRET_KEY_PREFIX + config.name);
      const token = (storedToken && storedToken.length > 0)
        ? storedToken
        : config.auth.token;

      if (!token) {
        throw new Error(
          'Bearer auth is configured but no token was found. ' +
          'Please enter your token in the auth settings.'
        );
      }

      headers['Authorization'] = `Bearer ${token}`;
      break;
    }

    case 'basic': {
      const storedSecret = await secrets.get(SECRET_KEY_PREFIX + config.name);
      let username = config.auth.username;
      let password = config.auth.password;

      if (storedSecret) {
        const colonIdx = storedSecret.indexOf(':');
        username = storedSecret.slice(0, colonIdx);
        password = storedSecret.slice(colonIdx + 1);
      }

      if (!username) {
        throw new Error('Basic auth is configured but username is missing.');
      }

      // RFC 7617: base64(username:password)
      const encoded = Buffer.from(`${username}:${password}`).toString('base64');
      headers['Authorization'] = `Basic ${encoded}`;
      break;
    }

    case 'api-key': {
      const storedValue = await secrets.get(SECRET_KEY_PREFIX + config.name);
      const value = (storedValue && storedValue.length > 0)
        ? storedValue
        : config.auth.value;

      if (!value) {
        throw new Error(
          `API Key auth: no value found for header "${config.auth.headerName}".`
        );
      }

      headers[config.auth.headerName] = value;
      break;
    }

    case 'custom-header': {
      const storedValue = await secrets.get(SECRET_KEY_PREFIX + config.name);
      const value = (storedValue && storedValue.length > 0)
        ? storedValue
        : config.auth.headerValue;

      if (!value) {
        throw new Error(
          `Custom header auth: no value found for "${config.auth.headerName}".`
        );
      }

      headers[config.auth.headerName] = value;
      break;
    }

    default:
      // TypeScript exhaustiveness check — if a new auth type is added without
      // handling it here, the compiler will produce a type error.
      const _exhaustive: never = config.auth;
      throw new Error(`Unhandled auth type: ${(_exhaustive as { type: string }).type}`);
  }

  return headers;
}
