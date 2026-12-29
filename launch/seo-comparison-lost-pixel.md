# Self-Hosted Lost Pixel Alternative (2026): Visual Diff Approval + Playwright Dynamic Sharding in One Lightweight Container

Following **Lost Pixel's** April 2026 shutdown (as its founding team joined Figma and its GitHub repo was archived), engineering teams running Playwright visual regression tests face an uncomfortable choice:

- Pay **\$179–\$199+/month** (above 5,000 free snapshots/mo) for cloud-only screenshot tools (`Percy`, `Chromatic`) that charge metered overages and require uploading staging screenshots to third-party clouds, **or**
- Commit massive binary `.png` snapshots directly into Git with `toHaveScreenshot()` and deal with bloated repositories, Linux/macOS font mismatches, and zero PR approval UI (or maintain a full multi-service Postgres/Redis/S3 stack for open-source viewers).

**ShardPulse** combines a **self-hosted visual approval workflow** and **dynamic Playwright CI sharding** inside a single self-hosted Docker container (~75 MB idle RAM, zero external server runtime npm dependencies, zero telemetry).

---

## Side-by-Side Comparison (Verified Dec 2026)

| Capability | **ShardPulse Team (\$99/mo)** | **ShardPulse Business (\$249/mo)** | **Percy / Chromatic** | **Playwright `toHaveScreenshot()`** |
| :--- | :--- | :--- | :--- | :--- |
| **Deployment** | Self-Hosted Docker (Your VPC) | Self-Hosted / Air-Gapped (5 instances) | Cloud SaaS only | Git Repo Binaries |
| **Per-Screenshot Fees** | **\$0 (up to 500 baselines)** | **\$0 (Unlimited baselines)** | Free up to 5k/mo; paid from \$179–\$199+/mo | Free (bloats Git) |
| **Visual Diff Modes** | Side-by-Side, Curtain Swipe, Onion Skin | Side-by-Side, Curtain Swipe, Onion Skin | Side-by-Side / Overlay | Local CLI HTML only |
| **1-Click Baseline Approval** | Yes (Single & Bulk per Run) | Yes (Single & Bulk per Run) | Yes | Manual CLI `--update-snapshots` + Git push |
| **Dynamic Playwright Sharding** | **Included (up to -46% on skewed suites)** | **Included (up to -46% on skewed suites)** | Not included | Static only |
| **Flaky Auto-Quarantine + Traces** | **Included** | **Included** | Not included | Manual |
| **Local AI / MCP Integration** | **Included (`/mcp`)** | **Included (`/mcp`)** | Cloud only | None |

*Competitor pricing verified as of December 2026 and subject to vendor changes.*

---

## 2-Minute Migration From Lost Pixel (Try Free With 25 Baselines)

1. Deploy ShardPulse in your VPC:
   ```bash
   docker run -d --name shardpulse -p 4100:4100 -v shardpulse_data:/data ghcr.io/andy27149/shardpulse:latest
   ```
2. Install `@shardpulse/playwright` and capture snapshots:
   ```ts
   import { captureVisualSnapshot } from '@shardpulse/playwright/visual';

   test('checkout page visual check', async ({ page }) => {
     await page.goto('/checkout');
     await captureVisualSnapshot(page, 'checkout-desktop', {
       fullPage: true,
       maxDiffRatio: 0.001,
     });
   });
   ```
3. Open `http://localhost:4100`, switch to the **Visual Diffs** tab, inspect changes with **Curtain Swipe** or **Onion Skin**, and click **Approve as Baseline**—with zero screenshots ever leaving your infrastructure.
