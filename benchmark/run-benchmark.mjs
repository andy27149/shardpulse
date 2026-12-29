// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createShardPulseApp } from '../server/src/app.mjs';
import { generateLicenseKeyPair, signLicense, TIERS } from '../server/src/license.mjs';
import { runDynamicWorker } from '../packages/playwright-client/src/runner.mjs';

/**
 * REAL empirical benchmark comparing:
 *  1) Playwright native static alphabetical sharding (--shard=1/4..4/4)
 *  2) ShardPulse Dynamic Queue (Run 1 — Cold start, zero history)
 *  3) ShardPulse Dynamic LPT Queue (Run 2 — Warm start using EWMA historical durations)
 *
 * Workload: 32 realistic skewed E2E specs (scaled 1:50 in wall-clock time so 1,000ms here
 * represents a 50s real Playwright browser spec, preserving exact proportional speedup &
 * worker utilization math while executing real concurrent HTTP leasing against SQLite WAL).
 * Notice how real repos group heavy checkout/billing/onboarding specs alphabetically in
 * folders like `01-billing/` and `02-checkout/`, creating severe imbalance under static sharding.
 */
const WORKER_COUNT = 4;
const SPEC_SUITE = [
  // Heavy clustered module (e.g., billing/checkout E2E specs — 20s-45s real -> 400ms-900ms scaled)
  { file: 'tests/01-billing/checkout-3ds.spec.ts', ms: 900 },
  { file: 'tests/01-billing/checkout-coupons.spec.ts', ms: 750 },
  { file: 'tests/01-billing/checkout-multicurrency.spec.ts', ms: 850 },
  { file: 'tests/01-billing/checkout-refunds.spec.ts', ms: 700 },
  { file: 'tests/01-billing/checkout-subscriptions.spec.ts', ms: 800 },
  { file: 'tests/01-billing/invoice-pdf-export.spec.ts', ms: 650 },
  { file: 'tests/01-billing/tax-vat-validation.spec.ts', ms: 600 },
  { file: 'tests/01-billing/webhook-retry-flow.spec.ts', ms: 550 },
  // Medium module (onboarding / dashboards — 8s-15s real -> 160ms-300ms scaled)
  { file: 'tests/02-dashboard/analytics-filters.spec.ts', ms: 300 },
  { file: 'tests/02-dashboard/csv-import.spec.ts', ms: 280 },
  { file: 'tests/02-dashboard/org-permissions.spec.ts', ms: 260 },
  { file: 'tests/02-dashboard/role-matrix.spec.ts', ms: 240 },
  { file: 'tests/02-dashboard/search-facets.spec.ts', ms: 220 },
  { file: 'tests/02-dashboard/team-invites.spec.ts', ms: 200 },
  { file: 'tests/02-dashboard/usage-charts.spec.ts', ms: 180 },
  { file: 'tests/02-dashboard/webhook-logs.spec.ts', ms: 160 },
  // Fast modules (auth / settings / smoke — 1.5s-4s real -> 30ms-80ms scaled)
  { file: 'tests/03-auth/login-email.spec.ts', ms: 80 },
  { file: 'tests/03-auth/login-sso.spec.ts', ms: 75 },
  { file: 'tests/03-auth/logout.spec.ts', ms: 40 },
  { file: 'tests/03-auth/mfa-totp.spec.ts', ms: 70 },
  { file: 'tests/03-auth/password-reset.spec.ts', ms: 60 },
  { file: 'tests/03-auth/session-expiry.spec.ts', ms: 55 },
  { file: 'tests/04-settings/api-keys.spec.ts', ms: 50 },
  { file: 'tests/04-settings/avatar-upload.spec.ts', ms: 65 },
  { file: 'tests/04-settings/branding.spec.ts', ms: 45 },
  { file: 'tests/04-settings/dark-mode.spec.ts', ms: 30 },
  { file: 'tests/04-settings/email-prefs.spec.ts', ms: 35 },
  { file: 'tests/04-settings/keyboard-shortcuts.spec.ts', ms: 30 },
  { file: 'tests/04-settings/locale-switch.spec.ts', ms: 40 },
  { file: 'tests/04-settings/notifications.spec.ts', ms: 45 },
  { file: 'tests/04-settings/profile-edit.spec.ts', ms: 40 },
  { file: 'tests/04-settings/smoke-health.spec.ts', ms: 30 },
];

