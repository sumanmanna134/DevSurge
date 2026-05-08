/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * useVsCodeBridge.ts — Type-safe postMessage bridge for the webview
 *
 * WHY a custom hook?
 * ──────────────────
 * The VS Code API object (`acquireVsCodeApi()`) has two constraints:
 * 1. It can only be called ONCE per webview lifetime. Calling it twice throws.
 * 2. It's only available in the VS Code webview context (not in a browser
 *    or Storybook). Without a guard, tests and component previews break.
 *
 * This hook encapsulates both constraints and provides a clean, typed API
 * to the rest of the React app.
 *
 * State persistence:
 * ──────────────────
 * VS Code webviews support vscode.setState() / vscode.getState() which
 * survive panel hide/show cycles (even with retainContextWhenHidden: true,
 * the state is available). We use this to restore the last config form state
 * if the user navigates away and back.
 */

import { useRef, useEffect, useCallback } from 'react';
import type {
  WebviewToExtensionMessage,
  ExtensionToWebviewMessage
} from '../../../src/types';

// ── VS Code API type stub ─────────────────────────────────────────────────────
// The global `acquireVsCodeApi` is injected by VS Code into webview context.
// We declare its shape here to keep TypeScript happy — it's not in @types/vscode.
interface VsCodeApi {
  postMessage(message: WebviewToExtensionMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

// ── Singleton instance ────────────────────────────────────────────────────────
// acquireVsCodeApi() must be called exactly once per webview lifetime.
// We store the result in a module-level variable (not in React state) to
// guarantee a single call regardless of how many times the hook is used.
let vsCodeApiInstance: VsCodeApi | null = null;

function getVsCodeApi(): VsCodeApi | null {
  if (typeof acquireVsCodeApi === 'undefined') {
    // Running outside VS Code (dev mode, tests) — return null
    return null;
  }
  if (!vsCodeApiInstance) {
    vsCodeApiInstance = acquireVsCodeApi();
  }
  return vsCodeApiInstance;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export interface VsCodeBridge {
  /** Send a message to the extension host */
  postMessage: (message: WebviewToExtensionMessage) => void;
  /** Save arbitrary state (survives panel hide/show) */
  setState: <T>(state: T) => void;
  /** Retrieve previously saved state */
  getState: <T>() => T | undefined;
}

/**
 * useVsCodeBridge — sets up the message listener and returns the bridge API.
 *
 * @param onMessage - Callback invoked for every message received from the extension.
 *                   Stable reference recommended (use useCallback in the caller).
 */
export function useVsCodeBridge(
  onMessage: (message: ExtensionToWebviewMessage) => void
): VsCodeBridge {
  const api = getVsCodeApi();

  // Use a ref for onMessage to avoid re-subscribing the event listener on
  // every render. The ref always points to the latest version.
  const onMessageRef = useRef(onMessage);
  useEffect(() => {
    onMessageRef.current = onMessage;
  });

  // Register the window message event listener once
  useEffect(() => {
    const handler = (event: MessageEvent<ExtensionToWebviewMessage>) => {
      onMessageRef.current(event.data);
    };

    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []); // empty dep array — only register once

  const postMessage = useCallback((message: WebviewToExtensionMessage) => {
    if (api) {
      api.postMessage(message);
    } else {
      // Dev-mode fallback: log the message to console
      console.log('[Dev] postMessage:', message);
    }
  }, [api]);

  const setState = useCallback(<T>(state: T) => {
    api?.setState(state);
  }, [api]);

  const getState = useCallback(<T>(): T | undefined => {
    return api?.getState<T>();
  }, [api]);

  return { postMessage, setState, getState };
}
