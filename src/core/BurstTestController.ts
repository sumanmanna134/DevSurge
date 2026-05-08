/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * BurstTestController.ts — Core run orchestration
 *
 * Responsibilities:
 * ─────────────────
 * 1. Spawn and manage a pool of Node.js Worker threads
 * 2. Implement token-bucket rate limiting across all workers
 * 3. Aggregate per-request results into rolling statistics
 * 4. Emit stats snapshots every 500ms to registered listeners
 * 5. Handle graceful shutdown (drain in-flight requests, terminate workers)
 *
 * WHY Worker threads instead of async/await in the main thread?
 * ─────────────────────────────────────────────────────────────
 * Node.js is single-threaded. Even with async I/O, a tight loop of
 * `await fetch()` calls on 200 concurrent connections will saturate the
 * JS event loop, causing inaccurate latency measurements (you're measuring
 * "time waiting for the event loop" not "time waiting for the server").
 *
 * Worker threads give each group of connections their own event loop,
 * isolating measurement noise. We use N workers × M connections/worker
 * rather than N×M workers (overhead of thread creation is non-trivial).
 *
 * WHY not child_process.fork()?
 * ─────────────────────────────
 * worker_threads share memory (SharedArrayBuffer) and have lower IPC
 * overhead than fork(). For our use case (high-frequency result reporting)
 * this matters.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { Worker } from 'worker_threads';
import {
  BurstTestConfig,
  RequestResult,
  RunStats,
  WorkerToMainMessage,
  WorkerInitMessage
} from '../types';
import { StatsAggregator } from './StatsAggregator';
import { RateLimiter } from '../engine/RateLimiter';
import { resolveAuthHeaders } from '../utils/authResolver';

/** Callback signature for run state change events */
type RunStateChangeCallback = (isRunning: boolean, currentRps: number) => void;

export class BurstTestController implements vscode.Disposable {
  // ── Active Run State ────────────────────────────────────────────────────
  private activeRunId: string | null = null;
  private workers: Worker[] = [];
  private isRunning = false;
  private stopRequested = false;

  // ── Stats ───────────────────────────────────────────────────────────────
  private aggregator: StatsAggregator | null = null;
  private statsIntervalHandle: NodeJS.Timeout | null = null;

  // ── Listeners ───────────────────────────────────────────────────────────
  /** Webview listener — receives RunStats snapshots */
  private statsListeners: Array<(stats: RunStats) => void> = [];
  /** Completion listeners */
  private completionListeners: Array<(stats: RunStats) => void> = [];
  /** Error listeners */
  private errorListeners: Array<(message: string) => void> = [];
  /** Status bar / UI state change listeners */
  private runStateListeners: RunStateChangeCallback[] = [];

  // ── Rate Limiter ────────────────────────────────────────────────────────
  private rateLimiter: RateLimiter | null = null;

  constructor(private readonly context: vscode.ExtensionContext) {}

  // ─── Public API ───────────────────────────────────────────────────────────

