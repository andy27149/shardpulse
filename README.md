# ShardPulse

**Self-hosted Playwright dynamic sharding orchestrator, flaky test auto-quarantine, self-hosted visual regression approval (zero-cloud Lost Pixel / Percy replacement), embedded zero-download Trace Viewer, and private MCP server — in a single <100 MB RAM Docker container with zero external server npm dependencies.**

- **Website & Docs:** https://shardpulse.dstchecker.com
- **Container Image:** `ghcr.io/andy27149/shardpulse:latest`

---

## Why ShardPulse Exists

When your Playwright E2E suite grows past 150–500 tests:
1. **Static `--shard=x/y` wastes CI minutes:** Playwright splits specs statically by file count. If heavy modules (`01-billing/`, `checkout/`) cluster in Shard 1, three CI runners finish early and sit idle while Shard 1 runs 3x longer.
2. **Flaky tests block PR merges:** One intermittent 3DS or animation flake wastes hours of senior engineering time per week.
3. **Traces & screenshots contain sensitive staging data:** Playwright `trace.zip` and full-page screenshots expose staging DOM snapshots, UI copy, and cookies. Regulated teams cannot upload traces or screenshots to cloud SaaS—and with Lost Pixel shutting down in April 2026, remaining commercial visual-diff tools (`Percy`, `Chromatic`, `Applitools`) charge \$179–\$667+/mo cloud-only per screenshot.

ShardPulse runs **100% inside your own VPC / Docker host** with **zero telemetry**, **zero third-party runtime npm dependencies** (including a pure-Node YIQ perceptual PNG pixel-diff engine), and **flat per-instance commercial pricing** (no per-seat tax, no per-screenshot or per-test overage bills).

---

## Real Measured Benchmark (Reproducible via `npm run benchmark`)

Measured live on Node `v26.13.1` across **4 concurrent CI workers** executing a **32-spec skewed E2E suite** over real HTTP leasing against SQLite WAL (full log in [`benchmark/RESULTS.md`](benchmark/RESULTS.md)):

| Mode | Wall-Clock Time | Per-Worker Times (ms) | Balance Efficiency | Speedup vs Static |
| :--- | ---: | :--- | ---: | ---: |
| **Playwright Static (`--shard=1/4..4/4`)** | **5,878 ms** | `[5878, 1887, 564, 340]` | 36.9% | Baseline |
| **ShardPulse Dynamic (Cold Run #1)** | **3,331 ms** | `[3327, 3309, 3320, 3309]` | 99.7% | **-43.3%** |
| **ShardPulse Dynamic LPT (Warm Run #2)** | **3,172 ms** | `[3172, 3164, 3142, 3162]` | **99.6%** | **-46.0%** |

*Measured server RSS during the 4-worker benchmark: **75 MB**.*  
*(Specs are scaled 1:50 in wall-clock time so the benchmark completes in ~15 seconds; on real 10s–45s Playwright browser specs, the ~30 ms HTTP lease overhead becomes <0.3% of runtime.)*

---

## 30-Second Self-Hosted Quickstart

```bash
docker compose up -d
# Dashboard & same-origin Trace Viewer: http://localhost:4100
```

Or run locally with Node >= 22.13 (zero `npm install` needed for the server!):

```bash
npm start
npm test
npm run benchmark
```

### Wire Into Playwright (`playwright.config.ts`)

```ts
reporter: [
  ['list'],
  ['@shardpulse/playwright/reporter', {
    serverUrl: process.env.SHARDPULSE_URL,
    apiToken: process.env.SHARDPULSE_API_TOKEN,
  }],
],
```

### Replace Static Sharding in GitHub Actions / GitLab CI / CircleCI

```bash
npx shardpulse-run --server "$SHARDPULSE_URL"
```

---

### Self-Hosted Visual Regression Testing (Drop-In Lost Pixel / Percy Replacement)

```ts
import { captureVisualSnapshot } from '@shardpulse/playwright/visual';

test('checkout summary matches approved baseline', async ({ page }) => {
  await page.goto('/checkout');
  await captureVisualSnapshot(page, 'checkout-summary', { fullPage: true });
});
```

Or attach PNGs via Playwright's native `testInfo.attach('visual:checkout-summary', { body: await page.screenshot(), contentType: 'image/png' })` and review diffs side-by-side, with curtain-swipe or onion-skin overlay, right inside your self-hosted dashboard.

---

## Open-Core Licensing (Flat Per Instance — Unlimited Seats & Test Runs)

| Tier | Price | Included Features |
| :--- | :--- | :--- |
| **Community (MIT)** | **\$0 Forever** | Self-hosted Docker, SQLite WAL, embedded same-origin Trace Viewer, run history, up to 2 projects |
| **Team** | **\$99/mo** (or \$990/yr) | Unlimited projects, **Dynamic LPT Duration Sharding**, **Flaky Auto-Quarantine**, **Self-Hosted Visual Diff Approval (up to 500 baselines)**, PR Markdown Summaries, **Private Local MCP Server** for Claude Code / Cursor |
| **Business** | **\$249/mo** (or \$2,490/yr) | Everything in Team + **Unlimited Visual Baselines**, SAML/OIDC SSO, RBAC, Audit Logs, **Air-Gapped Offline Ed25519 License Key** |

---

## Architecture Highlights

- **Zero Supply-Chain Bloat:** Server and Billing services use only Node built-in modules (`node:sqlite`, `node:http`, `node:crypto`, `node:fs`).
- **Crash-Resilient Sharding:** Atomic SQLite `BEGIN IMMEDIATE` leases + worker heartbeats automatically reclaim specs from crashed/spot-preempted CI runners so tests are never silently skipped.
- **Same-Origin Trace Viewer:** Bundles `playwright-core/lib/vite/traceViewer` inside the Docker image and serves traces from the same origin—zero CORS errors, zero external CDN requests.
- **Offline Ed25519 Licenses:** Commercial licenses verify cryptographically in-process with zero phone-home requests.
