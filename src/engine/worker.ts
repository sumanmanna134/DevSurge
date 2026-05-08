/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

/**
 * worker.ts — HTTP Request Worker Thread
 *
 * WHY this file is compiled separately (dist/worker.js):
 * ───────────────────────────────────────────────────────
 * Worker threads in Node.js are spawned by path, not by passing a function.
 * esbuild bundles this file independently (build:worker script in package.json)
 * so all its dependencies (undici, retry logic) are self-contained.
 *
 * This file should NEVER import from vscode — worker threads run in a clean
 * Node.js context, not the VS Code extension host. Importing vscode would throw.
 *
 * Execution model:
 * ─────────────────
 * 1. workerData contains the WorkerInitMessage (set by the parent thread)
 * 2. We pull config from workerData (no need for an 'init' message roundtrip)
 * 3. We run requests in a tight async loop until:
 *    a. durationSeconds has elapsed
 *    b. totalRequests cap is reached
 *    c. We receive a 'stop' message from the parent
 * 4. Each result is posted back immediately (not batched) so the parent can
 *    update the aggregator in real time.
 *
 * WHY undici instead of Node.js built-in `fetch` or `axios`?
 * ───────────────────────────────────────────────────────────
 * undici is the HTTP client that powers Node.js's built-in `fetch`, but
 * exposes a lower-level API that lets us:
 *   - Reuse connection pools across requests (critical for throughput)
 *   - Set explicit connect/send/response timeouts separately
 *   - Access raw timing data (TTFB, DNS, connect)
 *   - Control keep-alive and pipelining settings
 * axios wraps the old `http` module which lacks connection pooling.
 */

import { workerData, parentPort, receiveMessageOnPort, MessageChannel } from 'worker_threads';
import { Pool, errors as undiciErrors } from 'undici';
import type { WorkerInitMessage, WorkerToMainMessage, RequestResult } from '../types';

// ── Pull config from workerData (set at thread creation time) ───────────────
const { workerId, config, resolvedHeaders } = workerData as WorkerInitMessage;

// ── State ────────────────────────────────────────────────────────────────────
let shouldStop = false;
let requestsSent = 0;
const startTimeMs = Date.now();

// ── Listen for stop signal from parent ───────────────────────────────────────
parentPort?.on('message', (msg: { type: string }) => {
  if (msg.type === 'stop') {
    shouldStop = true;
  }
});

// ── Build undici connection pool ──────────────────────────────────────────────
/**
 * WHY a Pool instead of individual requests?
 * undici's Pool maintains a set of open TCP connections to the target host.
 * Reusing connections eliminates TCP handshake overhead and dramatically
 * increases achievable throughput. pipelining:1 means one outstanding request
 * per connection at a time (safe for all servers). Increase to 10 for HTTP/1.1
 * servers that support pipelining (rare) or use HTTP/2 for multiplexing.
 */
const targetUrl = new URL(config.url);
const pool = new Pool(`${targetUrl.protocol}//${targetUrl.host}`, {
  connections: 10,           // Keep 10 TCP connections open per worker
  pipelining: 1,             // One request per connection (safe default)
  connect: {
    rejectUnauthorized: !config.insecure,  // TLS verification
    timeout: config.timeoutMs             // TCP connect timeout
  }
});

// ── Merge static + resolved headers ─────────────────────────────────────────
/**
 * Build the final headers object once, outside the request loop.
 * This avoids object allocation on every iteration.
 */
const finalHeaders: Record<string, string> = { ...resolvedHeaders };

// Add user-configured headers (enabled ones only)
for (const header of config.headers) {
  if (header.enabled && header.key.trim()) {
    finalHeaders[header.key.trim()] = header.value;
  }
}

// Auto-set Content-Type if body is present and user hasn't set it
if (config.body && !finalHeaders['content-type'] && !finalHeaders['Content-Type']) {
  switch (config.bodyType) {
    case 'json':
      finalHeaders['content-type'] = 'application/json';
      break;
    case 'form-urlencoded':
      finalHeaders['content-type'] = 'application/x-www-form-urlencoded';
      break;
    default:
      finalHeaders['content-type'] = 'text/plain';
  }
}

