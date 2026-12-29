# Self-Hosted Lost Pixel Alternative (2026): Visual Diff Approval + Playwright Dynamic Sharding in One 75 MB Container

With **Lost Pixel** shutting down in April 2026 after its acquisition by Figma, engineering teams running Playwright visual regression tests face an uncomfortable choice:

- Pay **\$179–\$667+/month** for cloud-only screenshot tools (`Percy`, `Chromatic`, `Happo`, `Applitools`) that charge per-screenshot overages and require uploading staging screenshots to third-party servers, **or**
- Commit massive binary `.png` snapshots directly into Git with `toHaveScreenshot()` and deal with bloated repositories, Linux/macOS font mismatches, and zero PR approval UI.

**ShardPulse** replaces both your **Lost Pixel visual approval workflow** and your **slow static Playwright `--shard=x/y` CI runs** inside a single self-hosted Docker container (**75 MB RAM**, zero external server npm dependencies, zero telemetry).

---

## Side-by-Side Comparison (2026)

| Capability | **ShardPulse Team (\$99/mo)** | **ShardPulse Business (\$249/mo)** | **Percy / Chromatic** | **Playwright `toHaveScreenshot()`** |
| :--- | :--- | :--- | :--- | :--- |
| **Deployment** | Self-Hosted Docker (Your VPC) | Self-Hosted / Air-Gapped | Cloud SaaS only | Git Repo Binaries |
| **Per-Screenshot Fees** | **\$0 (Flat per instance)** | **\$0 (Unlimited baselines)** | Metered overages (\$179–\$599+/mo) | Free (bloats Git) |
| **Visual Diff Modes** | Side-by-Side, Curtain Swipe, Onion Skin | Side-by-Side, Curtain Swipe, Onion Skin | Side-by-Side / Overlay | Local CLI HTML only |
| **1-Click Baseline Approval** | Yes (Single & Bulk per Run) | Yes (Single & Bulk per Run) | Yes | Manual CLI `--update-snapshots` + Git push |
| **Dynamic Playwright Sharding** | **Included (-46% CI time)** | **Included (-46% CI time)** | Not included | Static only |
| **Flaky Auto-Quarantine + Traces** | **Included** | **Included** | Not included | Manual |
| **Local AI / MCP Integration** | **Included (`/mcp`)** | **Included (`/mcp`)** | Cloud only | None |

---

## 2-Minute Migration From Lost Pixel

1. Deploy ShardPulse in your VPC:
   ```bash
   docker compose up -d
   ```
2. Replace `lostPixel` / `percySnapshot` calls in Playwright with:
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
3. Open `http://your-internal-shardpulse:4100`, switch to the **Visual Diffs** tab, inspect changes with **Curtain Swipe** or **Onion Skin**, and click **Approve as Baseline**—with zero screenshots ever leaving your infrastructure.
