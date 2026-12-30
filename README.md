# ShardPulse

**Self-hosted Playwright dynamic sharding orchestrator, visual regression diff approval (zero-cloud replacement for shut-down Lost Pixel and metered cloud tools), flaky test auto-quarantine, embedded same-origin Trace Viewer, and private local MCP server — in one lightweight Docker container with zero external server runtime npm dependencies.**

- **Website & Interactive Preview:** https://shardpulse.dev
- **Quickstart Docs:** https://shardpulse.dev/docs
- **Container Image (`amd64` + `arm64`):** `ghcr.io/andy27149/shardpulse:latest`
- **Playwright Client (MIT):** `npm install -D @shardpulse/playwright`

---

## Why ShardPulse Exists

When your Playwright E2E suite grows past 150–500 tests:
1. **Static `--shard=x/y` wastes CI minutes:** Playwright splits specs statically by count/order. When heavy modules (`01-billing/`, `checkout/`) cluster in one shard, other CI runners finish early and sit idle.
2. **Flaky tests block PR merges:** One intermittent timing or network flake wastes hours of engineering triage per week.
3. **Traces & screenshots contain sensitive staging data:** Playwright `trace.zip` and full-page screenshots expose staging DOM snapshots and cookies. Following Lost Pixel's April 2026 shutdown (as its founding team joined Figma, with its repo archived), remaining commercial visual-diff tools (`Percy`, `Chromatic`) offer free tiers up to 5k snapshots/mo and metered cloud paid tiers starting at \$179–\$199+/mo.

ShardPulse runs **100% inside your own VPC / Docker host** with **zero telemetry**, **zero third-party server runtime npm dependencies** (including a pure-Node perceptual YIQ PNG diff engine), and **flat per-instance commercial pricing** (unlimited seats and unlimited test runs).

---

## Reproducible 4-Worker Scheduling Benchmark (`npm run benchmark`)

Measured over **32 simulated skewed spec timings (1:50 time-scaled)** dispatched via real HTTP leasing against SQLite WAL (full log in [`benchmark/RESULTS.md`](benchmark/RESULTS.md)):

