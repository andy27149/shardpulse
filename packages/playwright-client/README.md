# `@shardpulse/playwright`

Drop-in dynamic duration-based CI sharding runner, Playwright custom reporter, and zero-cloud visual regression snapshot helper for self-hosted [ShardPulse](https://shardpulse.dstchecker.com) servers.

- **Website & Docs:** https://shardpulse.dstchecker.com/docs
- **GitHub & Docker Image:** https://github.com/andy27149/shardpulse

## Install

```bash
npm install -D @shardpulse/playwright
```

## 1. Add Reporter (`playwright.config.ts`)

```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  retries: process.env.CI ? 2 : 0,
  use: { trace: 'on-first-retry' },
  reporter: [
    ['list'],
    ['@shardpulse/playwright/reporter', {
      serverUrl: process.env.SHARDPULSE_URL,
      apiToken: process.env.SHARDPULSE_API_TOKEN,
    }],
  ],
});
```

Run standalone without sharding:

```bash
SHARDPULSE_URL=http://localhost:4100 SHARDPULSE_API_TOKEN=change-me npx playwright test
```

## 2. Dynamic Duration-Based Sharding (`shardpulse-run`)

```bash
npx shardpulse-run --server "$SHARDPULSE_URL" --batch 2 -- --project=chromium
```

| Flag | Description |
| :--- | :--- |
| `--server <url>` | ShardPulse server URL (or `SHARDPULSE_URL`) |
| `--project <id>` | Project ID (or `SHARDPULSE_PROJECT`, default `default`) |
| `--dir <path>` | Fallback spec directory if `playwright --list` fails (default `tests`) |
| `--batch <n>` | Number of specs passed per Playwright invocation to amortize `globalSetup` (default `1`) |
| `--wait-for-stragglers` | Poll briefly while leased specs remain so crashed workers are reclaimed |
| `--no-fail-on-visual-diff` | Do not fail worker exit code on unresolved visual diffs |
| `-- <args>` | Extra arguments forwarded directly to `playwright test` |

Environment variables: `SHARDPULSE_URL`, `SHARDPULSE_API_TOKEN`, `SHARDPULSE_PROJECT`, `SHARDPULSE_BUILD_ID`, `SHARDPULSE_WORKER_ID`.

## 3. Self-Hosted Visual Regression Approval

```ts
import { test } from '@playwright/test';
import { captureVisualSnapshot } from '@shardpulse/playwright/visual';

test('checkout matches baseline', async ({ page }) => {
  await page.goto('/checkout');
  await captureVisualSnapshot(page, 'checkout-desktop', {
    fullPage: true,
    maxDiffRatio: 0.001, // fails test on visual regression by default (failOnDiff: true)
  });
});
```

You can also attach PNGs natively with `testInfo.attach('visual:checkout-desktop', { body: await page.screenshot(), contentType: 'image/png' })` and the reporter automatically routes them with active browser and viewport metadata.

## License & Trademarks

MIT License (see [`LICENSE`](LICENSE)). ShardPulse is an independent third-party product and is not affiliated with, endorsed by, or sponsored by Microsoft Corporation. Playwright is a trademark of Microsoft Corporation.
