/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * BurstTestPanel.ts — VS Code WebviewPanel Manager
 *
 * WHY a static singleton pattern?
 * ────────────────────────────────
 * createOrShow() either reveals an existing panel or creates a new one.
 * This prevents duplicate panels (each would spawn its own webview process
 * and maintain separate state). The VS Code docs call this the "Singleton
 * Webview" pattern and recommend it for tool-like panels.
 *
 * Webview content security:
 * ─────────────────────────
 * VS Code webviews are sandboxed iframes. Our Content Security Policy (CSP)
 * allows only:
 *   - Scripts from a nonce (prevents XSS via injected scripts)
 *   - Styles from 'unsafe-inline' (Chart.js requires it for canvas rendering)
 *   - Images from the webview's own origin
 * We NEVER allow 'unsafe-eval' (disables eval, new Function) or remote origins.
 *
 * The webview loads from a compiled React bundle (webview-ui/dist).
 * In development, hot-reload is achieved via VS Code's `vscode.Uri.file`
 * conversion — no dev server needed.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import {
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
  BurstTestConfig
} from '../types';
import { BurstTestController } from './BurstTestController';
import { ProfileStorage } from '../storage/ProfileStorage';

export class BurstTestPanel {
  /** The single active panel instance (null if no panel is open) */
  private static currentPanel: BurstTestPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  // ─── Static factory ───────────────────────────────────────────────────────

  /**
   * Create a new panel, or reveal the existing one.
   *
   * @param context     - Extension context (for resolving asset URIs)
   * @param controller  - The run controller (shared singleton)
   * @param storage     - Profile storage
   * @param prefillConfig - Optional config to pre-populate the form with
   *                        (used by "run from selection" command)
   */
  static createOrShow(
    context: vscode.ExtensionContext,
    controller: BurstTestController,
    storage: ProfileStorage,
    prefillConfig?: Partial<BurstTestConfig>
  ): void {
    // Use the second editor column so tests run alongside open code
    const column = vscode.window.activeTextEditor
      ? vscode.ViewColumn.Beside
      : vscode.ViewColumn.One;

    if (BurstTestPanel.currentPanel) {
      // Panel already exists — reveal it and optionally send prefill data
      BurstTestPanel.currentPanel.panel.reveal(column);

      if (prefillConfig) {
        BurstTestPanel.currentPanel.send({
          type: 'configLoaded',
          config: prefillConfig
        });
      }
      return;
    }

    // Create a fresh panel
    const panel = vscode.window.createWebviewPanel(
      'apiBurstTester',              // viewType — unique identifier
      'DevSurge',            // Title shown in the tab
      column,
      {
        enableScripts: true,          // Required for React to run
        retainContextWhenHidden: true, // Keep the webview alive when the tab is hidden
                                      // WHY? Without this, the React state is destroyed
                                      // when the user switches tabs — losing live charts.
        localResourceRoots: [
          // Only allow loading resources from our extension's dist/webview-ui directory
          vscode.Uri.file(path.join(context.extensionPath, 'dist', 'webview-ui'))
        ]
      }
    );

    BurstTestPanel.currentPanel = new BurstTestPanel(
      panel, context, controller, storage
    );

    if (prefillConfig) {
      BurstTestPanel.currentPanel.send({
        type: 'configLoaded',
        config: prefillConfig
      });
    }
  }

