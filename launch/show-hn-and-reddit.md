# Ready-to-Post English Launch Kit (Show HN & r/Playwright)

> Every benchmark number below was measured live via `npm run benchmark` (see `benchmark/RESULTS.md`: 32 simulated 1:50 time-scaled skewed specs dispatched over real HTTP leasing + SQLite WAL). Do not exaggerate—engineers verify claims immediately.

---

## 1. Show HN Post

**Title:**
`Show HN: ShardPulse – Self-hosted Playwright dynamic sharding, visual diff approval & trace viewer (~77MB idle RAM, zero server deps)`

**Body:**
Hi HN,

I've been managing software engineering teams for 20 years, and one recurring CI headache kept biting us on Playwright suites past ~200 E2E tests:

1. Playwright's built-in `--shard=1/4` splits specs statically by count/alphabetical order. When heavy billing/checkout folders cluster in one shard, other CI runners finish early and idle while 1 shard runs 3x longer.
2. Flaky E2E tests block PR merges daily, and downloading 500MB `trace.zip` CI artifacts just to debug one failure is painful.
3. Our traces and staging screenshots contain sensitive DOM snapshots and API payloads, so uploading them to third-party cloud SaaS wasn't an option—yet self-hosted enterprise options sit behind custom quotes, legacy OSS servers need 6GB+ Java/OpenSearch stacks, and Lost Pixel shut down in April 2026 as its team joined Figma.

