// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createShardPulseApp } from '../src/app.mjs';
import { DEFAULT_LICENSE_PUBLIC_KEY_PEM, verifyLicense, generateLicenseKeyPair, signLicense, TIERS } from '../src/license.mjs';
import { decodePng, encodePngRgba } from '../src/ee/png-diff.mjs';
import { pruneExpiredData } from '../src/storage.mjs';
import { runDynamicWorker, toPlaywrightSpecFilter } from '../../packages/playwright-client/src/runner.mjs';
import ShardPulseReporter from '../../packages/playwright-client/src/reporter.mjs';

test('Security hardening: baked production public key, PNG bomb/OOM guard, XSS/CSRF/artifact sandbox, cookie auth & retention pruning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-sec-'));
  const token = 'super-secret-ci-token-123';
  const { server, db, artifactStore } = createShardPulseApp({
    dbPath: path.join(tmpDir, 'sec.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
    apiToken: token,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Embedded production Ed25519 public key is present (never missing_public_key!)
    assert.match(DEFAULT_LICENSE_PUBLIC_KEY_PEM, /BEGIN PUBLIC KEY/);

    // 2. /api/v1/health returns minimal ok with zero PII; /api/v1/status requires auth
    const health = await (await fetch(`${base}/api/v1/health`)).json();
    assert.deepEqual(health, { status: 'ok', version: '0.4.0' });

    // Null JSON license payload must NOT throw TypeError
    assert.equal(verifyLicense('SP1.bnVsbA.AAAA', DEFAULT_LICENSE_PUBLIC_KEY_PEM).reason, 'unknown_tier');

    const unauthStatus = await fetch(`${base}/api/v1/status`);
    assert.equal(unauthStatus.status, 401);

    // 3. UI session cookie login works for API & image/artifact downloads
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookieHeader = setCookie.split(';')[0];

    const authedStatus = await fetch(`${base}/api/v1/status`, { headers: { cookie: cookieHeader } });
    assert.equal(authedStatus.status, 200);

    // 4. Reflected XSS blocked on /trace-viewer fallback + redirect from /trace-viewer
    const redir = await fetch(`${base}/trace-viewer?trace=foo`, { redirect: 'manual' });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get('location'), '/trace-viewer/?trace=foo');

    const xssRes = await fetch(`${base}/trace-viewer/?trace=${encodeURIComponent('javascript:alert(1)')}`);
    const xssHtml = await xssRes.text();
    assert.doesNotMatch(xssHtml, /javascript:alert/);
    assert.match(xssRes.headers.get('content-security-policy') || '', /default-src 'none'/);

    // 5. Dashboard HTML contains zero inline onclick handlers (prevents Stored XSS on apostrophes)
    const dashHtml = await (await fetch(`${base}/`)).text();
    assert.doesNotMatch(dashHtml, /onclick=/i);

    // 6. Cross-site CSRF POST rejected (403)
    const csrfRes = await fetch(`${base}/api/v1/quarantine`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ specFile: 'a.spec.ts', testTitle: 'x' }),
    });
    assert.equal(csrfRes.status, 403);

    // 7. HTML/SVG artifact upload forced to application/octet-stream + nosniff + sandbox CSP
    const runRes = await fetch(`${base}/api/v1/runs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ciBuildId: 'sec-build-1', specs: ['a.spec.ts', 'b.spec.ts', 'c.spec.ts'] }),
    }).then((r) => r.json());
    const runId = runRes.run.id;

    const htmlArt = await fetch(`${base}/api/v1/runs/${runId}/artifacts?filename=evil.html&kind=screenshot`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/html' },
      body: Buffer.from('<script>alert(1)</script>'),
    }).then((r) => r.json());
    const dlHtml = await fetch(htmlArt.downloadUrl, { headers: { cookie: cookieHeader } });
    assert.equal(dlHtml.status, 200);
    assert.equal(dlHtml.headers.get('content-type'), 'application/octet-stream');
    assert.equal(dlHtml.headers.get('x-content-type-options'), 'nosniff');
    assert.match(dlHtml.headers.get('content-security-policy') || '', /sandbox/);

    // 8. Community worker & active-lease cap (max 2) cannot be bypassed by 3rd worker OR shared workerId
    const w1 = await fetch(`${base}/api/v1/runs/${runId}/lease`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'w1' }),
    });
    assert.equal(w1.status, 200);
    const w2 = await fetch(`${base}/api/v1/runs/${runId}/lease`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'w2' }),
    });
    assert.equal(w2.status, 200);
    const w3 = await fetch(`${base}/api/v1/runs/${runId}/lease`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'w3' }),
    });
    assert.equal(w3.status, 403);
    // Sharing 'w1' while 2 specs are already actively leased is also blocked (403)
    const w1Dup = await fetch(`${base}/api/v1/runs/${runId}/lease`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'w1' }),
    });
    assert.equal(w1Dup.status, 403);

    // 9. PNG dimension OOM & decompression bomb rejected cleanly with HTTP 400
    const hugeHeader = Buffer.alloc(13);
    hugeHeader.writeUInt32BE(50000, 0);
    hugeHeader.writeUInt32BE(50000, 4);
    hugeHeader[8] = 8;
    hugeHeader[9] = 6;
    const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdrLen = Buffer.alloc(4);
    ihdrLen.writeUInt32BE(13, 0);
    const fakeBomb = Buffer.concat([pngSig, ihdrLen, Buffer.from('IHDR'), hugeHeader, Buffer.alloc(4)]);
    assert.throws(() => decodePng(fakeBomb), /exceed safe limit/);

    const tinyIhdr = Buffer.alloc(13);
    tinyIhdr.writeUInt32BE(2, 0);
    tinyIhdr.writeUInt32BE(2, 4);
    tinyIhdr[8] = 8;
    tinyIhdr[9] = 6;
    const giantPayload = zlib.deflateSync(Buffer.alloc(100_000));
    const idatLen = Buffer.alloc(4);
    idatLen.writeUInt32BE(giantPayload.length, 0);
    const bombPng = Buffer.concat([
      pngSig,
      ihdrLen, Buffer.from('IHDR'), tinyIhdr, Buffer.alloc(4),
      idatLen, Buffer.from('IDAT'), giantPayload, Buffer.alloc(4),
    ]);
    assert.throws(() => decodePng(bombPng), /decompression bomb/i);

    // 10. Retention pruning deletes expired runs while protecting approved visual baseline artifacts
    const validPng = encodePngRgba(4, 4, new Uint8Array(4 * 4 * 4).fill(180));
    const visUp = await fetch(`${base}/api/v1/runs/${runId}/visuals?name=keep-baseline`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' },
      body: validPng,
    }).then((r) => r.json());
    await fetch(`${base}/api/v1/visuals/${visUp.snapshot.id}/review`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });

    const oldRun = await fetch(`${base}/api/v1/runs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ciBuildId: 'old-disposable-run', specs: ['x.spec.ts'] }),
    }).then((r) => r.json());
    db.prepare('UPDATE runs SET started_at = ? WHERE id IN (?, ?)').run(Date.now() - 40 * 86_400_000, runId, oldRun.run.id);

    const pruned = pruneExpiredData(db, artifactStore, 30);
    assert.equal(pruned.prunedRuns, 1, 'Only old run without active baseline should be pruned');
    assert.ok(db.prepare('SELECT id FROM runs WHERE id = ?').get(runId), 'Baseline-owning run must be preserved');
    assert.equal(db.prepare('SELECT id FROM runs WHERE id = ?').get(oldRun.run.id), undefined);

    // 11. MCP notifications/initialized returns HTTP 202 (spec-compliant)
    const notifRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notifRes.status, 202);

    // 12. Login brute-force rate limit: 10 failed attempts -> 11th returns 429 with Retry-After
    for (let i = 0; i < 10; i++) {
      const bad = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: `wrong-${i}` }),
      });
      assert.equal(bad.status, 401);
    }
    const locked = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Playwright client fixes: retry deduplication, standalone auto-register, and false-green crash protection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cli-fix-'));
  const { server, db } = createShardPulseApp({
    dbPath: path.join(tmpDir, 'db.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Standalone reporter with NON-AWAITED onBegin() (real Playwright behavior) + retry dedup + test.fail()!
    const prevRunId = process.env.SHARDPULSE_RUN_ID;
    const prevBuildId = process.env.SHARDPULSE_BUILD_ID;
    delete process.env.SHARDPULSE_RUN_ID;
    delete process.env.SHARDPULSE_BUILD_ID;
    const reporter = new ShardPulseReporter({ serverUrl: base });
    assert.ok(process.env.SHARDPULSE_BUILD_ID, 'Constructor must synchronously pin SHARDPULSE_BUILD_ID for forked workers');
    reporter.onBegin(); // intentionally NOT awaited, matching Playwright's real synchronous hook!

    const fakeTest = { id: 'test-flaky-1', location: { file: path.join(process.cwd(), 'flaky.spec.ts') }, titlePath: () => ['flaky', 'recovers on retry'] };
    const expectedFailTest = { id: 'test-xfail-1', expectedStatus: 'failed', location: { file: path.join(process.cwd(), 'flaky.spec.ts') }, titlePath: () => ['flaky', 'expected failure'] };
    reporter.onTestEnd(fakeTest, { status: 'failed', retry: 0, duration: 200, errors: [{ message: 'transient timeout' }] });
    reporter.onTestEnd(fakeTest, { status: 'passed', retry: 1, duration: 150 });
    reporter.onTestEnd(expectedFailTest, { status: 'failed', retry: 0, duration: 80 });
    await reporter.onEnd();

    assert.ok(reporter.runId.startsWith('run_'));
    const detail = await (await fetch(`${base}/api/v1/runs/${reporter.runId}`)).json();
    assert.equal(detail.run.failed_tests, 0, 'Flaky retry pass & expected test.fail() must NOT count as hard failures');
    assert.equal(detail.run.flaky_tests, 1);
    assert.equal(detail.run.passed_tests, 1);

    if (prevRunId !== undefined) process.env.SHARDPULSE_RUN_ID = prevRunId;
    else delete process.env.SHARDPULSE_RUN_ID;
    if (prevBuildId !== undefined) process.env.SHARDPULSE_BUILD_ID = prevBuildId;
    else delete process.env.SHARDPULSE_BUILD_ID;

    // 2. False-green protection: Playwright exits 1 with 0 uploaded results -> runner MUST exit 1!
    const crashOutcome = await runDynamicWorker({
      serverUrl: base,
      ciBuildId: 'crash-check-1',
      workerId: 'w-crash',
      specs: ['broken.spec.ts'],
      executeSpec: async () => ({ exitCode: 1, durationMs: 50 }),
    });
    assert.equal(crashOutcome.exitCode, 1, 'Playwright crash with 0 recorded results must NEVER exit 0');

    // 3. Path-boundary spec filter prevents suffix collisions
    const filter = new RegExp(toPlaywrightSpecFilter('tests/login.spec.ts'), 'i');
    assert.equal(filter.test('/repo/tests/login.spec.ts'), true);
    assert.equal(filter.test('/repo/old-tests/login.spec.ts'), false);

    // 4. True multi-spec executeBatch runs 2 specs in 1 invocation under Team license
    const kp = generateLicenseKeyPair();
    const teamKey = signLicense({ tier: TIERS.TEAM, org: 'BatchCo', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, kp.privateKeyPem);
    const app2 = createShardPulseApp({
      dbPath: path.join(tmpDir, 'batch.sqlite'),
      artifactsDir: path.join(tmpDir, 'batch-art'),
      licensePublicKeyPem: kp.publicKeyPem,
      licenseKey: teamKey,
    });
    await new Promise((r) => app2.server.listen(0, '127.0.0.1', r));
    const base2 = `http://127.0.0.1:${app2.server.address().port}`;
    try {
      const batches = [];
      const batchRes = await runDynamicWorker({
        serverUrl: base2,
        ciBuildId: 'batch-build-1',
        workerId: 'w-batch',
        specs: ['a.spec.ts', 'b.spec.ts', 'c.spec.ts'],
        batchSize: 2,
        executeBatch: async ({ specFiles }) => {
          batches.push(specFiles);
          return { exitCode: 0, durationMs: 200 };
        },
      });
      assert.equal(batchRes.exitCode, 0);
      assert.equal(batches.length, 2, '3 specs with batchSize=2 must invoke Playwright twice ([2, 1]), not 3 times');
      assert.equal(batches[0].length, 2);
      assert.equal(batches[1].length, 1);
    } finally {
      await new Promise((r) => app2.server.close(r));
      app2.db.close();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
