// SPDX-License-Identifier: MIT
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createShardPulseApp } from '../server/src/app.mjs';
import { registerRun, claimNextSpecs, completeSpecTask } from '../server/src/ee/sharding.mjs';
import { recordTestResults, setManualQuarantine } from '../server/src/ee/quarantine.mjs';
import { encodePngRgba } from '../server/src/ee/png-diff.mjs';
import { submitVisualSnapshot, reviewVisualSnapshot } from '../server/src/ee/visual.mjs';

/**
 * Generates a clean 640x360 synthetic UI screenshot PNG (zero external deps)
 * so evaluators running `npm run demo` immediately experience the full ShardPulse UI:
 * - Balanced 4-worker shard timeline
 * - Flaky tests & quarantine board
 * - Real perceptual YIQ visual diffs (Side-by-Side, Curtain Swipe, Onion Skin)
 */
function renderMockUiPng({ ctaColor = [56, 189, 248], ctaShiftX = 0, badgeColor = [34, 197, 94], showBrokenBanner = false } = {}) {
  const w = 640;
  const h = 360;
  const rgba = new Uint8Array(w * h * 4);
  const fillRect = (x0, y0, rw, rh, [r, g, b, a = 255]) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
      for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) {
        const i = (y * w + x) * 4;
        rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
      }
    }
  };

  // Dark SaaS background + header + pricing cards
  fillRect(0, 0, w, h, [11, 14, 20]);
  fillRect(0, 0, w, 46, [18, 23, 34]);
  fillRect(24, 14, 110, 18, [56, 189, 248]);
  fillRect(490, 15, 120, 16, [36, 48, 71]);

  // 3 pricing cards
  for (let c = 0; c < 3; c++) {
    const cx = 24 + c * 202;
    fillRect(cx, 72, 188, 250, [18, 23, 34]);
    fillRect(cx + 16, 92, 110, 16, [226, 232, 240]);
    fillRect(cx + 16, 122, 74, 26, [147, 197, 253]);
    fillRect(cx + 16, 166, 150, 10, [71, 85, 105]);
    fillRect(cx + 16, 186, 132, 10, [71, 85, 105]);
    fillRect(cx + 16, 206, 140, 10, [71, 85, 105]);
    if (c === 1) {
      // Featured plan badge + CTA button
      fillRect(cx + 116, 90, 56, 16, badgeColor);
      fillRect(cx + 16 + ctaShiftX, 268, 156, 36, ctaColor);
    } else {
      fillRect(cx + 16, 268, 156, 36, [36, 48, 71]);
    }
  }

  if (showBrokenBanner) {
    fillRect(24, 52, 592, 14, [239, 68, 68]);
  }

  return encodePngRgba(w, h, rgba);
}

const port = Number(process.env.PORT || 4100);
const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shardpulse-demo-'));
const { server, db, artifactStore } = createShardPulseApp({
  dbPath: path.join(demoDir, 'demo.sqlite'),
  artifactsDir: path.join(demoDir, 'artifacts'),
});

// 1. Seed baseline run + approve initial visual baselines
const baseRun = registerRun(db, {
  ciBuildId: 'demo-main-417',
  branch: 'main',
  commitSha: '9a8b7c6d5e4f',
  specs: ['tests/01-billing/checkout.spec.ts', 'tests/02-dashboard/pricing.spec.ts'],
});
for (const s of ['tests/01-billing/checkout.spec.ts', 'tests/02-dashboard/pricing.spec.ts']) {
  claimNextSpecs(db, { runId: baseRun.id, workerId: 'worker-1', dynamicSharding: true, maxConcurrentWorkers: Infinity });
  completeSpecTask(db, { runId: baseRun.id, specFile: s, workerId: 'worker-1', actualMs: 1200 });
}

const basePricingPng = renderMockUiPng();
const baseCheckoutPng = renderMockUiPng({ ctaColor: [34, 197, 94], badgeColor: [56, 189, 248] });
const s1 = submitVisualSnapshot(db, artifactStore, {
  runId: baseRun.id, name: 'pricing-desktop', specFile: 'tests/02-dashboard/pricing.spec.ts', imageBuffer: basePricingPng,
});
const s2 = submitVisualSnapshot(db, artifactStore, {
  runId: baseRun.id, name: 'checkout-summary', specFile: 'tests/01-billing/checkout.spec.ts', imageBuffer: baseCheckoutPng,
});
reviewVisualSnapshot(db, { snapshotId: s1.id, decision: 'approve', reviewedBy: 'alice@demo.dev' });
reviewVisualSnapshot(db, { snapshotId: s2.id, decision: 'approve', reviewedBy: 'alice@demo.dev' });

