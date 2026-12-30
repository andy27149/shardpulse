// SPDX-License-Identifier: MIT
/**
 * Real Fresh-Docker + Real Chromium (@playwright/test) customer E2E journey for CI.
 * Runs against a live container backed by an empty named volume with SHARDPULSE_API_TOKEN set.
 * Zero sleep()-only mock benchmarks: every spec launches real Chromium against a local HTTP app.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const SERVER_URL = (process.env.SHARDPULSE_URL || 'http://127.0.0.1:4100').replace(/\/+$/, '');
const API_TOKEN = process.env.SHARDPULSE_API_TOKEN || 'e2e-fresh-token-123';
const E2E_DIR = process.env.E2E_WORK_DIR || '/tmp/sp-e2e';
const CONTAINER_NAME = process.env.SP_CONTAINER_NAME || 'sp-e2e';

const authHeaders = {
  authorization: `Bearer ${API_TOKEN}`,
  'content-type': 'application/json',
};

function runSpawn(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, args, { stdio: 'pipe', ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += d.toString(); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      resolve({ code, durationMs: Date.now() - start, stdout, stderr });
    });
  });
}

async function waitForHealth(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${SERVER_URL}/api/v1/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`ShardPulse container did not become healthy within ${timeoutMs}ms`);
}

// 1. Start tiny local test app serving real HTML (toggleable visual regression via ?variant=changed)
const appServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const delayMs = Number(url.searchParams.get('delay') || 0);
  const variant = url.searchParams.get('variant') || 'base';
  const color = variant === 'changed' ? '#ff2e88' : '#38bdf8';
  const btnText = variant === 'changed' ? 'Upgrade Now' : 'Buy Team ($99)';

  setTimeout(() => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body style="margin:0;background:#090d14;color:#eef4fc;font-family:sans-serif;padding:40px;">
      <h1>ShardPulse Fixture Page</h1>
      <p>Real Chromium E2E test render (${delayMs}ms server render)</p>
      <button style="background:${color};color:#05131f;border:none;padding:14px 28px;border-radius:8px;font-weight:700;font-size:16px;">${btnText}</button>
    </body></html>`);
  }, Math.min(delayMs, 5000));
});

await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
const appPort = appServer.address().port;
const appBase = `http://127.0.0.1:${appPort}`;
const specsDir = path.join(E2E_DIR, 'tests');
fs.mkdirSync(specsDir, { recursive: true });

try {
  // 2. Write 6 genuinely skewed browser specs (heavy specs clustered in static shard 1/2!)
  const specDefs = [
    { file: '01-billing-heavy-a.spec.mjs', delay: 4500, visual: false },
    { file: '02-billing-heavy-b.spec.mjs', delay: 4500, visual: false },
    { file: '03-checkout-visual.spec.mjs', delay: 300, visual: true },
    { file: '04-auth.spec.mjs', delay: 250, visual: false },
    { file: '05-settings.spec.mjs', delay: 250, visual: false },
    { file: '06-health.spec.mjs', delay: 250, visual: false },
  ];

  for (const s of specDefs) {
    const code = s.visual
      ? `import { test, expect } from '@playwright/test';
import { captureVisualSnapshot } from '@shardpulse/playwright/visual';
test('${s.file}', async ({ page }) => {
  const variant = process.env.VISUAL_VARIANT || 'base';
  await page.setViewportSize({ width: 800, height: 450 });
  await page.goto('${appBase}/?delay=${s.delay}&variant=' + variant);
  await expect(page.locator('h1')).toHaveText('ShardPulse Fixture Page');
  if (process.env.CAPTURE_VISUAL === '1') {
    await captureVisualSnapshot(page, 'checkout-card', { fullPage: true, maxDiffRatio: 0.001 });
  }
});`
      : `import { test, expect } from '@playwright/test';
test('${s.file}', async ({ page }) => {
  await page.goto('${appBase}/?delay=${s.delay}');
  await expect(page.locator('button')).toBeVisible();
});`;
    fs.writeFileSync(path.join(specsDir, s.file), code);
  }

  fs.writeFileSync(
    path.join(E2E_DIR, 'playwright.config.mjs'),
    `export default {
      testDir: './tests',
      workers: 1,
      reporter: [
        ['list'],
        ['@shardpulse/playwright/reporter', { serverUrl: process.env.SHARDPULSE_URL, apiToken: process.env.SHARDPULSE_API_TOKEN }],
      ],
    };\n`
  );

  const pwCli = path.join(E2E_DIR, 'node_modules', '@playwright', 'test', 'cli.js');
  const spBin = path.join(E2E_DIR, 'node_modules', '@shardpulse', 'playwright', 'bin', 'shardpulse-run.mjs');

  // 3. Verify Auth Lockout + Login Cookie + MCP 0.4.0 on Fresh Container
  await waitForHealth();
  assert.equal((await fetch(`${SERVER_URL}/api/v1/status`)).status, 401, 'Fresh container with token must return 401 on /status');

  const loginRes = await fetch(`${SERVER_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: API_TOKEN }),
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookieHeader.includes('shardpulse_session='));

  const statusBefore = await (await fetch(`${SERVER_URL}/api/v1/status`, { headers: { cookie: cookieHeader } })).json();
  assert.equal(statusBefore.license.tier, 'community');
  assert.equal(statusBefore.authEnabled, true);

  // Activate ephemeral Team license key generated strictly for CI E2E
  const testKey = process.env.SP_TEST_TEAM_KEY || '';
  assert.ok(testKey.startsWith('SP1.'), 'SP_TEST_TEAM_KEY required for LPT & MCP E2E');
  const licRes = await fetch(`${SERVER_URL}/api/v1/license`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ licenseKey: testKey }),
  });
  assert.equal(licRes.status, 200, `License activation failed: ${await licRes.clone().text()}`);
  assert.equal((await licRes.json()).tier, 'team');

  const mcpInit = await (await fetch(`${SERVER_URL}/mcp`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  })).json();
  assert.equal(mcpInit.result.serverInfo.version, '0.4.0');

  // 4. Real Chromium Visual Diff Lifecycle: new -> approve -> matched -> diff -> approve
  const envBase = { ...process.env, SHARDPULSE_URL: SERVER_URL, SHARDPULSE_API_TOKEN: API_TOKEN, CAPTURE_VISUAL: '1', VISUAL_VARIANT: 'base' };
  const visNew = await runSpawn(process.execPath, [pwCli, 'test', 'tests/03-checkout-visual.spec.mjs'], {
    cwd: E2E_DIR,
    env: { ...envBase, SHARDPULSE_BUILD_ID: 'vis-1-new' },
  });
  assert.equal(visNew.code, 0, `First visual snapshot should pass as new: ${visNew.stderr}\n${visNew.stdout}`);

  const snaps1 = (await (await fetch(`${SERVER_URL}/api/v1/visuals?status=new`, { headers: authHeaders })).json()).snapshots;
  assert.equal(snaps1.length, 1);
  assert.equal(snaps1[0].status, 'new');

  // Approve baseline
  const app1 = await fetch(`${SERVER_URL}/api/v1/visuals/${snaps1[0].id}/review`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ decision: 'approve', reviewedBy: 'ci-e2e' }),
  });
  assert.equal(app1.status, 200);

  // Trigger real Chromium UI change -> must FAIL CI with visual diff
  const visDiff = await runSpawn(process.execPath, [pwCli, 'test', 'tests/03-checkout-visual.spec.mjs'], {
    cwd: E2E_DIR,
    env: { ...envBase, VISUAL_VARIANT: 'changed', SHARDPULSE_BUILD_ID: 'vis-2-diff' },
  });
  assert.notEqual(visDiff.code, 0, 'Changed button color/text MUST fail visual regression check');

  const diffs = (await (await fetch(`${SERVER_URL}/api/v1/visuals?status=diff`, { headers: authHeaders })).json()).snapshots;
  assert.equal(diffs.length, 1);
  assert.ok(diffs[0].diff_pixels > 0, 'Real Chromium diff must detect > 0 changed pixels');

  // Approve new baseline & verify persistence across docker restart
  await fetch(`${SERVER_URL}/api/v1/visuals/${diffs[0].id}/review`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ decision: 'approve', reviewedBy: 'ci-e2e' }),
  });

  // 5. Real Chromium 2-Worker Static vs Dynamic LPT Benchmark (zero sleep()-only mock!)
  const staticStart = Date.now();
  const [st1, st2] = await Promise.all([
    runSpawn(process.execPath, [pwCli, 'test', '--shard=1/2'], { cwd: E2E_DIR, env: { ...process.env, SHARDPULSE_URL: '', CAPTURE_VISUAL: '0' } }),
    runSpawn(process.execPath, [pwCli, 'test', '--shard=2/2'], { cwd: E2E_DIR, env: { ...process.env, SHARDPULSE_URL: '', CAPTURE_VISUAL: '0' } }),
  ]);
  const staticWallMs = Date.now() - staticStart;
  assert.equal(st1.code, 0, `Static shard 1 failed: ${st1.stderr}`);
  assert.equal(st2.code, 0, `Static shard 2 failed: ${st2.stderr}`);

  // Cold Dynamic run #1 (learns EWMA durations from real Chromium runs) + Warm run #2 using --batch auto
  const runDyn = async (buildId) => {
    const t0 = Date.now();
    const [w1, w2] = await Promise.all([
      runSpawn(process.execPath, [spBin, '--server', SERVER_URL, '--batch', 'auto'], {
        cwd: E2E_DIR,
        env: { ...process.env, SHARDPULSE_URL: SERVER_URL, SHARDPULSE_API_TOKEN: API_TOKEN, SHARDPULSE_BUILD_ID: buildId, SHARDPULSE_WORKER_ID: 'ci-w1', CAPTURE_VISUAL: '0' },
      }),
      runSpawn(process.execPath, [spBin, '--server', SERVER_URL, '--batch', 'auto'], {
        cwd: E2E_DIR,
        env: { ...process.env, SHARDPULSE_URL: SERVER_URL, SHARDPULSE_API_TOKEN: API_TOKEN, SHARDPULSE_BUILD_ID: buildId, SHARDPULSE_WORKER_ID: 'ci-w2', CAPTURE_VISUAL: '0' },
      }),
    ]);
    assert.equal(w1.code, 0, `Dynamic worker 1 failed: ${w1.stdout}\n${w1.stderr}`);
    assert.equal(w2.code, 0, `Dynamic worker 2 failed: ${w2.stdout}\n${w2.stderr}`);
    return { wallMs: Date.now() - t0, w1Ms: w1.durationMs, w2Ms: w2.durationMs };
  };

  const cold = await runDyn('e2e-lpt-cold');
  const warm = await runDyn('e2e-lpt-warm');
  const balanceRatio = Number((Math.min(warm.w1Ms, warm.w2Ms) / Math.max(warm.w1Ms, warm.w2Ms)).toFixed(3));
  const speedupPct = (((staticWallMs - warm.wallMs) / staticWallMs) * 100).toFixed(1);

  console.log('=== REAL_CHROMIUM_DOCKER_E2E_BENCHMARK ===');
  console.log(`Static 2-shard wall-clock : ${staticWallMs} ms (shard1=${st1.durationMs}ms, shard2=${st2.durationMs}ms)`);
  console.log(`Dynamic auto cold wall    : ${cold.wallMs} ms (w1=${cold.w1Ms}ms, w2=${cold.w2Ms}ms)`);
  console.log(`Dynamic auto warm wall    : ${warm.wallMs} ms (w1=${warm.w1Ms}ms, w2=${warm.w2Ms}ms)`);
  console.log(`Warm balance ratio        : ${(balanceRatio * 100).toFixed(1)}%`);
  console.log(`Real Chromium speedup      : ${speedupPct}%`);
  console.log(`Real visual diff pixels    : ${diffs[0].diff_pixels} px (${(diffs[0].diff_ratio * 100).toFixed(3)}%)`);
  console.log('==========================================');

  assert.ok(warm.wallMs < staticWallMs, `Expected warm --batch auto (${warm.wallMs}ms) to beat static 2-shard (${staticWallMs}ms)`);
  assert.ok(balanceRatio >= 0.75, `Expected balanced workers >= 75%, got ${(balanceRatio * 100).toFixed(1)}%`);

  // 6. Restart container -> verify SQLite WAL persistence of license, runs & approved baseline
  execFileSync('docker', ['restart', CONTAINER_NAME], { stdio: 'inherit' });
  await waitForHealth();
  const statusAfter = await (await fetch(`${SERVER_URL}/api/v1/status`, { headers: authHeaders })).json();
  assert.equal(statusAfter.license.tier, 'team', 'License must persist across docker restart');
  assert.equal(statusAfter.visualBaselines, 1, 'Approved baseline must persist across docker restart');

  // 7. Real SQLite WAL online VACUUM INTO backup + integrity verification
  execFileSync('docker', [
    'exec', CONTAINER_NAME, 'node', '--disable-warning=ExperimentalWarning', '-e',
    "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/data/shardpulse.sqlite'); db.exec(\"VACUUM INTO '/data/backup-check.sqlite'\"); db.close();",
  ], { stdio: 'inherit' });
  const integrityOut = execFileSync('docker', [
    'exec', CONTAINER_NAME, 'node', '--disable-warning=ExperimentalWarning', '-e',
    "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/data/backup-check.sqlite', { readOnly: true }); const row = db.prepare('PRAGMA integrity_check').get(); console.log(row.integrity_check); const cnt = db.prepare('SELECT COUNT(*) AS c FROM visual_baselines').get().c; console.log('baselines=' + cnt); db.close();",
  ], { encoding: 'utf8' });
  assert.match(integrityOut, /ok/);
  assert.match(integrityOut, /baselines=1/);
  console.log('WAL_BACKUP_RESTORE_CHECK=OK');
} finally {
  appServer.close();
}