  /**
   * Start a burst test run.
   *
   * Flow:
   *   1. Validate config
   *   2. Resolve auth secrets from SecretStorage
   *   3. Initialise the stats aggregator
   *   4. Spawn worker threads
   *   5. Start stats emission interval
   *   6. Return the run ID (used for tracking in the webview)
   *
   * @throws Error if a run is already in progress
   */
  async startRun(config: BurstTestConfig): Promise<string> {
    if (this.isRunning) {
      throw new Error(
        'A burst test is already running. Stop it before starting a new one.'
      );
    }

    const runId = config.id;
    this.activeRunId = runId;
    this.isRunning = true;
    this.stopRequested = false;

    // ── Clamp concurrency to the user-configured hard cap ─────────────────
    const maxWorkers = vscode.workspace
      .getConfiguration('apiBurstTester')
      .get<number>('maxWorkers', 200);

    const effectiveConcurrency = Math.min(config.concurrency, maxWorkers);
    if (effectiveConcurrency < config.concurrency) {
      vscode.window.showWarningMessage(
        `Concurrency clamped to ${maxWorkers} (maxWorkers setting). ` +
        `Requested ${config.concurrency}.`
      );
    }

    // ── Resolve auth headers ───────────────────────────────────────────────
    // Auth tokens live in VS Code's encrypted SecretStorage, not in the
    // config object (which gets serialised to workspace state).
    const resolvedHeaders = await resolveAuthHeaders(
      config,
      this.context.secrets
    );

    // ── Initialise stats aggregator ────────────────────────────────────────
    this.aggregator = new StatsAggregator();

    // ── Set up rate limiter ────────────────────────────────────────────────
    // Token bucket: refills at targetRps tokens/second, burst cap = targetRps
    // A targetRps of 0 means "unlimited" — RateLimiter.acquire() is a no-op.
    this.rateLimiter = new RateLimiter(config.targetRps);

    // ── Find the worker script path ────────────────────────────────────────
    // In production builds, esbuild bundles worker.ts into dist/worker.js.
    // We resolve relative to the extension's install directory.
    const workerScriptPath = path.join(
      this.context.extensionPath,
      'dist',
      'worker.js'
    );

    // ── Spawn workers ──────────────────────────────────────────────────────
    this.workers = [];
    let workersFinished = 0;

    for (let i = 0; i < effectiveConcurrency; i++) {
      const initMessage: WorkerInitMessage = {
        workerId: i,
        config: { ...config, concurrency: effectiveConcurrency },
        resolvedHeaders
      };

      const worker = new Worker(workerScriptPath, {
        workerData: initMessage
      });

      // Handle results streaming back from the worker
      worker.on('message', (msg: WorkerToMainMessage) => {
        this.handleWorkerMessage(msg);
      });

      // Worker-level errors (thrown exceptions, not HTTP errors)
      worker.on('error', (err) => {
        this.errorListeners.forEach(l =>
          l(`Worker ${i} crashed: ${err.message}`)
        );
      });

      // Worker finished its workload
      worker.on('exit', (code) => {
        workersFinished++;
        if (workersFinished === this.workers.length) {
          // All workers done — finalise the run
          this.finaliseRun();
        }
      });

      this.workers.push(worker);
    }

    // ── Start the ramp-up timer ────────────────────────────────────────────
    // During ramp-up, we throttle the rate limiter to grow linearly.
    // After rampUpSeconds, full targetRps is available.
    if (config.rampUpSeconds > 0 && config.targetRps > 0) {
      this.scheduleRampUp(config.rampUpSeconds, config.targetRps);
    }

    // ── Emit stats every 500ms ─────────────────────────────────────────────
    // 500ms is a good balance: fast enough to feel "live", slow enough that
    // postMessage overhead doesn't impact the run itself.
    this.statsIntervalHandle = setInterval(() => {
      if (!this.aggregator) { return; }
      const stats = this.aggregator.snapshot(this.isRunning);
      this.statsListeners.forEach(l => l(stats));
      this.runStateListeners.forEach(l => l(this.isRunning, stats.currentRps));
    }, 500);

    // ── Set duration timeout ───────────────────────────────────────────────
    if (config.durationSeconds > 0) {
      setTimeout(() => {
        if (this.activeRunId === runId) {
          this.stopCurrentRun();
        }
      }, config.durationSeconds * 1000);
    }

    this.runStateListeners.forEach(l => l(true, 0));
    return runId;
  }

  /**
   * Stop the active run gracefully.
   * Sends a stop signal to all workers, which drain their current request
   * and exit cleanly. We don't force-terminate to avoid cutting off in-flight
   * requests and corrupting latency measurements.
   */
  stopCurrentRun(): void {
    if (!this.isRunning) { return; }

    this.stopRequested = true;

    // Snapshot the worker list before they start exiting
    const workersToStop = [...this.workers];

    for (const worker of workersToStop) {
      worker.postMessage({ type: 'stop' });
    }

    // Force-terminate any worker that hasn't exited within 2 seconds.
    // Workers drain their current in-flight request before stopping, which
    // can take up to timeoutMs. 2 seconds is a hard cap so the UI isn't stuck.
    setTimeout(() => {
      for (const worker of workersToStop) {
        worker.terminate();
      }
    }, 2000);
  }

