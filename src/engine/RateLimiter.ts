/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * RateLimiter.ts — Token Bucket Rate Limiter
 *
 * WHY token bucket over leaky bucket?
 * ────────────────────────────────────
 * Leaky bucket outputs at a fixed rate — it can't handle bursts.
 * Token bucket allows short bursts (up to `capacity` tokens) while
 * maintaining the long-term average rate. This is exactly what we want
 * for API burst testing: we can fire a spike but it's bounded.
 *
 * WHY implement on the main thread, not per-worker?
 * ──────────────────────────────────────────────────
 * If each worker had its own bucket with rate = targetRps/concurrency,
 * the rounding errors compound (especially at low RPS). A centralised
 * bucket on the main thread is the single source of truth. Workers
 * request a token before each HTTP call via SharedArrayBuffer + Atomics.
 *
 * Implementation note:
 * ─────────────────────
 * For the current architecture (workers running async loops at full speed),
 * the rate limiter is applied by the BurstTestController at the orchestration
 * level, not per-request in the worker. This keeps the worker code simple
 * and avoids IPC overhead on the hot path.
 *
 * A future improvement would use SharedArrayBuffer so workers can self-throttle
 * without IPC. For now, the controller throttles by delaying worker start times.
 */

export class RateLimiter {
  private tokens: number;
  private readonly capacity: number;
  private lastRefillMs: number;

  /**
   * @param ratePerSecond - Token refill rate. 0 means unlimited (no limiting).
   */
  constructor(private ratePerSecond: number) {
    // Burst capacity = 1 second's worth of tokens
    // This allows brief spikes while keeping the average rate at ratePerSecond.
    this.capacity = Math.max(ratePerSecond, 1);
    this.tokens = this.capacity;
    this.lastRefillMs = Date.now();
  }

  /**
   * Update the rate (used during ramp-up).
   * Adjusting tokens in flight: we scale tokens proportionally so we don't
   * suddenly dump a burst of tokens when the rate is increased.
   */
  setRate(newRatePerSecond: number): void {
    const oldRate = this.ratePerSecond;
    this.ratePerSecond = newRatePerSecond;

    // Scale current tokens proportionally
    if (oldRate > 0) {
      this.tokens = this.tokens * (newRatePerSecond / oldRate);
    }
  }

  /**
   * Attempt to consume one token.
   * Returns immediately with the number of milliseconds to wait before the
   * next token is available. Returns 0 if a token is available now.
   *
   * WHY return a wait time instead of blocking?
   * The caller (BurstTestController) is async — it can await a sleep(waitMs)
   * without blocking the main thread's event loop. This keeps the extension
   * responsive during high-throughput tests.
   */
  acquire(): number {
    // 0 rate = unlimited — never wait
    if (this.ratePerSecond === 0) { return 0; }

    this.refill();

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0; // token available immediately
    }

    // Calculate how long until the next token arrives
    const tokensNeeded = 1 - this.tokens;
    const waitMs = (tokensNeeded / this.ratePerSecond) * 1000;
    return Math.ceil(waitMs);
  }

  /**
   * Refill tokens based on elapsed time since last refill.
   * Called before every acquire() — O(1) operation.
   */
  private refill(): void {
    const now = Date.now();
    const elapsedMs = now - this.lastRefillMs;
    const newTokens = (elapsedMs / 1000) * this.ratePerSecond;

    this.tokens = Math.min(this.capacity, this.tokens + newTokens);
    this.lastRefillMs = now;
  }
}