  // ─── Constructor ──────────────────────────────────────────────────────────

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
    private readonly controller: BurstTestController,
    private readonly storage: ProfileStorage
  ) {
    this.panel = panel;

    // Set the initial webview HTML content
    this.panel.webview.html = this.buildHtml(panel.webview);

    // Clean up when the panel is closed by the user
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // ── Listen for messages FROM the webview ─────────────────────────────
    this.panel.webview.onDidReceiveMessage(
      (message: WebviewToExtensionMessage) => this.handleWebviewMessage(message),
      null,
      this.disposables
    );

    // ── Subscribe to controller events and forward to webview ────────────
    this.disposables.push(
      controller.onStats(stats => {
        if (!this.controller['activeRunId']) { return; }
        this.send({
          type: 'statsUpdate',
          runId: this.controller['activeRunId'] as string,
          stats
        });
      }),

      controller.onRunCompleted(finalStats => {
        const runId = Date.now().toString(); // fallback ID
        this.send({ type: 'runCompleted', runId, finalStats });
      }),

      controller.onRunError(message => {
        this.send({ type: 'runError', runId: '', message });
        vscode.window.showErrorMessage(`DevSurge: ${message}`);
      })
    );
  }

  // ─── Message handling ──────────────────────────────────────────────────────

  /**
   * Handle a message received from the webview (React app).
   * Uses a discriminated union switch so TypeScript enforces exhaustive handling.
   */
  private async handleWebviewMessage(msg: WebviewToExtensionMessage): Promise<void> {
    switch (msg.type) {
      case 'startRun': {
        try {
          const runId = await this.controller.startRun(msg.config);
          this.send({ type: 'runStarted', runId, config: msg.config });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Unknown error';
          this.send({ type: 'runError', runId: msg.config.id, message });
          vscode.window.showErrorMessage(`Failed to start run: ${message}`);
        }
        break;
      }

      case 'stopRun': {
        this.controller.stopCurrentRun();
        break;
      }

      case 'saveProfile': {
        await this.storage.saveProfile(msg.profile);
        // Reload profiles so the UI list updates
        const profiles = await this.storage.getProfiles();
        this.send({ type: 'profilesLoaded', profiles });
        vscode.window.showInformationMessage(
          `Profile "${msg.profile.name}" saved.`
        );
        break;
      }

      case 'loadProfile': {
        const profile = await this.storage.loadProfile(msg.name);
        if (profile) {
          this.send({ type: 'configLoaded', config: profile.config });
        } else {
          vscode.window.showWarningMessage(`Profile "${msg.name}" not found.`);
        }
        break;
      }

      case 'deleteProfile': {
        await this.storage.deleteProfile(msg.name);
        const profiles = await this.storage.getProfiles();
        this.send({ type: 'profilesLoaded', profiles });
        break;
      }

      case 'requestProfiles': {
        const profiles = await this.storage.getProfiles();
        this.send({ type: 'profilesLoaded', profiles });
        break;
      }

      case 'exportResults': {
        // Handled by a separate ExportService (Sprint 4)
        vscode.window.showInformationMessage(
          'Export will be available in the next build.'
        );
        break;
      }
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Post a type-safe message to the webview.
   */
  private send(message: ExtensionToWebviewMessage): void {
    this.panel.webview.postMessage(message);
  }

  /**
   * Build the HTML shell for the webview.
   *
   * WHY inline a nonce?
   * ────────────────────
   * VS Code's CSP requires a nonce on script tags. Without it, VS Code
   * blocks the script execution in strict mode. The nonce is:
   *   1. Cryptographically random (fresh on each panel creation)
   *   2. Included in both the CSP header and the <script> tag
   *
   * This prevents injected scripts (XSS) from executing even if an attacker
   * manages to inject a <script> tag into the webview's DOM.
   */
  private buildHtml(webview: vscode.Webview): string {
    const nonce = this.generateNonce();

    // Resolve the compiled React bundle URI
    // In production: dist/webview-ui/index.js (built by webview-ui/package.json)
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.file(
        path.join(this.context.extensionPath, 'dist', 'webview-ui', 'index.js')
      )
    );

    const styleUri = webview.asWebviewUri(
      vscode.Uri.file(
        path.join(this.context.extensionPath, 'dist', 'webview-ui', 'index.css')
      )
    );

    // The CSP meta tag is the primary defence — it's honoured even if the
    // webview options CSP is not explicitly set in createWebviewPanel().
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
    content="
      default-src 'none';
      script-src 'nonce-${nonce}';
      style-src ${webview.cspSource} 'unsafe-inline';
      img-src ${webview.cspSource} data:;
      font-src ${webview.cspSource};
    "
  >
  <link rel="stylesheet" type="text/css" href="${styleUri}" nonce="${nonce}">
  <title>DevSurge</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  /**
   * Generate a cryptographically random nonce string.
   * Used in the Content-Security-Policy to allow our specific script.
   */
  private generateNonce(): string {
    const bytes = Buffer.allocUnsafe(16);
    // crypto.randomFillSync is available in Node.js 15+ without requiring the
    // 'crypto' module import (it's on the global)
    require('crypto').randomFillSync(bytes);
    return bytes.toString('base64url');
  }

  /**
   * Clean up all listeners and resources when the panel is disposed.
   */
  dispose(): void {
    BurstTestPanel.currentPanel = undefined;

    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;

    this.panel.dispose();
  }
}
