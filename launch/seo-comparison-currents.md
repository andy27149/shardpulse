# Self-Hosted Currents.dev & Allure TestOps Alternative for Playwright (2026 Comparison)

If your team runs Playwright in GitHub Actions, GitLab CI, CircleCI, or Kubernetes and needs **dynamic duration-based sharding**, **flaky test quarantine**, and **zero-download trace viewing** strictly inside your own VPC, here is a factual 2026 comparison.

## Why Teams Look for a Self-Hosted Alternative
1. **Data Privacy & Compliance:** Playwright `trace.zip` files record complete DOM snapshots, screenshots, cookies, and network responses from staging environments. Uploading traces to a third-party cloud often fails InfoSec review.
2. **Predictable Cost at Scale:** AI-assisted test authoring dramatically increased E2E test counts in 2025–2026. Metered per-test-result overages (Currents.dev) and per-seat pricing (Allure TestOps at ~$39/user/mo = ~$975/mo for 25 engineers) scale steeply.
3. **Lightweight Operations:** Self-hosting ReportPortal requires Postgres + OpenSearch + RabbitMQ (6 GB+ RAM), creating an ops burden just to inspect test runs.

## Factual Feature & Pricing Comparison (2026)

| Capability | ShardPulse Self-Hosted | Currents.dev | Allure TestOps | ReportPortal |
| :--- | :--- | :--- | :--- | :--- |
| **Self-Hosted Pricing** | **\$0 (Core) / \$99/mo Team / \$249/mo Business (flat per instance)** | Enterprise custom quote only | ~\$39/user/mo (~\$975/mo for 25 users) | Free heavy OSS / \$10,000+/yr Enterprise |
| **Per-Seat / Per-Result Tax** | **None (Unlimited)** | Metered results (\$4.90–\$9.90 / 1k overage) | Per seat | Free OSS / Enterprise tiers |
| **Dynamic Duration CI Sharding** | **Yes (LPT + Crash Recovery)** | Yes | No | No |
| **Embedded Same-Origin Trace Viewer** | **Yes** | Yes (Cloud) | Partial | No |
| **Flaky Auto-Quarantine** | **Yes** | Yes | Manual/rules | ML triage |
| **Runtime Footprint** | **~75 MB RAM (Single container, SQLite WAL)** | Cloud SaaS | Multi-container | 6 GB+ RAM (Java + OpenSearch + RabbitMQ) |
| **Private Local MCP Server** | **Yes (Inside your VPC)** | Cloud MCP | No | No |

## Drop-In Migration From Static `--shard=x/4`
1. Start ShardPulse in Docker: `docker compose up -d`
2. Add `@shardpulse/playwright/reporter` to `playwright.config.ts`
3. Replace `npx playwright test --shard=1/4` in CI with `npx shardpulse-run --server "$SHARDPULSE_URL"`