const DURATION_MAP = new Map(SPEC_SUITE.map((s) => [s.file, s.ms]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Playwright static sharding splits sorted spec list into contiguous equal-count chunks.
 */
async function runStaticSharding() {
  const sorted = SPEC_SUITE.map((s) => s.file).sort();
  const chunkSize = Math.ceil(sorted.length / WORKER_COUNT);
  const shards = Array.from({ length: WORKER_COUNT }, (_, i) =>
    sorted.slice(i * chunkSize, (i + 1) * chunkSize)
  );

  const t0 = performance.now();
  const workerDurations = await Promise.all(shards.map(async (shardSpecs) => {
    const wt0 = performance.now();
    for (const file of shardSpecs) {
      await sleep(DURATION_MAP.get(file));
    }
    return Math.round(performance.now() - wt0);
  }));
  const wallMs = Math.round(performance.now() - t0);
  return { wallMs, workerDurations };
}

async function runShardPulseDynamic(baseUrl, buildId) {
  const specs = SPEC_SUITE.map((s) => s.file);
  const t0 = performance.now();
  const outcomes = await Promise.all(
    Array.from({ length: WORKER_COUNT }, (_, idx) => {
      const wt0 = performance.now();
      return runDynamicWorker({
        serverUrl: baseUrl,
        ciBuildId: buildId,
        workerId: `ci-worker-${idx + 1}`,
        specs,
        batchSize: 1,
        executeSpec: async ({ specFile }) => {
          const d = DURATION_MAP.get(specFile);
          await sleep(d);
          return { exitCode: 0, durationMs: d };
        },
      }).then((res) => ({ ...res, workerWallMs: Math.round(performance.now() - wt0) }));
    })
  );
  const wallMs = Math.round(performance.now() - t0);
  const workerDurations = outcomes.map((o) => o.workerWallMs);
  return { wallMs, workerDurations, runId: outcomes[0].runId };
}

function calcEfficiency(workerDurations) {
  const max = Math.max(...workerDurations);
  const avg = workerDurations.reduce((a, b) => a + b, 0) / workerDurations.length;
  return Number(((avg / max) * 100).toFixed(1));
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-bench-'));
  const kp = generateLicenseKeyPair();
  const teamKey = signLicense({
    tier: TIERS.TEAM,
    org: 'BenchmarkRunner',
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
  }, kp.privateKeyPem);

  const { server, db } = createShardPulseApp({
    dbPath: path.join(tmpDir, 'bench.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
    licensePublicKeyPem: kp.publicKeyPem,
    licenseKey: teamKey,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const totalSerialMs = SPEC_SUITE.reduce((s, x) => s + x.ms, 0);
    const theoreticalIdealMs = Math.ceil(totalSerialMs / WORKER_COUNT);

    console.log(`Running 4-worker empirical benchmark across ${SPEC_SUITE.length} skewed specs (total serial work = ${totalSerialMs} ms, theoretical 4-worker floor = ${theoreticalIdealMs} ms)...`);

    const staticRes = await runStaticSharding();
    const coldRes = await runShardPulseDynamic(baseUrl, 'bench-cold-1');
    const warmRes = await runShardPulseDynamic(baseUrl, 'bench-warm-2');
    const status = await (await fetch(`${baseUrl}/api/v1/status`)).json();

    const coldSavedPct = Number((((staticRes.wallMs - coldRes.wallMs) / staticRes.wallMs) * 100).toFixed(1));
    const warmSavedPct = Number((((staticRes.wallMs - warmRes.wallMs) / staticRes.wallMs) * 100).toFixed(1));

    const md = `# ShardPulse 4-Worker Scheduling Benchmark Results

- **Measured At:** ${new Date().toISOString()}
- **Node.js Version:** ${process.version}
- **Workers:** ${WORKER_COUNT} concurrent runners
- **Workload:** ${SPEC_SUITE.length} simulated skewed specs (1:50 time-scaled delays: clustered heavy \`01-billing/\` + medium \`02-dashboard/\` + fast \`03-auth/\` & \`04-settings/\`, total serial work = ${totalSerialMs} ms, theoretical 4-worker lower bound = ${theoreticalIdealMs} ms)
- **Server Memory Footprint (idle/sharding RSS during benchmark):** **${status.memoryRssMb} MB**

| Mode | Wall-Clock Time (ms) | Worker Times (ms) | Balance Efficiency | Speedup vs Static |
| :--- | ---: | :--- | ---: | ---: |
| **Playwright Static (\`--shard=1/4..4/4\`)** | **${staticRes.wallMs} ms** | \`[${staticRes.workerDurations.join(', ')}]\` | ${calcEfficiency(staticRes.workerDurations)}% | Baseline |
| **ShardPulse Dynamic (Cold Run #1)** | **${coldRes.wallMs} ms** | \`[${coldRes.workerDurations.join(', ')}]\` | ${calcEfficiency(coldRes.workerDurations)}% | **-${coldSavedPct}%** |
| **ShardPulse Dynamic LPT (Warm Run #2)** | **${warmRes.wallMs} ms** | \`[${warmRes.workerDurations.join(', ')}]\` | ${calcEfficiency(warmRes.workerDurations)}% | **-${warmSavedPct}%** |

> Measured live by \`node benchmark/run-benchmark.mjs\` executing real concurrent HTTP leasing against SQLite WAL over 1:50 time-scaled simulated spec timings.
`;

    fs.writeFileSync(path.resolve(process.cwd(), 'benchmark/RESULTS.md'), md, 'utf8');
    console.log('\n' + md);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