// 2. Seed a rich 4-worker balanced Dynamic LPT PR run with flaky/quarantined tests & 2 live visual diffs
const demoSpecs = [
  ['tests/01-billing/checkout-3ds.spec.ts', 9200],
  ['tests/01-billing/checkout-coupons.spec.ts', 8100],
  ['tests/01-billing/invoice-pdf.spec.ts', 7600],
  ['tests/01-billing/subscriptions.spec.ts', 7400],
  ['tests/02-dashboard/pricing-cards.spec.ts', 4200],
  ['tests/02-dashboard/analytics.spec.ts', 3900],
  ['tests/02-dashboard/team-invites.spec.ts', 3500],
  ['tests/02-dashboard/webhook-logs.spec.ts', 3100],
  ['tests/03-auth/login-sso.spec.ts', 1800],
  ['tests/03-auth/mfa-totp.spec.ts', 1600],
  ['tests/04-settings/api-keys.spec.ts', 1400],
  ['tests/04-settings/dark-mode.spec.ts', 1100],
];

const prRun = registerRun(db, {
  ciBuildId: 'demo-pr-418',
  branch: 'feat/pricing-refresh',
  commitSha: 'c0ffee418abc',
  prNumber: 418,
  specs: demoSpecs.map(([f]) => f),
});

const workers = ['worker-1', 'worker-2', 'worker-3', 'worker-4'];
const workerLoads = [0, 0, 0, 0];
for (const [specFile, dur] of demoSpecs) {
  const minIdx = workerLoads.indexOf(Math.min(...workerLoads));
  claimNextSpecs(db, { runId: prRun.id, workerId: workers[minIdx], dynamicSharding: true, maxConcurrentWorkers: Infinity });
  completeSpecTask(db, { runId: prRun.id, specFile, workerId: workers[minIdx], actualMs: dur });
  workerLoads[minIdx] += dur;
}

setManualQuarantine(db, {
  projectId: 'default',
  specFile: 'tests/01-billing/checkout-3ds.spec.ts',
  testTitle: 'checkout > completes 3DS challenge modal',
  reason: 'Demo quarantined flake (38% flake rate across 12 runs)',
  quarantined: true,
});

recordTestResults(db, {
  runId: prRun.id,
  autoQuarantineLicensed: true,
  results: [
    { specFile: 'tests/01-billing/checkout-3ds.spec.ts', testTitle: 'checkout > completes 3DS challenge modal', status: 'failed', errorMessage: 'Timeout waiting for 3DS iframe', durationMs: 9200, workerId: 'worker-1' },
    { specFile: 'tests/01-billing/checkout-coupons.spec.ts', testTitle: 'checkout > applies annual promo code', status: 'flaky', retries: 1, durationMs: 8100, workerId: 'worker-2' },
    { specFile: 'tests/02-dashboard/pricing-cards.spec.ts', testTitle: 'pricing > renders flat per-instance tiers', status: 'passed', durationMs: 4200, workerId: 'worker-3' },
    { specFile: 'tests/03-auth/login-sso.spec.ts', testTitle: 'auth > signs in cleanly', status: 'passed', durationMs: 1800, workerId: 'worker-4' },
  ],
});

// Upload 2 real visual regressions + 1 brand-new snapshot so Visual Diffs tab shines immediately
submitVisualSnapshot(db, artifactStore, {
  runId: prRun.id,
  name: 'pricing-desktop',
  specFile: 'tests/02-dashboard/pricing-cards.spec.ts',
  imageBuffer: renderMockUiPng({ ctaColor: [245, 158, 11], ctaShiftX: 12, badgeColor: [239, 68, 68] }),
});
submitVisualSnapshot(db, artifactStore, {
  runId: prRun.id,
  name: 'checkout-summary',
  specFile: 'tests/01-billing/checkout-3ds.spec.ts',
  imageBuffer: renderMockUiPng({ ctaColor: [34, 197, 94], badgeColor: [56, 189, 248], showBrokenBanner: true }),
});
submitVisualSnapshot(db, artifactStore, {
  runId: prRun.id,
  name: 'billing-invoice-modal',
  specFile: 'tests/01-billing/invoice-pdf.spec.ts',
  imageBuffer: renderMockUiPng({ ctaColor: [168, 85, 247] }),
});

server.listen(port, '127.0.0.1', () => {
  console.log('');
  console.log('================================================================');
  console.log('  ShardPulse Interactive Local Demo Ready!');
  console.log(`  Dashboard & Shard Timeline : http://127.0.0.1:${port}/?run=${prRun.id}`);
  console.log('  Try the "Visual Diffs" tab -> Inspect -> Curtain Swipe / Onion Skin');
  console.log('  Press Ctrl+C to stop (temporary demo data cleans up on exit).');
  console.log('================================================================');
  console.log('');
});

const cleanup = () => {
  server.closeIdleConnections?.();
  server.close(() => {
    try { db.close(); } catch { /* ignore */ }
    try { fs.rmSync(demoDir, { recursive: true, force: true }); } catch { /* ignore */ }
    process.exit(0);
  });
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
