# DevSurge

A production-grade, high-concurrency API load and burst testing extension running directly inside VS Code.

## What Are We Trying to Do?
DevSurge aims to bring powerful, enterprise-grade HTTP load testing directly into the developer's primary workspace (VS Code). 
Traditionally, load testing requires context switching to external tools (like JMeter, Artillery, or k6), setting up complex configuration files, or running CLI commands. DevSurge provides a visual, zero-config, native VS Code experience to instantly stress-test API endpoints and visualize their performance under load in real time.

## What Problems Are We Solving?
1. **Context Switching**: Developers often build APIs in VS Code but must leave the editor to test them under load. DevSurge keeps developers in their flow state.
2. **Setup Friction**: Modern load testing tools have steep learning curves. DevSurge offers an intuitive UI for instant testing.
3. **Black Box Metrics**: We provide real-time visibility into latency percentiles (P50, P95, P99) and request throughput (RPS), helping identify performance bottlenecks instantly.
4. **Environment Secrets**: Securely manages auth tokens using the OS-level keychain instead of leaving sensitive tokens in plaintext files on disk.

## Core Concepts
- **Concurrency**: The number of parallel workers making requests simultaneously.
- **RPS (Requests Per Second)**: The target rate of requests. We use a Token Bucket algorithm to strictly limit throughput to the specified RPS.
- **Percentiles (P50, P95, P99)**: We use High Dynamic Range (HDR) Histograms to track latencies with O(1) insertion time, giving accurate metrics without unbounded memory growth.
- **Ramp-Up**: Gradually increasing the load from 0 to the target RPS over a specified duration to prevent sudden spikes from causing immediate rejection by load balancers.

## High-Level Design (HLD)
DevSurge consists of three highly isolated execution contexts:
1. **VS Code Extension Host (Node.js)**: Manages the extension lifecycle, handles VS Code commands, and orchestrates the tests.
2. **Webview UI (Chromium)**: A sandboxed React application running in an iframe that provides the dashboard, charts, and form controls.
3. **Worker Pool (Node.js `worker_threads`)**: Dedicated background threads that perform the actual HTTP requests without blocking the Extension Host or UI.

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  VS Code Extension Host (Node.js)                                       │
│                                                                         │
│   ┌─────────────┐    commands    ┌──────────────────┐                   │
│   │ extension.ts│ ─────────────► │ BurstTestPanel   │                   │
│   │ (activate)  │                │ (Webview UI)     │                   │
│   └──────┬──────┘                └────────┬─────────┘                   │
│          │                                │ postMessage (typed msgs)    │
│          ▼ creates                        │                             │
│   ┌─────────────────────┐  spawns   ┌─────▼──────────────────────────┐  │
│   │ BurstTestController │ ─────────►│ Worker Thread #0 (worker.js)   │  │
│   │                     │           │ - undici Pool                  │  │
│   │ - RateLimiter       │  spawns   │ - async request loop           │  │
│   │ - StatsAggregator   │ ─────────►│ Worker Thread #1 (worker.js)   │  │
│   │                     │           │ ...                            │  │
│   │                     │  spawns   │ Worker Thread #N (worker.js)   │  │
│   └──────────┬──────────┘ ─────────►└───────────┬────────────────────┘  │
│              │                                   │                      │
│              │◄──────── result / done / error ───┘ (worker_threads IPC) │
│              │                                                          │
│   ┌──────────▼──────────┐                                               │
│   │  ProfileStorage     │                                               │
│   │  WorkspaceState     │  (non-sensitive config)                       │
│   │  SecretStorage      │  (tokens, passwords — OS keychain)            │
│   └─────────────────────┘                                               │
└─────────────────────────────────────────────────────────────────────────┘
```

## How It Works Technically

### 1. Worker Threads for Accuracy
We use Node.js `worker_threads` instead of standard `async/await` on the main thread. If we fired 200 concurrent `fetch()` requests on the single-threaded Node.js event loop, it would saturate the loop. Measured latency would reflect "time waiting for the event loop" rather than actual server response time.
By spinning up N workers (each managing M connections), each group of connections gets its own event loop, completely isolating measurement noise and preventing the UI/Extension from freezing.

### 2. High-Performance HTTP (`undici`)
Workers use `undici` (Node.js's official low-level HTTP/1.1 client). Each worker maintains a persistent `undici.Pool`. This reuses TCP connections across requests, eliminating the 3-way handshake overhead. 10 workers × 10 connections = 1000 persistent connections directly to the target API.

### 3. Token Bucket Rate Limiting
To enforce target RPS, we implement a central Token Bucket `RateLimiter` in the Extension Host. It refills tokens at a fixed rate, ensuring the global throughput matches the exact user settings. During ramp-up, the refill rate scales linearly.

### 4. O(1) HDR Statistics Aggregation
Aggregating 60,000 requests per minute into percentiles (P99, P95) using standard array sorting `O(n log n)` is too slow and leaks memory.
Instead, we use an HDR (High Dynamic Range) Histogram—a fixed-size `Uint32Array` (30,001 buckets for 1ms to 30s). When a request finishes with `X` ms latency, we just increment `histogram[X]`. This makes recording O(1) and memory usage perfectly flat (~120KB per test), allowing us to rapidly compute accurate metrics every 500ms.

### 5. Two-Tier Profile Persistence
Test configurations are saved across sessions:
* **WorkspaceState**: Saves benign metadata (URL, RPS, body payload) to a JSON file on disk.
* **SecretStorage**: Automatically intercepts API keys, Bearer tokens, and Basic Auth passwords and delegates them to the native OS Keychain (macOS Keychain, Windows Credential Manager). They are injected into the Worker threads strictly at runtime.

### 6. Bidirectional RPC (Remote Procedure Call)
The Extension Host and Webview UI communicate purely via a type-safe `postMessage` bridge. When the user clicks "Start", the React UI fires a `startRun` message. The Extension Host spins up workers and replies with `statsUpdate` every 500ms, triggering Chart.js to re-render latency graphs in real-time.
