# `@shardpulse/playwright`

Drop-in dynamic duration-based CI sharding runner, Playwright custom reporter, and zero-cloud visual regression snapshot helper for self-hosted [ShardPulse](https://shardpulse.dstchecker.com) servers.

- **Website & Docs:** https://shardpulse.dstchecker.com
- **GitHub & Docker Compose:** https://github.com/andy27149/shardpulse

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

## 2. Dynamic Duration-Based Sharding in CI

Replace static `npx playwright test --shard=1/4` with:

```bash
npx shardpulse-run --server "$SHARDPULSE_URL"
```

## 3. Self-Hosted Visual Regression Approval (Lost Pixel / Percy Replacement)

```ts
import { test } from '@playwright/test';
import { captureVisualSnapshot } from '@shardpulse/playwright/visual';

test('checkout matches baseline', async ({ page }) => {
  await page.goto('/checkout');
  await captureVisualSnapshot(page, 'checkout-desktop', {
    fullPage: true,
    maxDiffRatio: 0.001,
  });
});
```

## License

MIT
