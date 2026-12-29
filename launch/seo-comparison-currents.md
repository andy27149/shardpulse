# Self-Hosted Currents.dev Alternative (2026): Dynamic Playwright Sharding + Visual Diff Inside Your Own VPC

If your Playwright suite has grown past 150–500 E2E tests and you searched for a **self-hosted Currents.dev alternative**, you usually hit one of two walls:

1. **Cloud-first SaaS (`Currents.dev`, `Percy`, `Chromatic`)** requires uploading Playwright `trace.zip` files and staging screenshots (containing full DOM snapshots, cookies, and API payloads) to third-party servers—or jumping to custom Enterprise self-hosted quotes.
2. **Legacy or heavy open-source stacks (`ReportPortal`, `Allure TestOps`)** either charge per seat (`$39/seat/mo` for Allure TestOps; Allure Report CLI is OSS) or require 6 GB+ RAM multi-service clusters (`Java + OpenSearch + RabbitMQ` for ReportPortal) without dynamic Playwright CI sharding.

**ShardPulse** is a single-container (`~77 MB` idle/sharding RSS, zero external server runtime npm dependencies) self-hosted Playwright orchestrator with **dynamic LPT sharding**, **self-hosted visual regression approval**, **flaky auto-quarantine**, **same-origin Trace Viewer**, and a **private local MCP endpoint**—for a flat **\$99/mo per instance** (unlimited seats and test runs).

---

## Side-by-Side Comparison (Verified Dec 2026)

| Capability | **ShardPulse Team (\$99/mo)** | **Currents.dev** | **Allure TestOps** | **ReportPortal** | **TraceLoom** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Self-Hosted Price (25 Devs)** | **\$99/mo flat** (1 instance; \$0 Community up to 2 workers / 25 visual baselines) | Cloud from \$49/mo; Self-Hosted: Enterprise quote | ~\$975/mo (\$39/seat; Allure Report CLI is OSS) | \$0 OSS (Apache-2.0) / \$10k+/yr Enterprise | \$0 Free / Paid from \$79/mo (+ AWS EC2 costs) |
| **Dynamic CI Sharding** | **Yes (EWMA LPT + crash recovery + `--batch`)** | Yes | No | No | Yes (AWS EC2 Spot only) |
| **Self-Hosted Visual Diff Approval** | **Yes (up to 500 baselines / instance; Unlimited on Business)** | Screenshot diff viewer (no self-hosted approval UI) | No | No | No |
| **Flaky Auto-Quarantine** | **Yes (non-blocking PR merges)** | Flaky analytics | Manual | Manual / ML rules | No |
| **Zero-Download Trace Viewer** | **Yes (same-origin bundled)** | Yes (Cloud) | Separate plugin | No | S3 / BYOC |
| **Local Private MCP (AI Agents)** | **Yes (`/mcp` inside VPC)** | Cloud MCP | No | No | No |
| **Footprint** | **1 container (~77 MB idle/sharding RSS)** | Cloud SaaS / Enterprise | Multi-service | 6 GB+ (Java + OpenSearch + RabbitMQ) | AWS EC2 Spot fleet |

*Competitor pricing and features verified as of December 2026 and subject to vendor changes.*

---

## Reproducible 4-Worker Scheduling Benchmark (`npm run benchmark`)

On our 32-spec simulated skewed scheduling benchmark (1:50 time-scaled delays over live HTTP leasing + SQLite WAL, see `benchmark/RESULTS.md`), ShardPulse cuts wall-clock time from **5,870 ms** (36.8% balance under static alphabetical splitting) down to **2,214 ms** (**99.9% balance, -62.3%**). Real-world savings depend on suite duration skew and `globalSetup` cost (use `--batch 2` or `--batch 3` to amortize setup).

## 30-Second Self-Hosted Quickstart

```bash
docker run -d --name shardpulse \
  -p 4100:4100 \
  -v shardpulse_data:/data \
  -e SHARDPULSE_API_TOKEN=change-me-in-production \
  ghcr.io/andy27149/shardpulse:latest
```

Wire `@shardpulse/playwright` in `playwright.config.ts` and replace static `--shard=x/y` in CI with:

```bash
npx shardpulse-run --server "$SHARDPULSE_URL" --batch 2
```

---

*Trademark Notice: ShardPulse is an independent third-party product and is not affiliated with, endorsed by, or sponsored by Microsoft Corporation. Playwright is a trademark of Microsoft Corporation. All other product names and trademarks are the property of their respective owners.*
