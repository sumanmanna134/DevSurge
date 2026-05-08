/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * extension.ts — VS Code Extension Entry Point
 *
 * WHY this file is intentionally thin:
 * ─────────────────────────────────────
 * VS Code calls activate() synchronously during extension load. Keeping it
 * lightweight means fast startup (VS Code reports activation time in the
 * Extension Host console — users notice >200ms). All heavy work is lazy-
 * loaded: the BurstTestPanel is only created when the user opens it, and
 * the worker pool only starts when a run is triggered.
 *
 * Lifecycle contract:
 *   activate()   → register commands, push disposables into context.subscriptions
 *   deactivate() → VS Code disposes all subscriptions automatically
 */

import * as vscode from 'vscode';
import { BurstTestPanel } from './core/BurstTestPanel';
import { BurstTestController } from './core/BurstTestController';
import { ProfileStorage } from './storage/ProfileStorage';

/**
 * activate() is called by VS Code the first time any activationEvent fires.
 * In our package.json we define activationEvents for each command, plus
 * onStartupFinished to ensure the extension is ready when needed.
 *
 * @param context - Provides subscriptions array, globalState, secrets, and
 *                  the extension URI (needed to resolve webview asset paths).
 */
export function activate(context: vscode.ExtensionContext): void {
  // ── Initialise shared services ──────────────────────────────────────────
  // ProfileStorage wraps WorkspaceState + SecretStorage. Constructed once
  // and injected into both the panel and controller so they share state.
  const profileStorage = new ProfileStorage(context);

  // BurstTestController manages the worker pool and result aggregation.
  // It's a singleton per extension activation — only one active run at a time
  // (we could support multiple, but UX gets confusing fast).
  const controller = new BurstTestController(context);

  // ── Register Commands ───────────────────────────────────────────────────
  // Convention: all command IDs match package.json "contributes.commands".
  // Mismatches cause silent failures (VS Code won't error on unknown commands).

  /**
   * Primary command: open (or reveal) the DevSurge dashboard.
   * WHY a singleton panel pattern? Multiple panels would each spawn their own
   * webview process. One panel, revealed on re-trigger, is cheaper and avoids
   * confusing the user with duplicate dashboards.
   */
  const openPanelCmd = vscode.commands.registerCommand(
    'apiBurstTester.openPanel',
    () => {
      BurstTestPanel.createOrShow(context, controller, profileStorage);
    }
  );

  /**
   * Context-menu command: run the selected text as a URL with default config.
   * WHY? Developers often have a URL in a scratch file or README. Right-click
   * → run is a one-step path to a burst test — no copy-paste into a form.
   */
  const runFromSelectionCmd = vscode.commands.registerCommand(
    'apiBurstTester.runFromSelection',
    () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('DevSurge: No active editor.');
        return;
      }

      const selection = editor.selection;
      const selectedText = editor.document.getText(selection).trim();

      if (!selectedText) {
        vscode.window.showWarningMessage('DevSurge: Select a URL first.');
        return;
      }

      // Basic URL validation — fail fast with a human-readable message
      try {
        new URL(selectedText);
      } catch {
        vscode.window.showErrorMessage(
          `DevSurge: "${selectedText}" doesn't look like a valid URL.`
        );
        return;
      }

      // Open the panel and pre-populate the URL field
      BurstTestPanel.createOrShow(context, controller, profileStorage, { url: selectedText });
    }
  );

  /**
   * Stop command: abort the currently running burst test.
   * Exposed as a command (not just a panel button) so it can be triggered
   * from the command palette while the panel is focused on something else.
   */
  const stopRunCmd = vscode.commands.registerCommand(
    'apiBurstTester.stopRun',
    () => {
      controller.stopCurrentRun();
      vscode.window.showInformationMessage('DevSurge: Run stopped.');
    }
  );

  // ── Push all disposables to context.subscriptions ───────────────────────
  // VS Code automatically disposes these when the extension is deactivated,
  // preventing memory leaks and dangling command registrations.
  context.subscriptions.push(
    openPanelCmd,
    runFromSelectionCmd,
    stopRunCmd,
    controller  // BurstTestController implements vscode.Disposable
  );

  // ── Status Bar Item ─────────────────────────────────────────────────────
  // Shows current run status at a glance without opening the panel.
  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100
  );
  statusBarItem.command = 'apiBurstTester.openPanel';
  statusBarItem.text = '$(beaker) DevSurge';
  statusBarItem.tooltip = 'Open DevSurge dashboard';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // Update the status bar when a run starts/stops
  controller.onRunStateChange((isRunning, rps) => {
    if (isRunning) {
      statusBarItem.text = `$(loading~spin) DevSurge — ${rps.toFixed(0)} rps`;
      statusBarItem.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      );
    } else {
      statusBarItem.text = '$(beaker) DevSurge';
      statusBarItem.backgroundColor = undefined;
    }
  });
}

/**
 * deactivate() is called when VS Code is shutting down or the extension is
 * disabled. The extension host disposes context.subscriptions automatically,
 * but we also need to ensure any pending worker threads are terminated so
 * Node.js can exit cleanly.
 *
 * In practice, BurstTestController.dispose() handles worker cleanup.
 * This function is intentionally a no-op — all cleanup is handled via
 * the Disposable pattern (controller is in context.subscriptions).
 */
export function deactivate(): void {
  // VS Code calls dispose() on every item in context.subscriptions.
  // BurstTestController.dispose() terminates all worker threads.
}
