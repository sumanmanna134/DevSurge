/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * ProfileStorage.ts — Persists test configurations
 *
 * Two-tier storage strategy:
 * ─────────────────────────
 * 1. WorkspaceState (workspace-scoped JSON)
 *    ─ Stores non-sensitive config: URL, method, headers, load params.
 *    ─ Survives VS Code restarts. Scoped to the current workspace.
 *    ─ NOT encrypted — don't store tokens here.
 *
 * 2. SecretStorage (VS Code's credential manager)
 *    ─ Stores auth tokens, passwords, API keys.
 *    ─ Backed by the OS keychain (Keychain on macOS, Credential Manager on
 *      Windows, libsecret on Linux).
 *    ─ Encrypted at rest. Scoped to the extension (not per-workspace).
 *
 * WHY not use a file on disk?
 * ────────────────────────────
 * WorkspaceState is already a file on disk (keyed JSON in VS Code's global
 * storage dir). Using our own file would mean reinventing conflict resolution,
 * file watching, and corruption handling. WorkspaceState handles all of this.
 *
 * WHY not environment variables for secrets?
 * ──────────────────────────────────────────
 * Env vars are visible to child processes and often logged. SecretStorage
 * provides a hardware-backed secure enclave on supported OSes.
 */

import * as vscode from 'vscode';
import { SavedProfile, BurstTestConfig } from '../types';

/** Key under which the profiles array is stored in WorkspaceState */
const PROFILES_STATE_KEY = 'apiBurstTester.profiles';

/** Secret storage key prefix: `apiBurstTester.secret.<profileName>` */
const SECRET_KEY_PREFIX = 'apiBurstTester.secret.';

export class ProfileStorage {
  constructor(private readonly context: vscode.ExtensionContext) {}

  // ─── Profile CRUD ──────────────────────────────────────────────────────────

  /**
   * Load all saved profiles.
   * Returns an empty array if no profiles have been saved yet.
   */
  async getProfiles(): Promise<SavedProfile[]> {
    return this.context.workspaceState.get<SavedProfile[]>(PROFILES_STATE_KEY, []);
  }

  /**
   * Save or update a profile.
   * Auth tokens are stripped from the config and stored in SecretStorage.
   *
   * @param profile - The profile to save (must have a non-empty name)
   */
  async saveProfile(profile: SavedProfile): Promise<void> {
    if (!profile.name.trim()) {
      throw new Error('Profile name cannot be empty.');
    }

    const profiles = await this.getProfiles();

    // ── Strip sensitive auth fields before writing to WorkspaceState ─────
    const safeConfig = this.stripSecrets(profile.config as BurstTestConfig);
    const safeProfile: SavedProfile = {
      ...profile,
      config: safeConfig,
      updatedAt: new Date().toISOString()
    };

    // Upsert: replace if name matches, append if new
    const existingIndex = profiles.findIndex(p => p.name === profile.name);
    if (existingIndex >= 0) {
      profiles[existingIndex] = safeProfile;
    } else {
      safeProfile.createdAt = new Date().toISOString();
      profiles.push(safeProfile);
    }

    await this.context.workspaceState.update(PROFILES_STATE_KEY, profiles);

    // ── Store auth secret separately ──────────────────────────────────────
    const secret = this.extractSecret(profile.config as BurstTestConfig);
    if (secret !== null) {
      await this.context.secrets.store(
        SECRET_KEY_PREFIX + profile.name,
        secret
      );
    }
  }

  /**
   * Load a profile by name and re-attach its auth secret.
   * Returns null if the profile doesn't exist.
   */
  async loadProfile(name: string): Promise<SavedProfile | null> {
    const profiles = await this.getProfiles();
    const profile = profiles.find(p => p.name === name);
    if (!profile) { return null; }

    // Retrieve the auth secret and merge it back into the config
    const secret = await this.context.secrets.get(SECRET_KEY_PREFIX + name);
    if (secret !== null && secret !== undefined) {
      this.injectSecret(profile.config as BurstTestConfig, secret);
    }

    return profile;
  }

  /**
   * Delete a profile and its associated secret.
   */
  async deleteProfile(name: string): Promise<void> {
    const profiles = await this.getProfiles();
    const filtered = profiles.filter(p => p.name !== name);
    await this.context.workspaceState.update(PROFILES_STATE_KEY, filtered);
    await this.context.secrets.delete(SECRET_KEY_PREFIX + name);
  }

  // ─── Secret Handling ─────────────────────────────────────────────────────

  /**
   * Extract the sensitive value from an auth config.
   * Returns null if there's no secret to store (auth type 'none').
   */
  private extractSecret(config: BurstTestConfig): string | null {
    switch (config.auth.type) {
      case 'bearer':
        return config.auth.token ?? null;
      case 'basic':
        // Encode as "username:password" for compact storage
        return `${config.auth.username}:${config.auth.password}`;
      case 'api-key':
        return config.auth.value ?? null;
      case 'custom-header':
        return config.auth.headerValue ?? null;
      default:
        return null;
    }
  }

  /**
   * Return a copy of the config with auth secrets redacted.
   * The auth type metadata (header name, etc.) is preserved for UI display.
   */
  private stripSecrets(config: BurstTestConfig): BurstTestConfig {
    const safe = structuredClone(config);

    switch (safe.auth.type) {
      case 'bearer':
        safe.auth = { type: 'bearer', token: '' };
        break;
      case 'basic':
        safe.auth = { type: 'basic', username: safe.auth.username, password: '' };
        break;
      case 'api-key':
        safe.auth = { type: 'api-key', headerName: safe.auth.headerName, value: '' };
        break;
      case 'custom-header':
        safe.auth = {
          type: 'custom-header',
          headerName: safe.auth.headerName,
          headerValue: ''
        };
        break;
    }

    return safe;
  }

  /**
   * Re-inject a stored secret back into an auth config.
   * Mutates config.auth in place (config object is already a clone from getProfiles).
   */
  private injectSecret(config: BurstTestConfig, secret: string): void {
    switch (config.auth.type) {
      case 'bearer':
        config.auth = { type: 'bearer', token: secret };
        break;
      case 'basic': {
        const colonIdx = secret.indexOf(':');
        config.auth = {
          type: 'basic',
          username: secret.slice(0, colonIdx),
          password: secret.slice(colonIdx + 1)
        };
        break;
      }
      case 'api-key':
        config.auth = { type: 'api-key', headerName: config.auth.headerName, value: secret };
        break;
      case 'custom-header':
        config.auth = {
          type: 'custom-header',
          headerName: config.auth.headerName,
          headerValue: secret
        };
        break;
    }
  }
}