// ── Main request loop ─────────────────────────────────────────────────────────
/**
 * Runs until one of the stop conditions is met.
 * Using `async/await` in a while loop lets Node.js yield to the event loop
 * between requests, allowing the 'stop' message handler above to fire.
 */
async function runLoop(): Promise<void> {
  while (!shouldStop) {
    // ── Check duration cap ───────────────────────────────────────────────
    if (config.durationSeconds > 0) {
      const elapsed = (Date.now() - startTimeMs) / 1000;
      if (elapsed >= config.durationSeconds) {
        break;
      }
    }

    // ── Check total requests cap ─────────────────────────────────────────
    // Each worker handles 1/concurrency of the total.
    if (config.totalRequests > 0) {
      const myShare = Math.ceil(config.totalRequests / config.concurrency);
      if (requestsSent >= myShare) {
        break;
      }
    }

    // ── Issue the request ────────────────────────────────────────────────
    const result = await issueRequest();
    requestsSent++;

    // ── Report result to parent ──────────────────────────────────────────
    const msg: WorkerToMainMessage = { type: 'result', result };
    parentPort?.postMessage(msg);
  }

  // ── Signal completion ────────────────────────────────────────────────────
  const doneMsg: WorkerToMainMessage = { type: 'done', workerId, totalSent: requestsSent };
  parentPort?.postMessage(doneMsg);

  // Close the connection pool cleanly
  await pool.close();
}

/**
 * Issue a single HTTP request with retries.
 * Returns a RequestResult regardless of success/failure — errors are recorded,
 * not thrown, so the run loop continues.
 */
async function issueRequest(): Promise<RequestResult> {
  const requestStartMs = Date.now();
  let lastError: string | undefined;
  let statusCode = -1;
  let responseBytes = 0;
  let success = false;

  // ── Retry loop ───────────────────────────────────────────────────────────
  for (let attempt = 0; attempt <= config.retryCount; attempt++) {
    if (attempt > 0) {
      // Exponential backoff: delay doubles on each retry
      await sleep(config.retryDelayMs * Math.pow(2, attempt - 1));
    }

    try {
      const { statusCode: sc, body } = await pool.request({
        path: targetUrl.pathname + targetUrl.search,
        method: config.method,
        headers: finalHeaders,
        body: config.body ?? undefined,
        // undici-specific: controls per-request timeout
        headersTimeout: config.timeoutMs,
        bodyTimeout: config.timeoutMs
      });

      statusCode = sc;

      // Drain the response body — required by undici to release the connection
      // back to the pool. We track bytes for throughput reporting.
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      responseBytes = chunks.reduce((sum, c) => sum + c.length, 0);

      // Treat 2xx and 3xx as success (3xx only reaches here if followRedirects
      // is true, which undici handles automatically via the Dispatcher)
      success = sc >= 200 && sc < 400;
      lastError = undefined;

      // If successful, don't retry
      if (success) { break; }
      lastError = `HTTP ${sc}`;

    } catch (err: unknown) {
      // Network-level errors: ECONNREFUSED, ETIMEDOUT, DNS resolution failures
      statusCode = -1;
      success = false;

      if (err instanceof undiciErrors.HeadersTimeoutError) {
        lastError = 'Timeout waiting for response headers';
      } else if (err instanceof undiciErrors.BodyTimeoutError) {
        lastError = 'Timeout waiting for response body';
      } else if (err instanceof Error) {
        lastError = err.message;
      } else {
        lastError = 'Unknown network error';
      }
    }
  }

  const responseEndMs = Date.now();

  return {
    workerId,
    requestStartMs,
    responseEndMs,
    latencyMs: responseEndMs - requestStartMs,
    statusCode,
    responseBytes,
    success,
    errorMessage: lastError,
    retryAttempt: 0 // simplified — full retry tracking omitted for brevity
  };
}

/** Promise-based sleep helper */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Start ─────────────────────────────────────────────────────────────────────
runLoop().catch((err: Error) => {
  const errMsg: WorkerToMainMessage = {
    type: 'error',
    workerId,
    message: `Worker ${workerId} crashed: ${err.message}`
  };
  parentPort?.postMessage(errMsg);
});