  // ─── Listener Registration ─────────────────────────────────────────────────

  onStats(listener: (stats: RunStats) => void): vscode.Disposable {
    this.statsListeners.push(listener);
    return new vscode.Disposable(() => {
      this.statsListeners = this.statsListeners.filter(l => l !== listener);
    });
  }

  onRunCompleted(listener: (stats: RunStats) => void): vscode.Disposable {
    this.completionListeners.push(listener);
    return new vscode.Disposable(() => {
      this.completionListeners = this.completionListeners.filter(l => l !== listener);
    });
  }

  onRunError(listener: (message: string) => void): vscode.Disposable {
    this.errorListeners.push(listener);
    return new vscode.Disposable(() => {
      this.errorListeners = this.errorListeners.filter(l => l !== listener);
    });
  }

  onRunStateChange(callback: RunStateChangeCallback): void {
    this.runStateListeners.push(callback);
  }

  // ─── Private Helpers ───────────────────────────────────────────────────────

  /**
   * Route an incoming worker message to the appropriate handler.
   */
  private handleWorkerMessage(msg: WorkerToMainMessage): void {
    switch (msg.type) {
      case 'result':
        this.aggregator?.record(msg.result);
        break;

      case 'error':
        // Worker-level error (e.g. couldn't bind to a port) — not an HTTP error
        this.errorListeners.forEach(l => l(msg.message));
        break;

      case 'done':
        // Worker finished its share of requests — nothing to do here,
        // we wait for the 'exit' event to count completions.
        break;
    }
  }

  /**
   * Called when all workers have exited.
   * Computes the final stats snapshot and notifies listeners.
   */
  private finaliseRun(): void {
    this.isRunning = false;
    this.activeRunId = null;

    // Stop the stats emission interval
    if (this.statsIntervalHandle) {
      clearInterval(this.statsIntervalHandle);
      this.statsIntervalHandle = null;
    }

    const finalStats = this.aggregator?.snapshot(false) ?? this.emptyStats();

    // Notify all listeners with the final snapshot
    this.statsListeners.forEach(l => l(finalStats));
    this.completionListeners.forEach(l => l(finalStats));
    this.runStateListeners.forEach(l => l(false, 0));

    // Clean up worker references
    this.workers = [];
    this.rateLimiter = null;
  }

  /**
   * Gradually increase the rate limiter's token refill rate during ramp-up.
   * Uses a 100ms tick interval for smooth progression.
   */
  private scheduleRampUp(rampUpSeconds: number, finalRps: number): void {
    const tickMs = 100;
    const totalTicks = (rampUpSeconds * 1000) / tickMs;
    let tick = 0;

    const handle = setInterval(() => {
      tick++;
      const fraction = Math.min(tick / totalTicks, 1);
      const currentRps = finalRps * fraction;
      this.rateLimiter?.setRate(currentRps);

      if (tick >= totalTicks) {
        clearInterval(handle);
      }
    }, tickMs);
  }

  /**
   * Return an empty stats object (used when a run ends with no data).
   */
  private emptyStats(): RunStats {
    return {
      elapsedSeconds: 0,
      totalRequests: 0,
      successCount: 0,
      errorCount: 0,
      currentRps: 0,
      avgRps: 0,
      p50: 0, p75: 0, p95: 0, p99: 0, p999: 0,
      minLatencyMs: 0,
      maxLatencyMs: 0,
      avgLatencyMs: 0,
      statusCodeDistribution: {},
      totalBytesReceived: 0,
      isRunning: false
    };
  }

  /**
   * Dispose all resources — called by VS Code on extension deactivation.
   */
  dispose(): void {
    this.stopCurrentRun();

    // Force-terminate workers that didn't exit within a grace period.
    // 2 seconds is generous — workers should drain within one request timeout.
    setTimeout(() => {
      for (const worker of this.workers) {
        worker.terminate();
      }
    }, 2000);

    if (this.statsIntervalHandle) {
      clearInterval(this.statsIntervalHandle);
    }
  }
}