| Mode | Wall-Clock Time | Per-Worker Times (ms) | Balance Efficiency | Speedup vs Static |
| :--- | ---: | :--- | ---: | ---: |
| **Static Alphabetical (`1/4..4/4`)** | **5,870 ms** | `[5870, 1888, 550, 330]` | 36.8% | Baseline |
| **ShardPulse Dynamic (Cold Run #1)** | **2,279 ms** | `[2279, 2226, 2234, 2231]` | 98.4% | **-61.2%** |
| **ShardPulse Dynamic LPT (Warm Run #2)** | **2,214 ms** | `[2209, 2214, 2211, 2209]` | **99.9%** | **-62.3%** |

*Measured idle/sharding server RSS during benchmark: **~77 MB**.*  
*(Note: Specs use deterministic 1:50 time-scaled delays so anyone can verify the scheduling math in ~12 seconds. Real-world savings depend on suite duration skew and `globalSetup` overhead; pass `--batch 2` or `--batch 3` to `shardpulse-run` to execute multiple leased specs per Playwright process.)*

---

## 5-Second Local Interactive Demo

See a pre-seeded 4-worker Dynamic LPT shard timeline, flaky quarantine board, and live Curtain-Swipe PNG visual diffs immediately (zero `npm install` needed on Node >= 22.13):

```bash
npm run demo
# Opens seeded dashboard at http://127.0.0.1:4100
```

Or run the full test suite and scheduling benchmark:

```bash
npm test && npm run benchmark
```

## 30-Second Production Docker Quickstart

```bash
docker run -d --name shardpulse \
  -p 4100:4100 \
  -v shardpulse_data:/data \
  -e SHARDPULSE_API_TOKEN=change-me-in-production \
  ghcr.io/andy27149/shardpulse:latest
# Dashboard, Visual Diff UI & same-origin Trace Viewer: http://localhost:4100
```

*(Container runs as non-root UID/GID `1001:1001`; if using a host bind mount instead of a named volume, run `chown -R 1001:1001 ./your-data-dir`.)*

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

Run standalone without sharding:

```bash
SHARDPULSE_URL=http://localhost:4100 SHARDPULSE_API_TOKEN=change-me-in-production npx playwright test
```

### Replace Static Sharding in GitHub Actions / GitLab CI / CircleCI

```bash
npx shardpulse-run --server "$SHARDPULSE_URL" --batch auto
```

`--batch auto` (default) keeps heavy specs solo so they parallelize immediately across workers, while packing fast specs into one Playwright invocation to eliminate per-spec Chromium cold-start overhead.

### Drop-In GitHub PR Report Comment Action

```yaml
- uses: andy27149/shardpulse/.github/actions/pr-comment@main
  with:
    server-url: ${{ secrets.SHARDPULSE_URL }}
    api-token: ${{ secrets.SHARDPULSE_API_TOKEN }}
```

### Self-Hosted Visual Regression Testing

```ts
import { captureVisualSnapshot } from '@shardpulse/playwright/visual';

test('checkout summary matches approved baseline', async ({ page }) => {
  await page.goto('/checkout');
  await captureVisualSnapshot(page, 'checkout-summary', { fullPage: true });
});
```

Or attach PNGs via Playwright's native `testInfo.attach('visual:checkout-summary', { body: await page.screenshot(), contentType: 'image/png' })` and review diffs side-by-side, with curtain-swipe or onion-skin overlay, right inside your self-hosted dashboard.

### Safe Backups & Upgrades (SQLite WAL)

> **Never `cp` a live `shardpulse.sqlite` file** while the container is running (WAL mode keeps recent frames in `.sqlite-wal`). Use an online `VACUUM INTO` snapshot or pause the container briefly to archive `/data`:

```bash
# Consistent online DB snapshot (zero downtime)
docker exec shardpulse node --disable-warning=ExperimentalWarning -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/data/shardpulse.sqlite');
  db.exec(\"VACUUM INTO '/data/shardpulse-backup.sqlite'\");
  db.close();
"
docker cp shardpulse:/data/shardpulse-backup.sqlite ./shardpulse-backup.sqlite
docker exec shardpulse rm -f /data/shardpulse-backup.sqlite
```

For full SQLite + PNG/trace artifact backups and rollback steps, see [shardpulse.dev/docs#step-8](https://shardpulse.dev/docs#step-8).

---

## Open-Core Licensing (Flat Per Instance — Unlimited Seats & Test Runs)

- **MIT License ([`LICENSE`](LICENSE)):** `@shardpulse/playwright` client, server core (`server/src/*.mjs`), `billing/`, `scripts/`, `web/`, and `benchmark/`.
- **ShardPulse EE Commercial License ([`server/src/ee/LICENSE`](server/src/ee/LICENSE)):** Commercial modules under `server/src/ee/` (free for personal, evaluation, and internal commercial use within Community limits; requires Team or Business key beyond limits).
- **Third-Party Notices:** See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) (includes Apache-2.0 attribution for Playwright Trace Viewer bundled in the Docker image).

| Tier | Price | Included Features |
| :--- | :--- | :--- |
| **Community (Free Core)** | **\$0 Forever** | 1 self-hosted instance, SQLite WAL, embedded same-origin Trace Viewer, PR Markdown API, **Visual Diff approval (up to 25 baselines / instance)**, up to 2 projects & 2 concurrent workers |
| **Team** | **\$99/mo** | 1 self-hosted instance, unlimited projects, seats & concurrent workers, **Dynamic LPT Duration Sharding**, **Flaky Auto-Quarantine**, **Self-Hosted Visual Diff (up to 500 baselines / instance)**, **Private Local MCP Server**, offline Ed25519 license |
| **Business** | **\$249/mo** | Everything in Team + **Unlimited Visual Baselines**, **up to 5 self-hosted instances**, air-gapped offline Ed25519 license, priority 24h email SLA |

---

## Trademark Disclaimer

ShardPulse is an independent third-party product and is not affiliated with, endorsed by, or sponsored by Microsoft Corporation. Playwright is a trademark of Microsoft Corporation. All other product names and trademarks are the property of their respective owners.
