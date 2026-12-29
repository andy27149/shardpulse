# Ready-to-Post English Launch Kit (Show HN & r/Playwright)

> Every benchmark number below was measured live via `npm run benchmark` on Node v26.13.1 (see `benchmark/RESULTS.md`). Do not exaggerate—engineers verify claims immediately.

---

## 1. Show HN Post

**Title:**
`Show HN: ShardPulse – Self-hosted Playwright dynamic sharding, visual diff approval & trace viewer (75MB RAM, zero deps)`

**Body:**
Hi HN,

I've been managing software engineering teams for 20 years, and one recurring CI headache kept biting us on Playwright suites past ~200 E2E tests:

1. Playwright's built-in `--shard=1/4` splits specs statically by count/alphabetical order. When heavy billing/checkout folders cluster in one shard, 3 CI runners finish early and idle while 1 shard runs 3x longer.
2. Flaky E2E tests block PR merges daily, and downloading 500MB `trace.zip` CI artifacts just to debug one failure is painful.
3. Our traces contain staging DOM snapshots and network payloads, so uploading them to a third-party cloud SaaS wasn't an option—yet existing self-hosted options either lock on-prem behind custom Enterprise quotes (Currents.dev) or require 6GB+ RAM Java/OpenSearch stacks (ReportPortal).

So I built **ShardPulse** — an open-core, single-container self-hosted Playwright orchestrator with **zero external server npm dependencies** (built on Node's native `node:sqlite` WAL + `node:crypto` Ed25519 + pre-bundled same-origin Playwright Trace Viewer).

**What it does:**
- **Dynamic Duration-Based Sharding (LPT):** Tracks EWMA historical spec durations and leases the slowest specs first across any CI matrix (GitHub Actions, GitLab CI, CircleCI, K8s). Includes worker heartbeats + automatic stale lease recovery if a spot runner dies mid-run.
- **Self-Hosted Visual Regression Approval (Zero-Cloud Lost Pixel / Percy Replacement):** Pure-Node perceptual YIQ PNG diff engine (zero external deps) with Side-by-Side, Curtain Swipe, Onion Skin, and 1-click baseline promotion. Following Lost Pixel's April 2026 shutdown (team joined Figma, repo archived), teams can evaluate up to 25 baselines free and keep all visual baselines 100% inside their VPC without metered cloud plans.
- **Automated Flaky Quarantine:** Tracks flake rates across a rolling window, auto-quarantines chronic flakes so they don't block PR merges, and generates PR markdown reports.
- **Same-Origin Trace Viewer + Local MCP Endpoint:** Open `trace.zip` inline with zero CORS issues, or point Claude Code / Cursor at `http://internal-host:4100/mcp` to inspect failing runs and visual diffs inside your own VPC.

**Reproducible 4-worker scheduling benchmark (`npm run benchmark`, 32 simulated 1:50 time-scaled skewed specs over live HTTP leasing + SQLite WAL):**
- Static Alphabetical (`1/4..4/4`): **5,878 ms** (worker times `[5878, 1887, 564, 340]`, **36.9%** balance efficiency)
- ShardPulse Dynamic Cold Run: **3,331 ms** (**99.7%** balance, **-43.3%** wall-clock time)
- ShardPulse Dynamic LPT Warm Run: **3,172 ms** (**99.6%** balance, **-46.0%** wall-clock time)
- Idle/sharding server RSS during the run: **~75 MB** (note: real-world Playwright savings depend on duration skew and `globalSetup` overhead; use `--batch` for suites with heavy setup)

Repo & 30-second `docker compose up`: https://github.com/andy27149/shardpulse
Docs & live benchmark breakdown: https://shardpulse.dstchecker.com

Would love brutal feedback from anyone running large Playwright suites in CI—especially on sharding edge cases (test-level vs file-level splitting, Postgres vs SQLite at scale, or GitLab/Buildkite quirks).

---

## 2. r/Playwright Post

**Title:**
`Built a lightweight self-hosted Playwright dynamic sharding + flaky quarantine + trace server (75MB RAM, cuts skewed 4-worker CI time by 46%)`

**Body:**
Sharing a tool I built after getting tired of static `--shard=x/4` imbalance and downloading giant `trace.zip` artifacts from GitHub Actions.

Existing open-source self-hosted dashboards (like `playwright-reports-server`, `Kinora`, `Piwi`) are great for viewing reports, and commercial cloud tools (`Currents.dev`) do great dynamic orchestration—but I couldn't find a lightweight, self-hosted, CI-agnostic server that actually does **dynamic duration-based sharding + flaky auto-quarantine + same-origin trace viewing** without running a 6GB RAM stack or paying enterprise quotes.

**Key design choices:**
- Runs on **75 MB RAM** via `docker compose up` with **zero third-party server npm packages** (native SQLite WAL).
- **Dynamic LPT queue:** Workers join the same CI build ID and lease specs slowest-first based on historical EWMA timings, with heartbeat + stale lease recovery if a runner crashes.
- **Zero-download Trace Viewer:** Bundles `playwright-core/lib/vite/traceViewer` on the same origin as uploaded `trace.zip` files (zero CORS headaches).
- **Auto-quarantine:** Flags flaky tests over a rolling window so a known flaky test reports as quarantined instead of failing the whole PR.
- **Optional local MCP endpoint** so Claude Code / Cursor can inspect failures from your internal Docker instance.

In the repo's reproducible 4-worker benchmark (`npm run benchmark`) on a skewed 32-spec suite, static `--shard=1/4..4/4` had **36.9%** worker balance (5,878 ms) vs **99.6%** balance (3,172 ms, **-46.0%**) with ShardPulse LPT.

GitHub: https://github.com/andy27149/shardpulse
Docs: https://shardpulse.dstchecker.com

Happy to answer any architecture questions or hear what CI bottlenecks are hurting your Playwright setup most!