So I built **ShardPulse** — an open-core, single-container self-hosted Playwright orchestrator with **zero external server runtime npm dependencies** (built on Node's native `node:sqlite` WAL + `node:crypto` Ed25519 + pure-Node perceptual YIQ PNG diffing + pre-bundled same-origin Playwright Trace Viewer).

**What it does:**
- **Dynamic Duration-Based Sharding (LPT + Smart `--batch auto`):** Tracks EWMA historical spec durations and leases the slowest specs first across any CI matrix (GitHub Actions, GitLab CI, CircleCI, K8s). Smart `--batch auto` (default) keeps heavy specs solo so they parallelize immediately while automatically packing fast specs into one Playwright invocation to avoid per-spec Chromium cold-start overhead—plus worker heartbeats & stale lease recovery if a spot runner dies mid-run.
- **Self-Hosted Visual Regression Approval:** Pure-Node perceptual YIQ PNG diff engine with Side-by-Side, Curtain Swipe, Onion Skin, and 1-click baseline approval—zero screenshots leaving your VPC.
- **Automated Flaky Quarantine + Same-Origin Trace Viewer + Drop-In PR Comment Action + Local MCP:** Auto-quarantines chronic flakes, opens `trace.zip` inline same-origin, posts idempotent PR summary comments via `andy27149/shardpulse/.github/actions/pr-comment@main`, and exposes a private `/mcp` endpoint for Claude Code / Cursor.

**Open-core licensing (transparent upfront):**
- **Community ($0 forever, including internal commercial use):** MIT server core + MIT `@shardpulse/playwright` client, same-origin Trace Viewer, up to 2 projects, 2 concurrent sharding workers, and 25 visual baselines per instance.
- **Team ($99/mo flat per instance) / Business ($249/mo up to 5 instances):** Commercial `server/src/ee/` license unlocking unlimited concurrent workers + LPT sharding, flaky auto-quarantine, local MCP, and 500 / unlimited visual baselines via offline Ed25519 keys.

**Two reproducible benchmarks (full transparency):**
1. **Real Chromium + Fresh-Docker CI E2E (`scripts/ci-fresh-docker-e2e.mjs`, 6 genuinely skewed browser specs, 2 workers, GitHub Actions run `52779347064`):**
   - Static `1/2..2/2`: **10,829 ms** (`shard1=10,829ms`, `shard2=2,237ms`)
   - ShardPulse `--batch auto` Cold Run: **9,833 ms** (`w1=9,833ms`, `w2=9,756ms`, **-9.2%**)
   - ShardPulse `--batch auto` Warm Run: **8,682 ms** (`w1=8,682ms`, `w2=7,004ms`, **80.7%** min/max balance, **-19.8%** real Chromium speedup!)
   - *(Note: On even smaller suites with `<2s` specs, forcing `--batch 1` hurts because of Chromium cold-start overhead—that's exactly why we ship `--batch auto` by default.)*
2. **4-worker scheduling math benchmark (`npm run benchmark`, 32 simulated 1:50 time-scaled skewed specs over live HTTP leasing + SQLite WAL):**
   - Static Alphabetical (`1/4..4/4`): **5,870 ms** (worker times `[5870, 1888, 550, 330]`, **36.8%** balance efficiency)
   - ShardPulse Dynamic Cold Run: **2,279 ms** (**98.4%** balance, **-61.2%** wall-clock time)
   - ShardPulse Dynamic LPT Warm Run: **2,214 ms** (**99.9%** balance, **-62.3%** wall-clock time)
   - Measured idle/sharding server RSS during the run: **~77 MB**.

Try the 5-second seeded demo locally (`npm run demo`) or pull the `amd64`/`arm64` container:
- GitHub: https://github.com/andy27149/shardpulse
- Interactive Preview & Docs: https://shardpulse.dev

Would love brutal feedback from anyone running large Playwright suites in CI—especially on sharding edge cases (test-level vs file-level splitting, `globalSetup` batching, or GitLab/Buildkite quirks).

*(Independent third-party project; Playwright is a trademark of Microsoft Corporation.)*

---

## 2. r/Playwright Post

**Title:**
`Built a lightweight self-hosted Playwright dynamic sharding + visual diff approval + trace server (~77MB idle RAM, open-core)`

**Body:**
Sharing a tool I built after getting tired of static `--shard=x/4` imbalance, downloading giant `trace.zip` CI artifacts, and losing Lost Pixel in April 2026 for self-hosted visual regression approval.

Free open-source viewers (like `Kinora` or `playwright-reports-server`) are great for viewing static reports, and cloud tools (`Currents.dev`, `Percy`, `Chromatic`) are solid if you're fine uploading staging data to external clouds—but I wanted one lightweight self-hosted container that handles **dynamic duration-based sharding + visual diff approval + flaky quarantine + same-origin traces** inside our own VPC.

**Key design choices:**
- Runs on **~77 MB idle/sharding RAM** via a single `amd64`/`arm64` Docker container with **zero third-party server runtime npm dependencies** (Node 24 native SQLite WAL).
- **Dynamic LPT queue + smart `--batch auto` (default):** Workers lease slowest specs first based on EWMA timings, keep heavy specs solo so they parallelize immediately, pack fast specs into one Playwright invocation to kill Chromium cold-start overhead, and reclaim stale leases if a spot runner dies.
- **Self-hosted Visual Diff Approval:** Pure-Node YIQ perceptual PNG diffing with Side-by-Side, Curtain Swipe, Onion Skin, and 1-click baseline promotion.
- **Zero-download Trace Viewer + drop-in GitHub PR Comment Action + optional local MCP endpoint** for Claude Code / Cursor.

**Open-core note (full transparency):**
The Playwright client (`@shardpulse/playwright`) and server core are MIT, with a free forever Community tier (2 projects, 2 concurrent workers, 25 visual baselines, same-origin Trace Viewer). Commercial modules in `server/src/ee/` (unlimited workers + LPT, auto-quarantine, local MCP, 500+ visual baselines) are $99/mo flat per instance via offline Ed25519 keys.

**Real numbers (zero smoke & mirrors):**
- **Real Chromium + Fresh-Docker CI E2E (6 skewed browser specs, 2 workers, run `52779347064`):** static `1/2..2/2` took **10,829 ms** (`10,829ms` vs `2,237ms`) vs **8,682 ms** with `--batch auto` (**-19.8%** real speedup, **80.7%** min/max balance).
- **4-worker scheduling benchmark (`npm run benchmark`, 32 simulated 1:50 time-scaled specs over live HTTP leasing + SQLite WAL):** **36.8%** static balance (5,870 ms) vs **99.9%** balance (2,214 ms, **-62.3%**) with ShardPulse LPT.

You can run `npm run demo` for a 5-second seeded local tour with live visual diffs and shard timelines:
- GitHub: https://github.com/andy27149/shardpulse
- Interactive Preview & Docs: https://shardpulse.dev

Happy to answer any architecture questions or hear what CI bottlenecks are hurting your Playwright setup most!

*(Independent third-party project; Playwright is a trademark of Microsoft Corporation.)*
