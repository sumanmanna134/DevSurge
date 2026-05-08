/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * StatsAggregator.ts — Real-time statistics computation
 *
 * WHY a dedicated class?
 * ──────────────────────
 * Latency percentile computation is non-trivial. Naïve approaches (sort all
 * samples, pick the Nth index) have O(n log n) time and O(n) memory — both
 * grow unbounded as a test runs. At 1000 RPS × 60s = 60,000 samples, sorting
 * takes ~10ms per snapshot call. With a 500ms interval that's 2% overhead on
 * the main thread — acceptable, but we can do better.
 *
 * We use a hybrid approach:
 * - HDR Histogram (Hand-rolled): Fixed-size array of buckets. O(1) insertion,
 *   O(B) percentile computation where B is the number of buckets (~2000).
 *   Accurate to 1ms resolution up to 30 seconds latency.
 * - Sliding 1-second window: A ring buffer of (timestamp, count) pairs
 *   for accurate current-RPS computation without full sample replay.
 *
 * WHY not use the `hdrhistogram` npm package?
 * ───────────────────────────────────────────
 * VS Code extensions run in a sandboxed Node.js — native addons (.node files)
 * are blocked by the extension host. HDR Histogram's npm package has a native
 * fallback but the JS implementation is sufficient here and keeps us
 * dependency-free (beyond undici which is pure JS).
 */

import { RequestResult, RunStats } from '../types';

/** Maximum latency bucket (30,000ms = 30s). Requests beyond this are bucketed here. */
const MAX_LATENCY_MS = 30_000;

/** Number of histogram buckets. Each bucket = 1ms resolution. */
const BUCKET_COUNT = MAX_LATENCY_MS + 1;

/** How many recent timestamps we track for current-RPS computation */
const RPS_WINDOW_SLOTS = 60; // 60 × 100ms = last 6 seconds

export class StatsAggregator {
  // ── Histogram ────────────────────────────────────────────────────────────
  /** Bucket[i] = number of requests with latency exactly i ms */
  private readonly histogram = new Uint32Array(BUCKET_COUNT);
  private totalSamples = 0;

  // ── Counters ─────────────────────────────────────────────────────────────
  private successCount = 0;
  private errorCount = 0;
  private totalBytes = 0;
  private minLatency = Infinity;
  private maxLatency = 0;
  private sumLatency = 0;

  /** Map of status code string → count */
  private statusCodes = new Map<string, number>();

  // ── RPS sliding window ────────────────────────────────────────────────────
  /**
   * Each slot covers a 100ms window. We track how many requests completed
   * in that slot. The current slot index wraps around every 6 seconds.
   */
  private rpsSlots = new Uint32Array(RPS_WINDOW_SLOTS);
  private rpsSlotTimestamps = new Float64Array(RPS_WINDOW_SLOTS);
  private rpsSlotIndex = 0;
  private lastRpsSlotUpdateMs = Date.now();

  // ── Timing ───────────────────────────────────────────────────────────────
  private readonly startTimeMs = Date.now();

  // ─── Public API ─────────────────────────────────────────────────────────

  /**
   * Record a single request result.
   * Called from the main thread's worker message handler — must be fast.
   * O(1) amortised.
   */
  record(result: RequestResult): void {
    // ── Histogram ──────────────────────────────────────────────────────────
    const bucket = Math.min(Math.round(result.latencyMs), MAX_LATENCY_MS);
    this.histogram[bucket]++;
    this.totalSamples++;

    // ── Counters ──────────────────────────────────────────────────────────
    if (result.success) {
      this.successCount++;
    } else {
      this.errorCount++;
    }

    this.totalBytes += result.responseBytes;
    this.sumLatency += result.latencyMs;

    if (result.latencyMs < this.minLatency) {
      this.minLatency = result.latencyMs;
    }
    if (result.latencyMs > this.maxLatency) {
      this.maxLatency = result.latencyMs;
    }

    // ── Status code tracking ──────────────────────────────────────────────
    const code = result.statusCode.toString();
    this.statusCodes.set(code, (this.statusCodes.get(code) ?? 0) + 1);

    // ── RPS sliding window ────────────────────────────────────────────────
    this.recordRpsTick();
  }

  /**
   * Compute and return a snapshot of current statistics.
   * Called every 500ms by BurstTestController.
   *
   * @param isRunning - Whether the run is still active
   */
  snapshot(isRunning: boolean): RunStats {
    const now = Date.now();
    const elapsedSeconds = (now - this.startTimeMs) / 1000;

    return {
      elapsedSeconds,
      totalRequests: this.totalSamples,
      successCount: this.successCount,
      errorCount: this.errorCount,
      currentRps: this.computeCurrentRps(),
      avgRps: elapsedSeconds > 0 ? this.totalSamples / elapsedSeconds : 0,
      p50: this.percentile(0.50),
      p75: this.percentile(0.75),
      p95: this.percentile(0.95),
      p99: this.percentile(0.99),
      p999: this.percentile(0.999),
      minLatencyMs: isFinite(this.minLatency) ? this.minLatency : 0,
      maxLatencyMs: this.maxLatency,
      avgLatencyMs: this.totalSamples > 0 ? this.sumLatency / this.totalSamples : 0,
      statusCodeDistribution: Object.fromEntries(this.statusCodes),
      totalBytesReceived: this.totalBytes,
      isRunning
    };
  }

  // ─── Private Helpers ─────────────────────────────────────────────────────

  /**
   * Compute the Nth percentile latency using the histogram.
   *
   * Algorithm: walk buckets from 0 to MAX_LATENCY_MS, accumulating counts.
   * When the cumulative count >= (fraction × totalSamples), we've found
   * the bucket that contains the Nth percentile.
   *
   * O(BUCKET_COUNT) = O(30,000) — fast enough for 500ms cadence.
   *
   * @param fraction - Percentile as a fraction (e.g. 0.99 for p99)
   */
  private percentile(fraction: number): number {
    if (this.totalSamples === 0) { return 0; }

    const target = Math.ceil(fraction * this.totalSamples);
    let cumulative = 0;

    for (let i = 0; i < BUCKET_COUNT; i++) {
      cumulative += this.histogram[i];
      if (cumulative >= target) {
        return i; // i is the latency in ms
      }
    }

    return MAX_LATENCY_MS;
  }

  /**
   * Update the RPS sliding-window ring buffer.
   * Advances to a new slot if 100ms has passed since the last update.
   */
  private recordRpsTick(): void {
    const now = Date.now();
    const msSinceLast = now - this.lastRpsSlotUpdateMs;

    if (msSinceLast >= 100) {
      // Advance to next slot, wrapping around
      this.rpsSlotIndex = (this.rpsSlotIndex + 1) % RPS_WINDOW_SLOTS;
      this.rpsSlots[this.rpsSlotIndex] = 0; // clear stale data
      this.rpsSlotTimestamps[this.rpsSlotIndex] = now;
      this.lastRpsSlotUpdateMs = now;
    }

    this.rpsSlots[this.rpsSlotIndex]++;
  }

  /**
   * Compute current RPS as the sum of requests in the last 1-second window.
   * We look at slots whose timestamp is within the last 1000ms.
   */
  private computeCurrentRps(): number {
    const now = Date.now();
    const windowStartMs = now - 1000;
    let count = 0;

    for (let i = 0; i < RPS_WINDOW_SLOTS; i++) {
      if (this.rpsSlotTimestamps[i] >= windowStartMs) {
        count += this.rpsSlots[i];
      }
    }

    return count; // count = requests in the last 1 second = RPS
  }
}
